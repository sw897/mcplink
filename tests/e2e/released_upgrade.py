"""Run the real 0.3.3 -> 0.4.0 desktop update in a disposable OS account."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess as sp
import sys
import time
import tomllib
import urllib.request

import run as e2e
from daemon_lifecycle import exited, wait_until
from windows_native_storage import NativeStorage, seed_accounts

WINDOWS = os.name == "nt"
PLATFORM = "windows" if WINDOWS else "macos"
BASE = "https://github.com/sw897/mcplink/releases/download/v0.3.3/"
INSTALLER = ("mcplink_0.3.3_x64-setup.exe", "d48a96f5f81d2912cbb64a310ac348d3d277ec3e6c6d57f04af15ff496295db4") if WINDOWS else (
    "mcplink_0.3.3_aarch64.app.zip", "23a99138b7447afcffd21563bbdd1a136c2cefd2d687b8384fbfdb1c5ca87a5c")
MANIFEST = "0ecadff85364860f33da2d9270dc3575f33f91831fe0cf76209f1857ce1e8a7c" if WINDOWS else "c423d982ecf87586f8e1fecc78cce0c275d21feea4f9433cfd2781a71f0cd99e"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fetch(record, name, checksum):
    path = record / name
    sp.run(["curl.exe" if WINDOWS else "curl", "-fsSL", "--retry", "3", "--proto", "=https",
            "-o", str(path), BASE + name], check=True, timeout=240)
    assert sha(path) == checksum, "Pinned public download mismatch"
    return path


def install(record, directory):
    manifest = json.loads(fetch(record, PLATFORM + "-release-manifest.json", MANIFEST).read_bytes())
    package = fetch(record, *INSTALLER)
    assert manifest["revision"] == "ed253d2b68a627a585efb61ab43ed01510f78842"
    assert manifest["version"] == "0.3.3" and manifest["source_dirty"] is False
    assert manifest["artifacts"][package.name] == {"bytes": package.stat().st_size, "sha256": sha(package)}
    if WINDOWS:
        sp.run(sp.list2cmdline([str(package), "/S"]) + " /D=" + str(directory), check=True, timeout=180)
        return directory / "mcplink-desktop.exe", directory / "mcplink.exe"
    sp.run(["ditto", "-x", "-k", package, directory], check=True)
    app = directory / "mcplink.app"
    sp.run(["codesign", "--verify", "--strict", app], check=True)
    return app / "Contents/MacOS/mcplink-desktop", app / "Contents/MacOS/mcplink"


def processes(desktop=None):
    if WINDOWS:
        script = """Get-Process -Name mcplink-desktop -ErrorAction SilentlyContinue |
                    ForEach-Object {if (!$env:OWNED_APP -or $_.Path -eq $env:OWNED_APP) {$_.Id}}; exit 0"""
        out = sp.check_output(["powershell.exe", "-NoProfile", "-Command", script],
                              env={**os.environ, "OWNED_APP": str(desktop or "")}, text=True)
        return [int(p) for p in out.split()]
    out = sp.check_output(["ps", "-axo", "pid=,comm="], text=True)
    return [int(pid) for pid, path in (line.split(None, 1) for line in out.splitlines())
            if (path == str(desktop) if desktop else path.endswith("/mcplink-desktop"))]


def ui(h, desktop, pid, phase):
    print("NATIVE", phase, flush=True)
    if WINDOWS:
        script = h.record / "update.ps1"
        script.write_text((e2e.ROOT / "tests/fixtures/windows-desktop.ps1").read_text(encoding="utf-8"),
                          encoding="utf-8-sig")
        command = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script),
                   "-DesktopProcess", str(pid), "-DesktopPath", str(desktop), "-Phase", phase,
                   "-Standalone", str(e2e.BINARY)]
    else:
        command = ["swift", str(e2e.ROOT / "tests/fixtures/macos-update.swift"), str(pid), phase,
                   str(e2e.BINARY), str(desktop)]
    result = sp.run(command, env=h.environment, capture_output=True, timeout=420)
    (h.record / (phase + ".log")).write_bytes(result.stdout + result.stderr)
    for line in result.stdout.decode("utf-8", errors="replace").splitlines():
        if line.startswith(("NATIVE_STEP ", "NATIVE_ACTION ", "NATIVE_ERROR ", "BLOCKED ", "Pressed ", "Timeout waiting", "CHECK ")):
            print(line, flush=True)
    assert result.returncode == 0, "Native interaction failed in " + phase
    return result.stdout.decode("utf-8", errors="replace")


def retained(h, ids, configs, after_upgrade=False):
    assert all(p.read_bytes() == content for p, content in configs.items())
    database = h.data / "mcplink.sqlite3"
    with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as db:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        refs = {row[0]: json.loads(row[1])["definitionRef"]
                for row in db.execute("SELECT id,document FROM connections WHERE id IN (?,?)", ids)}
        assert set(refs) == set(ids)
    if after_upgrade and not WINDOWS:
        namespace = hashlib.sha256(str(h.data).encode()).hexdigest()[:20]
        for key in [*refs.values(), "definition/runtime-auth-v1", "oauth/" + ids[1]]:
            # Query metadata only for this run's synthetic accounts. Never request values.
            result = sp.run(["security", "find-generic-password", "-s", "io.mcplink.credentials",
                             "-a", namespace + "/" + key], stdout=sp.DEVNULL, stderr=sp.DEVNULL)
            assert result.returncode == 0, "Missing test Keychain record"
    return refs


def synced(standalone, sidecar):
    # First startup moves the old file to a backup before renaming the verified copy.
    try:
        return sha(standalone) == sha(sidecar)
    except (FileNotFoundError, PermissionError):
        return False


def verify(h, sidecar, version, ids, configs):
    assert sha(sidecar) == sha(e2e.BINARY)
    assert sp.check_output([e2e.BINARY, "--version"], env=h.environment, text=True).strip() == "mcplink " + version
    runtime = json.loads((h.data / "runtime.json").read_bytes())
    with urllib.request.urlopen(f'http://127.0.0.1:{runtime["port"]}/health', timeout=10) as response:
        health = json.load(response)
    assert health["version"] == version and health["managementApi"] == 24
    assert health["instance"] == runtime["instance"]
    assert all(p.read_bytes() == content for p, content in configs.items())
    for connection in ids:
        assert h.rpc("connections.probe", {"id": connection})["connection"]["status"] == "ready"
    entry = tomllib.loads((h.home / ".codex/config.toml").read_text())["mcp_servers"]["office_docs"]
    assert Path(entry["command"]).samefile(e2e.BINARY) and "bridge" in entry["args"]
    client = e2e.McpClient(ids[0], h.environment, "real-update", entry)
    try:
        assert "result" in client.call("tools/list")
        result = client.call("tools/call", {"name": "read_document", "arguments": {"id": "weekly-fixture"}})
        assert json.loads(result["result"]["content"][0]["text"])["account"] == "synthetic-work-account"
    finally:
        client.close()
    print("PASS", version, "CLI, backend, configuration, system credentials and authenticated Bridge call", flush=True)
    return runtime


def run(record):
    assert not processes(), "A desktop is already running"
    user = Path.home()
    local = Path(os.environ["LOCALAPPDATA"]) if WINDOWS else user / "Library/Application Support"
    directory = local / "mcplink" if WINDOWS else record / "Applications"
    data = directory / "mcplink/data" if WINDOWS else local / "io.mcplink.mcplink"
    standalone = user / ".local/bin" / ("mcplink.exe" if WINDOWS else "mcplink")
    assert not any(p.exists() or p.is_symlink() for p in (
        directory, data, standalone, user / ".cargo/bin" / standalone.name,
        local / "io.mcplink.desktop", user / ".codex/config.toml", user / ".hermes/config.yaml",
    )), "Use a clean disposable user account"
    assert not any(k.startswith(("MCPLINK_", "TAURI_SIGNING_")) for k in os.environ)
    record.mkdir(parents=True, exist_ok=False)
    desktop, sidecar = install(record, directory)
    assert desktop.is_file() and sidecar.is_file()
    original = sha(desktop)
    standalone.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(sidecar, standalone)
    e2e.BINARY = standalone
    h = e2e.Harness(record)
    h.data = data
    h.environment["MCPLINK_DATA_DIR"] = str(data)
    h.environment["PATH"] = str(standalone.parent) + os.pathsep + h.environment["PATH"]
    h.environment.pop("MCPLINK_VAULT")
    if WINDOWS:
        h.environment.update(WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--force-renderer-accessibility",
                             WEBVIEW2_USER_DATA_FOLDER=str(record / "webview"))
    native = NativeStorage(h) if WINDOWS else None
    try:
        print("PASS published 0.3.3 baseline", flush=True)
        ids = seed_accounts(h)
        for source in ("codex:user", "hermes:user"):
            h.changes(ids[0], [source], mode="shared")
        configs = {p: p.read_bytes() for p in (h.home / ".codex/config.toml", h.home / ".hermes/config.yaml")}
        old = verify(h, sidecar, "0.3.3", ids, configs)
        before = retained(h, ids, configs)
        with (record / "desktop.log").open("wb") as log:
            process = sp.Popen([desktop], env=h.environment, stdout=log, stderr=sp.STDOUT)
            ui(h, desktop, process.pid, "Upgrade")
            if not WINDOWS:
                try:
                    process.wait(timeout=12)
                except sp.TimeoutExpired:
                    status = ui(h, desktop, process.pid, "Inspect")
                    if "升级前未能清理" in status and "系统凭据库" in status:
                        # Use the original, authorized CLI to stop its own daemon.
                        # The installed updater must still repeat every check itself.
                        print("CHECK normal CLI shutdown before retry", flush=True)
                        h.rpc("gateway.stop")
                        wait_until(lambda: exited(old["pid"]))
                        ui(h, desktop, process.pid, "Retry")
            process.wait(timeout=90)
            wait_until(lambda: len(processes(desktop)) == 1 and sha(desktop) != original, 180)
            pid, = processes(desktop)
            assert pid != process.pid and exited(old["pid"])
            print("PASS automatic desktop restart", flush=True)
            wait_until(lambda: synced(standalone, sidecar))
            assert sp.check_output([standalone, "--version"], text=True).strip() == "mcplink 0.4.0"
            print("PASS standalone CLI auto-synced", flush=True)
            ui(h, desktop, pid, "Current")
            print("PASS 0.4.0 desktop reports current", flush=True)
            assert before == retained(h, ids, configs, after_upgrade=True)
            print("PASS connection IDs, database, credential references and Agent files preserved", flush=True)
            runtime = h.data / "runtime.json"
            try:
                wait_until(runtime.exists, 20)
                assert verify(h, sidecar, "0.4.0", ids, configs)["instance"] != old["instance"]
                backend_ok = True
            except (AssertionError, sp.TimeoutExpired):
                if WINDOWS:
                    raise
                backend_ok = False
                print("CHECK macOS backend unavailable or not authorized", flush=True)
            assert processes(desktop) == [pid]
            if WINDOWS:
                sp.run(["taskkill", "/PID", str(pid), "/F"], check=True, capture_output=True)
                h.environment["WEBVIEW2_USER_DATA_FOLDER"] = str(record / "lazy-webview")
            else:
                os.kill(pid, 15)
            wait_until(lambda: not processes(desktop))
            if runtime.exists():
                h.rpc("gateway.stop")
                wait_until(lambda: not runtime.exists())
            bg = sp.Popen([desktop, "--background"], env=h.environment, stdout=log, stderr=sp.STDOUT)
            if WINDOWS:
                wait_until(runtime.exists)
            else:
                time.sleep(3)
            ui(h, desktop, bg.pid, "Reopen")
            assert bg.poll() is None
            print("PASS background desktop and first window", flush=True)
            if not WINDOWS and not runtime.exists():
                # A failed status request only reports a generic startup timeout.
                # Stop the test desktop's retry loop, then get the daemon's own error.
                bg.terminate()
                bg.wait(timeout=15)
                try:
                    check = sp.run([standalone, "--no-auth-ui", "daemon"], env=h.environment,
                                   capture_output=True, timeout=15)
                    for word in ("系统凭据库不可用或访问未获允许", "端口被占用", "签名", "授权", "后台", "钥匙串"):
                        if word.encode() in check.stderr:
                            print("CHECK", word, flush=True)
                except sp.TimeoutExpired:
                    print("CHECK direct daemon did not return a startup error", flush=True)
                raise AssertionError("No automatic background daemon")
            assert backend_ok
            verify(h, sidecar, "0.4.0", ids, configs)
            bg.terminate()
            bg.wait(timeout=15)
            print("PASS background startup, first window and current check", flush=True)
    finally:
        h.close(False)
        if native:
            native.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--record", type=Path, required=True)
    parser.add_argument("--disposable-account", action="store_true", required=True,
                        help="This OS account will retain test installations. Discard the VM afterwards.")
    args = parser.parse_args()
    if not __debug__ or sys.platform not in ("win32", "darwin"):
        raise SystemExit("Requires assertions and Windows x64 or macOS Apple Silicon")
    try:
        run(args.record.resolve())
    except Exception as exc:
        import traceback
        frames = traceback.extract_tb(exc.__traceback__)
        print("FAILED", type(exc).__name__, [(frame.name, frame.lineno) for frame in frames])
        for word in ("钥匙串", "凭据库", "确认", "认证", "授权", "Keychain", "Forbidden", "网络"):
            if word in str(exc):
                print("CHECK", word)
        if args.record.is_dir():
            (args.record / "failure.log").write_text(traceback.format_exc(), encoding="utf-8")
        sys.exit(1)

"""Sign verified public build outputs locally, then append or audit both updater sets."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from prepare_updater import PUBLIC_KEY, app_tar, names, sha, sign_update, verifier, verify_update

REPO = "sw897/mcplink"
PLATFORMS = ("macos", "windows")


def checksums(path):
    entries = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        digest, name = line.split("  ", 1)
        assert name not in entries and re.fullmatch(r"[a-f0-9]{64}", digest)
        entries[name] = digest
    return entries


def original(source, platform, version, revision):
    manifest = json.loads((source / f"{platform}-release-manifest.json").read_bytes())
    assert manifest["platform"] == platform and manifest["version"] == version
    assert manifest["revision"] == revision and manifest["source_dirty"] is False
    assert manifest["source_files"]["src-tauri/updater.pub"] == sha(PUBLIC_KEY)
    sums = checksums(source / f"{platform}-SHA256SUMS")
    name = f"mcplink_{version}_aarch64.app.zip" if platform == "macos" else names(platform, version)[1]
    if platform == "macos":
        expected = {name, f"mcplink_{version}_aarch64.dmg", f"mcplink_cli_{version}_aarch64-apple-darwin.tar.gz"}
    else:
        expected = {name, f"mcplink_cli_{version}_x86_64-pc-windows-msvc.zip"}
    assert expected == set(sums) == set(manifest["artifacts"]), "Expected original platform assets"
    for filename, item in manifest["artifacts"].items():
        assert re.fullmatch(r"mcplink_[a-zA-Z0-9_.+-]+", filename)
        path = source / filename
        assert not path.is_symlink() and path.is_file()
        assert path.stat().st_size == item["bytes"] and sha(path) == item["sha256"] == sums[filename]
    return source / name


def prepare(args, program):
    assert not os.getenv("CI") and not os.getenv("GITHUB_ACTIONS"), "Use a local signing host"
    assert os.environ.get("TAURI_SIGNING_PRIVATE_KEY_PATH"), "Set the local key path for signing only"
    assert not os.environ.get("TAURI_SIGNING_PRIVATE_KEY"), "Use only the local key path"
    mac, win = [original(args.source, p, args.version, args.revision) for p in PLATFORMS]
    assert sha(win) == args.windows_sha256 and sha(mac) == args.zip_sha256, "Unexpected original build"
    args.stage.mkdir(parents=True, exist_ok=False)
    shutil.copyfile(win, args.stage / win.name)
    archive = args.stage / names("macos", args.version)[1]
    app_tar(mac, archive, args.version)
    if args.tar_sha256:
        assert sha(archive) == args.tar_sha256, "Unexpected normalized app archive"
    for platform in PLATFORMS:
        sign_update(args.stage, platform, args.version, program)


def gh(*args):
    return subprocess.check_output(["gh", *args], text=True, encoding="utf-8")


def remote(args, tag):
    assert gh("api", f"repos/{REPO}/commits/{tag}", "--jq", ".sha").strip() == args.revision
    data = json.loads(gh("release", "view", tag, "-R", REPO, "--json", "tagName,isDraft,isPrerelease,assets"))
    assert data["tagName"] == tag and data["isPrerelease"] == args.preview
    assert data["isDraft"] == args.draft
    assets = {}
    for item in data["assets"]:
        assert item["name"] not in assets and item["state"] == "uploaded"
        assets[item["name"]] = (item["size"], item["digest"])
    return assets


def fingerprint(path):
    assert path.is_file() and not path.is_symlink()
    return path.stat().st_size, "sha256:" + sha(path)


def transfer(args, program, additions):
    tag = "v" + args.version
    before = remote(args, tag)
    for platform in PLATFORMS:
        for name in (f"{platform}-release-manifest.json", f"{platform}-SHA256SUMS"):
            assert before[name] == fingerprint(args.source / name)
        for name in checksums(args.source / f"{platform}-SHA256SUMS"):
            assert before[name] == fingerprint(args.source / name)
    for name in additions:
        if name in before:
            assert before[name] == fingerprint(args.stage / name), f"Conflicting attachment: {name}"
    # A retry can only reuse identical assets. Never replace a file or edit a tag.
    if args.action == "upload":
        for metadata in (False, True):
            group = [name for name in additions if name.endswith(".json") == metadata]
            for name in sorted(group):
                if name not in before:
                    gh("release", "upload", tag, "-R", REPO, str(args.stage / name))
            current = remote(args, tag)
            assert all(current.get(k) == v for k, v in before.items())
            assert all(current[name] == fingerprint(args.stage / name) for name in group)
            before = current
    with tempfile.TemporaryDirectory() as tmp:
        dest = Path(tmp)
        files = additions | {names("windows", args.version)[1]}
        patterns = [arg for name in sorted(files) for arg in ("--pattern", name)]
        gh("release", "download", tag, "-R", REPO, "--dir", tmp, *patterns)
        for name in files:
            assert fingerprint(dest / name) == fingerprint(args.stage / name) == before[name]
        for platform in PLATFORMS:
            verify_update(dest, platform, args.version, program)


def main():
    if not __debug__:
        raise SystemExit("Validation requires Python assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "check", "upload", "audit"))
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--stage", type=Path, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--windows-sha256")
    parser.add_argument("--zip-sha256")
    parser.add_argument("--tar-sha256")
    parser.add_argument("--preview", action="store_true")
    parser.add_argument("--draft", action="store_true")
    args = parser.parse_args()
    assert re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?", args.version)
    assert re.fullmatch(r"[a-f0-9]{40}", args.revision)
    if args.action != "prepare":
        assert not any(k.startswith("TAURI_SIGNING_PRIVATE_KEY") for k in os.environ), "Unset signing variables"
    program = verifier()
    if args.action == "prepare":
        prepare(args, program)
    mac, win = [original(args.source, p, args.version, args.revision) for p in PLATFORMS]
    assert fingerprint(win) == fingerprint(args.stage / win.name)
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / names("macos", args.version)[1]
        app_tar(mac, archive, args.version)
        assert fingerprint(archive) == fingerprint(args.stage / archive.name)
    additions = set()
    for platform in PLATFORMS:
        additions.update(verify_update(args.stage, platform, args.version, program))
        target, _, metadata = names(platform, args.version)
        doc = json.loads((args.stage / metadata).read_bytes())
        assert set(doc) == {"version", "notes", "platforms"} and doc["notes"] == f"mcplink {args.version}"
        assert set(doc["platforms"][target]) == {"url", "signature", "size", "sha256"}
    additions.remove(win.name)
    assert len(additions) == 5
    assert set(args.stage.iterdir()) == {args.stage / n for n in additions | {win.name}}
    if args.action in ("upload", "audit"):
        transfer(args, program, additions)
    for name in sorted(additions):
        print(f"{sha(args.stage / name)}  {name}")


if __name__ == "__main__":
    main()

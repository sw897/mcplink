"""Exercise Antigravity discovery and shared MCP ownership with an isolated home."""
import argparse
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys

from run import BINARY, Harness, McpClient


def exercise(h, agy):
    def snapshot():
        return h.rpc("snapshot")

    def installed():
        return next(a for a in snapshot()["agents"] if a["id"] == "antigravity")["installed"]

    def bindings():
        return [b for b in snapshot()["bindings"] if b["agent"] == "antigravity"]

    def read():
        return json.loads(path.read_text(encoding="utf-8"))

    def check_cli(status):
        if agy:
            listing = subprocess.run([str(agy), "mcp", "list"], cwd=h.home, check=True,
                                     env={**h.environment, "HOME": str(h.home), "USERPROFILE": str(h.home)},
                                     capture_output=True, text=True, timeout=30)
            assert any(line.split()[:3] == ["mcplink", "stdio", status]
                       for line in listing.stdout.splitlines())

    source, = [s for s in snapshot()["sources"] if s["agent"] == "antigravity"]
    path = Path(source["path"])
    assert path == h.home / ".gemini/config/mcp_config.json" and not installed() and not path.exists()
    if sys.platform == "darwin" or os.name == "nt":
        desktop = h.home / ("Applications/Antigravity.app/Contents/MacOS/Antigravity"
                            if sys.platform == "darwin" else "AppData/Local/Programs/Antigravity/Antigravity.exe")
        desktop.parent.mkdir(parents=True)
        desktop.touch()
        if sys.platform == "darwin":
            (desktop.parents[1] / "Info.plist").write_bytes(plistlib.dumps({"CFBundleExecutable": "Antigravity"}))
        assert installed()
        desktop.unlink()
        assert not installed()
    h.install_clients()
    assert installed()
    added = subprocess.run([str(BINARY), "sources", "add", "--agent", "antigravity"],
                           env=h.environment, capture_output=True, text=True, check=True)
    assert json.loads(added.stdout)["ok"]["id"] == source["id"] and not path.exists()
    h.rpc("sources.add", {"agent": "antigravity", "path": str(h.home / "other.json")}, error=True)
    h.passed("one user source, CLI and Desktop launcher discovery, no writes on inventory")

    ids = [h.rpc("connections.import", {"sourceId": src, "name": name})["id"]
           for src, name in [("codex:user", "local_notes"), ("hermes:user", "office_docs")]]
    for cid in ids:
        assert h.rpc("connections.probe", {"id": cid})["connection"]["status"] == "ready"
    gateway = h.rpc("gateway.save", {"connectionIds": ids, "dynamicTools": True})
    gid = gateway["id"]
    target = {"connectionId": gid, "targetSourceIds": [source["id"]], "mode": "shared"}
    path.parent.mkdir(parents=True, exist_ok=True)
    native = {"serverUrl": h.url, "headers": {"Authorization": "fixture-private"}, "disabled": True}
    original = {"preferences": {"other": True}, "mcpServers": {"native": native}}
    path.write_text(json.dumps(original), encoding="utf-8")
    before = path.read_bytes()
    h.rpc("connections.import", {"sourceId": source["id"], "name": "native"}, error=True)
    h.rpc("changes.preview", {**target, "connectionId": ids[0], "mode": "direct"}, error=True)
    assert "fixture-private" not in json.dumps(snapshot())
    plan = h.rpc("changes.preview", target)
    assert path.read_bytes() == before
    assert h.rpc("changes.apply", {"planId": plan["planId"]})["results"][0]["status"] == "applied"
    server = read()["mcpServers"]["mcplink"]
    assert server["args"] == ["bridge", "--connection", gid] and server["disabled"] is False
    check_cli("enabled")
    client = McpClient(gid, h.environment, "antigravity", server)
    h.clients.append(client)
    tools = client.call("tools/list")["result"]["tools"]
    assert [t["name"] for t in tools] == ["list_services", "search_tools", "describe_tool", "call_tool"]

    def invoke(tool, **params):
        response = client.call("tools/call", {"name": tool, "arguments": params})["result"]
        assert not response.get("isError")
        return json.loads(response["content"][0]["text"])

    services = invoke("list_services")["services"]
    assert len(services) == 2
    for service in services:
        name = invoke("search_tools", service=service["service"], query="read_document")["tools"][0]["name"]
        tool = invoke("describe_tool", name=name)
        invoke("call_tool", name=name, contract=tool["contract"], arguments={"id": "weekly-fixture"})
    h.passed("one generated Bridge discovers and calls tools on both synthetic upstreams")

    h.changes(gid, [source["id"]], action="disable")
    check_cli("disabled")
    h.rpc("connections.detach", {"id": gid, "sourceId": source["id"], "name": "mcplink"})
    config = read()
    config["mcpServers"]["existing"] = config["mcpServers"].pop("mcplink")
    path.write_text(json.dumps(config), encoding="utf-8")
    before = path.read_bytes()
    row, = bindings()
    assert row["connectionId"] == gid and row["external"] and not row["enabled"] and row["mode"] == "shared"
    h.rpc("changes.preview", target, error=True)
    ref = {"sourceId": source["id"], "name": "existing"}
    h.rpc("connections.import", {**ref, "expectedConnectionId": ids[0]}, error=True)
    assert h.rpc("connections.import", ref)["id"] == gid and path.read_bytes() == before
    assert not bindings()[0].get("external")
    # A second confirmation must recheck the file even if another window already bound it.
    confirmation = {**ref, "expectedConnectionId": gid}
    assert h.rpc("connections.import", confirmation)["id"] == gid
    redirected = json.loads(before)
    redirected["mcpServers"]["existing"]["args"][-1] = ids[0]
    path.write_text(json.dumps(redirected), encoding="utf-8")
    h.rpc("connections.import", confirmation, error=True)
    assert read() == redirected and bindings()[0]["changed"]
    path.write_bytes(before)
    h.changes(gid, [source["id"]], mode="shared")
    assert read() == config
    h.changes(gid, [source["id"]], action="enable")
    assert not read()["mcpServers"]["existing"]["disabled"]
    _, removed = h.changes(gid, [source["id"]], action="remove")
    assert read() == original
    assert h.rpc("changes.restore", {"operationId": removed["results"][0]["operationId"]})["status"] == "restored"
    assert read()["mcpServers"]["native"] == native
    h.passed("detached alias recognized without ownership, explicit association, toggle, remove and restore")

    h.rpc("connections.detach", {"id": gid, **ref})
    for bad in [native, {**server, "env": {"MCPLINK_DATA_DIR": str(h.home)}},
                {**server, "args": server["args"] + ["unexpected"]}, {**server, "disabled": "false"},
                {**server, "disabledTools": ["call_tool"]}]:
        path.write_text(json.dumps({"mcpServers": {"mcplink": bad}}), encoding="utf-8")
        before = path.read_bytes()
        h.rpc("connections.import", {"sourceId": source["id"], "name": "mcplink"}, error=True)
        h.rpc("changes.preview", target, error=True)
        assert path.read_bytes() == before and not any(b.get("connectionId") for b in bindings())
    h.passed("foreign bridges, native policy and same-name services cannot be adopted or overwritten")


def exercise_ui(h, browser, button, wait_for, audit):
    source = next(s for s in h.rpc("snapshot")["sources"] if s["agent"] == "antigravity")
    member = h.rpc("connections.import", {"sourceId": "codex:user", "name": "local_notes"})
    h.rpc("connections.probe", {"id": member["id"]})
    entry = h.rpc("gateway.save", {"connectionIds": [member["id"]], "dynamicTools": True})
    h.changes(entry["id"], [source["id"]], mode="shared")
    h.rpc("connections.detach", {"id": entry["id"], "sourceId": source["id"], "name": "mcplink"})
    path = Path(source["path"])
    before = path.read_bytes()
    button("刷新本机配置")
    button("AI 助手")
    button("查看 Antigravity")
    wait_for("document.querySelector('.agent-panel')?.innerText.includes('动态工具发现已开启')")
    wait_for("document.querySelector('.agent-panel')?.innerText.includes('已识别 · 未关联')")
    audit("antigravity")
    browser("screenshot", str(h.record / "antigravity.png"))
    browser("find", "text", "已识别 · 未关联", "click")
    button("关联已有入口")
    button("确认")
    wait_for("!document.querySelector('dialog[open]') && !document.querySelector('.agent-panel').innerText.includes('未关联')")
    assert path.read_bytes() == before
    assert any(b["connectionId"] == entry["id"] and not b.get("external")
               for b in h.rpc("snapshot")["bindings"] if b["agent"] == "antigravity")
    h.changes(entry["id"], [source["id"]], action="disable")
    button("刷新本机配置")
    wait_for("document.querySelectorAll('.agent-panel .binding.disabled').length === 2")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--record", type=Path, required=True)
    parser.add_argument("--agy", type=Path, help="Check the generated file with the installed agy mcp list")
    args = parser.parse_args()
    record = args.record.resolve()
    record.mkdir(parents=True)
    harness = Harness(record, installed_agents=False)
    try:
        exercise(harness, args.agy)
        (record / "result.json").write_text(json.dumps({"checks": harness.results, "agy": bool(args.agy)}))
    finally:
        harness.close(False)

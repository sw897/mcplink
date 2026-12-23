"""Exercise both stdio handshakes with the Python MCP SDK (mcp==2.3.0)."""
import argparse
import asyncio
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from tempfile import mkdtemp
import traceback

from mcp import ClientSession, MCPError
from mcp.client.stdio import StdioServerParameters, stdio_client
from run import BINARY
from tool_calls import ToolCalls

ARGS = {"id": "weekly-fixture"}
BODY = "本周完成 MCP 配置盘点、跨 Agent 接入和共享账号验证。"


def legacy_wire(harness, connection, dynamic):
    client = harness.bridge(connection, "legacy-wire")

    def call(method, **params):
        result = client.call(method, params)["result"]
        assert "resultType" not in result, (method, result)
        return result

    call("tools/list")
    call("tools/call", name="list_services" if dynamic else "read_document",
         arguments={} if dynamic else ARGS)
    uri = call("resources/list")["resources"][0]["uri"]
    call("resources/read", uri=uri)
    call("resources/templates/list")
    name = call("prompts/list")["prompts"][0]["name"]
    call("prompts/get", name=name, arguments=ARGS)
    harness.passed(f"{'gateway' if dynamic else 'direct'} legacy wire omits resultType for seven methods")


async def dynamic_call(session, namespace):
    async def invoke(tool, **args):
        result = await session.call_tool(tool, args)
        assert not result.is_error, result
        return json.loads(result.content[0].text)

    service = (await invoke("list_services"))["services"][0]["service"]
    assert service == namespace
    matches = await invoke("search_tools", service=service, query="read_document")
    name = matches["tools"][0]["name"]
    detail = await invoke("describe_tool", name=name)
    document = await invoke("call_tool", name=name, contract=detail["contract"], arguments=ARGS)
    try:
        await session.call_tool("search_tools", {"service": "unknown"})
    except MCPError as exc:
        assert exc.error.code == -32603 and "list_services" in str(exc), exc.error
    else:
        raise AssertionError("expected invalid service error")
    return document


async def check(harness, connection, namespace, modern):
    server = StdioServerParameters(command=str(BINARY), args=["bridge", "--connection", connection],
                                   env=harness.environment)
    async with stdio_client(server) as streams, ClientSession(*streams) as session:
        if modern:
            await session.discover()
            assert session.protocol_version == "2026-07-28"
        else:
            await session.initialize()
            assert session.protocol_version == "2025-11-25"
        names = {t.name for t in (await session.list_tools()).tools}
        if namespace:
            assert names == {"list_services", "search_tools", "describe_tool", "call_tool"}
            document = await dynamic_call(session, namespace)
        else:
            assert "read_document" in names
            meta = {"fixture/trace": "bridge", "progressToken": 42}
            result = await session.call_tool("read_document", ARGS, meta=meta)
            assert not result.is_error, result
            document = json.loads(result.content[0].text)
        assert document["id"] == ARGS["id"] and document["text"] == BODY, document
        if modern:
            keys = harness.stats()["lastToolMetaKeys"]
            # rmcp generates its own upstream progressToken.
            assert set(keys).isdisjoint({
                "io.modelcontextprotocol/protocolVersion", "io.modelcontextprotocol/clientInfo",
                "io.modelcontextprotocol/clientCapabilities", "io.modelcontextprotocol/logLevel",
            }), keys
            if not namespace:
                assert "fixture/trace" in keys, keys
        uri = (await session.list_resources()).resources[0].uri
        assert (await session.read_resource(uri)).contents[0].uri == uri
        assert (await session.list_resource_templates()).resource_templates
        prompt = (await session.list_prompts()).prompts[0]
        assert (await session.get_prompt(prompt.name, ARGS)).messages
        harness.passed(f"{'gateway' if namespace else 'direct'} {session.protocol_version}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--record", type=Path, help="new report directory (default: temporary directory)")
    record = parser.parse_args().record
    if record:
        record = record.resolve()
        record.mkdir(parents=True, exist_ok=False)
    else:
        record = Path(mkdtemp(prefix="mcplink-bridge-"))
    harness = ToolCalls(record)
    error = None
    try:
        upstream = harness.save("documents", url=harness.url)
        harness.cli("connections", "probe", upstream)
        gateway = harness.cli("gateway", "save", "--stdin", value={
            "connectionIds": [upstream], "dynamicTools": True,
        })
        for connection, namespace in [(upstream, None), (gateway["id"], gateway["members"][0]["namespace"])]:
            legacy_wire(harness, connection, bool(namespace))
            for modern in (True, False):
                asyncio.run(check(harness, connection, namespace, modern))
    except Exception:
        error = traceback.format_exc()
        print(error)
    finally:
        harness.close(False)
    report = {
        "conclusion": "FAIL" if error else "PASS", "error": error,
        "executed_at": datetime.now(timezone.utc).isoformat(),
        "binary_sha256": hashlib.sha256(BINARY.read_bytes()).hexdigest(),
        "script_sha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        "scenarios": harness.results, "commands": harness.commands,
        "real_native_mcp_config_modified": False,
    }
    (record / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(report["conclusion"], record)
    raise SystemExit(error is not None)


if __name__ == "__main__":
    main()

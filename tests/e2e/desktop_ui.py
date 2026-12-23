"""Exercise the built renderer against an isolated CLI, using a browser in place of the Tauri webview."""
import argparse
import functools
import http.server
import json
from pathlib import Path
import secrets
import sqlite3
import subprocess
import threading
import time
import tomllib

from run import BINARY, Harness, ROOT
from http_api import ApiServer, tool as http_tool


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--record", type=Path, required=True)
    parser.add_argument("--session", required=True)
    parser.add_argument("--profile")
    parser.add_argument("--chrome", required=True)
    parser.add_argument("--browser-driver", default="agent-browser")
    parser.add_argument("--frontend-dir", type=Path, default=ROOT / "dist")
    focused = parser.add_mutually_exclusive_group()
    focused.add_argument("--workspace-only", action="store_true", help="Check service onboarding and tool center")
    focused.add_argument("--antigravity-only", action="store_true", help="Check existing Bridge association in the Agent panel")
    focused.add_argument("--import-only", action="store_true", help="Run focused OpenAPI editor acceptance")
    focused.add_argument("--forms-only", action="store_true", help="Run focused recovery and OpenAPI form acceptance")
    parser.add_argument("--strict-editor-effects", action="store_true", help="Expect development React to restart the editor effect")
    args = parser.parse_args()
    record = args.record.resolve()
    record.mkdir(parents=True)
    harness = Harness(record)
    api = ApiServer()
    secret = secrets.token_urlsafe(24)
    url = harness.url + "?tenant=sample&key=fixture"
    extra = harness.home / "second.toml"
    extra.write_text("# fixture source\n")
    result = {"conclusion":"FAIL"}
    checks = []
    current_action = []
    stale_editor = {}
    stale_held = threading.Event()
    stale_release = threading.Event()
    delay_inspection = threading.Event()
    inspection_held = threading.Event()
    inspection_release = threading.Event()
    oauth_release = threading.Event()
    form_requests = []

    class Handler(http.server.SimpleHTTPRequestHandler):
        def do_POST(self):
            expected = f"127.0.0.1:{self.server.server_port}"
            if (self.path != "/rpc" or self.headers.get("Host") != expected
                    or self.headers.get("Origin") != "http://" + expected
                    or self.headers.get("X-Fixture") != secret):
                return self.send_error(403)
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            method = request["method"]
            params = request.get("params", {})
            if method == "gateway.save" and params.get("title") == "异步关闭入口":
                time.sleep(1.5)
            if method in {"gateway.save", "oauth.configure", "oauth.start", "browser.open"}:
                form_requests.append((method, params.get("id"), params.get("settings", {}).get("callbackPort")))
            if method == "oauth.configure" and not oauth_release.wait(30):
                return self.send_error(504)
            if method not in {"connections.parse_input","httpApi.import","snapshot","connections.detail","connections.save","connections.export_config","changes.preview","changes.apply","sources.add","connections.source_detail","connections.import","connections.detach","connections.probe","changes.preview_restore","changes.restore","credentials.disconnect","changes.history","gateway.save","connections.tools","tools.describe","tools.call","cli.generate","cli.inspect","cli.check","gateway.refresh","oauth.configure"}:
                return self.send_error(403)
            if method == "sources.add" and params != {"agent":"codex","path":str(extra)}:
                return self.send_error(403)
            stale = False
            if method == "connections.detail" and params.get("id") == stale_editor.get("next"):
                stale = stale_editor.pop("next", None) is not None
            proc = subprocess.run([str(BINARY),"rpc","--stdin"], input=json.dumps(request),
                                  text=True, capture_output=True, timeout=30, env=harness.environment)
            response = proc.stdout
            if stale:
                stale_held.set()
                if not stale_release.wait(30):
                    return self.send_error(504)
                delayed = json.loads(response)
                delayed["ok"]["connection"]["title"] = "过期定义"
                response = json.dumps(delayed)
            if method == "connections.tools" and delay_inspection.is_set():
                delay_inspection.clear()
                inspection_held.set()
                if not inspection_release.wait(30):
                    return self.send_error(504)
            self.send_response(200)
            self.send_header("Content-Type","application/json")
            self.end_headers()
            self.wfile.write(response.encode())

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1",0), functools.partial(Handler,directory=str(args.frontend_dir.resolve())))
    origin = f"http://127.0.0.1:{server.server_port}"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    shim = record / "fixture.js"
    shim.write_text("""
if (location.origin === ORIGIN) {
  let sequence = 0;
  // Observe the clipboard adapter without overwriting the developer's OS clipboard.
  Object.defineProperty(navigator, "clipboard", {value:{async writeText(value) {window.__fixtureClipboard = value;}}});
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener() {}};
  window.__TAURI_INTERNALS__ = {
    transformCallback() { return ++sequence; },
    async invoke(cmd, args) {
      if (cmd === "rpc") {
        const result = await (await fetch("/rpc", {
          method:"POST", headers:{"Content-Type":"application/json","X-Fixture":KEY},body:JSON.stringify(args)
        })).json();
        if (args.method === "connections.tools") window.__fixtureToolDiscoveryCompleted = (window.__fixtureToolDiscoveryCompleted || 0) + 1;
        if (args.method === "connections.detail") {
          const completed = (window.__fixtureDetailsCompleted ??= {});
          completed[args.params.id] = (completed[args.params.id] || 0) + 1;
        }
        return result;
      }
      if (cmd.startsWith("plugin:event|")) return ++sequence;
      if (cmd === "plugin:dialog|open") {
        if (args?.options?.directory) return CLI_PARENT;
        if (args?.options?.filters?.[0]?.name === "mcplink CLI") return CLI_MANIFEST;
        return SOURCE_PATH;
      }
      if (cmd === "desktop_status") return {supported:false};
      throw Error("Unexpected desktop operation");
    }
  };
}
""".replace("ORIGIN",json.dumps(origin)).replace("KEY",json.dumps(secret)).replace("SOURCE_PATH", json.dumps(str(extra))).replace("CLI_PARENT",json.dumps(str(record))).replace("CLI_MANIFEST",json.dumps(str(record/"desktop-tools/desktop-tools.mcplink.json"))))

    def browser(*command):
        current_action[:] = [command[0]]
        return subprocess.check_output([args.browser_driver,"--session",args.session,*command],
                                       text=True,timeout=55).strip()

    def audit(name):
        report = json.loads(browser("a11y","--json"))["data"]
        (record/f"a11y-{name}.json").write_text(json.dumps(report,indent=2))
        assert not report["violations"], [(v["id"],v["nodeCount"]) for v in report["violations"]]

    def wait_for(expression):
        browser("wait","--fn",expression)

    def modal_checkbox(selector, checked=True):
        wait_for("!!document.querySelector(" + json.dumps(selector) + ") && !document.querySelector(" + json.dumps(selector) + ").disabled")
        browser("scrollintoview", selector)
        # A mounted input can still be clipped by the scrolling modal body.
        # Wait for its real hit target before the single native checkbox action.
        wait_for('''(() => {
            const input = document.querySelector(SELECTOR);
            const body = input?.closest('.modal-body');
            if (!input || input.disabled || !body) return false;
            const r = input.getBoundingClientRect(), b = body.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.top >= b.top && r.bottom <= b.bottom &&
                input.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
        })()'''.replace('SELECTOR', json.dumps(selector)))
        browser("check" if checked else "uncheck", selector)

    def click_button(name):
        browser("find", "role", "button", "click", "--name", name, "--exact")

    def click_card_action(title, label):
        action = ("[...document.querySelectorAll('article')].find(card => "
                  "card.querySelector('h2')?.textContent.trim() === TITLE)?.querySelectorAll('.card-actions button')")
        button = ("[...(" + action + " || [])].find(button => button.innerText.trim() === LABEL)")
        button = button.replace("TITLE", json.dumps(title)).replace("LABEL", json.dumps(label))
        wait_for(f"!!({button})")
        browser("eval", f"({button}).click()")

    def modal_backdrop_acceptance():
        opener = 'document.querySelector(".header-actions .button.primary")'
        dialog = 'document.querySelector("dialog[open]")'
        focused_opener = f"document.activeElement === {opener}"

        def open_editor():
            wait_for(focused_opener)
            browser("press", "Enter")
            wait_for(f'{dialog}?.getAttribute("aria-label") === "添加 MCP 服务"')

        browser("focus", ".header-actions .button.primary")
        open_editor()
        points = json.loads(browser("eval", """(() => {
            const dialog = document.querySelector('dialog[open]');
            const title = dialog.querySelector('h2').getBoundingClientRect();
            const y = Math.round(title.top + title.height / 2);
            return {
                start: [Math.round(title.left + 3), y],
                textEnd: [Math.round(title.right - 3), y],
                backdrop: [Math.round(dialog.getBoundingClientRect().right + 12), y]
            };
        })()"""))
        assert points["start"][0] < points["textEnd"][0] < points["backdrop"][0] < 940

        def move(point):
            browser("mouse", "move", *map(str, point))

        move(points["start"])
        browser("mouse", "down", "left")
        move(points["textEnd"])
        assert json.loads(browser("eval", "!!getSelection()?.toString().trim()")), "No dialog text selected"
        move(points["backdrop"])
        browser("mouse", "up", "left")
        assert json.loads(browser("eval", f"!!{dialog}")), "Text-selection drag dismissed the modal"
        browser("press", "Escape")
        wait_for(f"!{dialog} && {focused_opener}")

        open_editor()
        move(points["backdrop"])
        browser("mouse", "down", "left")
        browser("mouse", "up", "left")
        wait_for(f"!{dialog} && {focused_opener}")
        checks.append("dragging selected text onto the backdrop keeps the dialog open; Esc and a backdrop click close and restore focus")

    def clear_field(selector):
        # Empty fill and editing shortcuts are not equivalent across the
        # native CDP drivers. Delete one actual character to emit input.
        browser("fill", selector, " ")
        browser("press", "Backspace")
        wait_for("document.querySelector(" + json.dumps(selector) + ")?.value === ''")

    def import_acceptance():
        button = click_button

        long_path = "/items/" + "long-route-segment-" * 12 + "/{id}"
        document = {"openapi": "3.1.0", "info": {"title": "OpenAPI 界面验收"}, "servers": [{"url": api.endpoint + "/v1"}],
                    "security": [{"key": []}], "components": {"securitySchemes": {"key": {"type": "apiKey", "in": "header", "name": "X-Api-Key"}}},
                    "paths": {long_path: {"get": {"operationId": "read_item", "parameters": [{"name": "id", "in": "path", "required": True, "schema": {"type": "string"}}],
                              "responses": {"200": {"content": {"application/json": {}}}}}},
                              "/upload": {"post": {"requestBody": {"content": {"multipart/form-data": {"schema": {"type": "object"}}}}, "responses": {"200": {}}}}}}
        source = record / "openapi-ui.json"
        source.write_text(json.dumps(document), encoding="utf-8")

        def choose_server():
            selector = 'input[aria-label="导入服务地址"]'
            value = json.loads(browser("eval", "document.querySelector(" + json.dumps(selector) + ").value"))
            if not value:
                browser("fill", selector, document["servers"][0]["url"])
                browser("press", "Tab")
                button("更新地址并预览")
                wait_for("document.querySelector('dialog .openapi-file input')?.disabled === false && !document.querySelector('.openapi-content > .field-help:nth-of-type(2)')?.innerText.includes('需要明确选择')")

        def choose_operation():
            selector = f'input[aria-label="选择 GET {long_path}"]'
            browser("scrollintoview", selector)
            wait_for("""(() => {
                const input = document.querySelector(SELECTOR);
                if (!input || input.disabled) return false;
                const rect = input.getBoundingClientRect();
                return input.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
            })()""".replace("SELECTOR", json.dumps(selector)))
            browser("click", selector)
            wait_for("document.querySelector(" + json.dumps(selector) + ")?.checked === true")

        button("添加 MCP")
        browser("select", "dialog[open] select", "http-api")
        browser("click", "dialog .openapi-import summary")
        browser("upload", "dialog input[type=file]", str(source))
        wait_for("document.querySelectorAll('.openapi-operation').length === 2")
        assert json.loads(browser("eval", "document.querySelector('input[aria-label=\"导入服务地址\"]').value")) == ""
        assert not api.requests
        choose_server()
        checks.append("a loopback OpenAPI candidate remains unselected until the user explicitly chooses it")
        assert json.loads(browser("eval", "document.querySelectorAll('.openapi-operation input:checked').length")) == 0
        assert json.loads(browser("eval", "document.querySelector('.openapi-operation.unsupported input').disabled"))
        button_disabled = "[...document.querySelectorAll('.openapi-import button')].find(b=>b.textContent.includes('生成')).disabled"
        assert json.loads(browser("eval", button_disabled))
        for width in [940, 620]:
            browser("set", "viewport", str(width), "760")
            wait_for("innerWidth === " + str(width))
            assert json.loads(browser("eval", "document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('dialog,.modal-body,.openapi-operations')].every(e=>e.scrollWidth<=e.clientWidth+1)"))
        browser("set", "viewport", "940", "760")
        choose_operation()
        browser("fill", f'input[aria-label="GET {long_path} 工具名"]', "read_renamed")
        audit("openapi-selected")
        browser("screenshot", str(record / "openapi-selected.png"))
        button("生成 1 项工具配置")
        wait_for("!document.querySelector('.openapi-import').open && document.querySelector('.import-credentials input')?.type === 'password'")
        editor = json.loads(browser("eval", "JSON.parse(document.querySelector('textarea[aria-label=\"HTTP API 工具与请求映射\"]').value)"))
        assert len(editor["tools"]) == 1 and editor["tools"][0]["name"] == "read_renamed"
        assert json.loads(browser("eval", "document.querySelector('.import-credentials input').value")) == ""
        browser("fill", ".import-credentials input", "synthetic-discarded-draft")
        replacement = record / "openapi-ui-replacement.json"
        replacement.write_text(json.dumps(document), encoding="utf-8")

        def select_from_file(path, name):
            browser("click", "dialog .openapi-import summary")
            browser("upload", "dialog input[type=file]", str(path))
            wait_for("document.querySelectorAll('.openapi-operation').length === 2 && !document.querySelector('.openapi-operation input:checked')")
            choose_server()
            choose_operation()
            browser("fill", f'input[aria-label="GET {long_path} 工具名"]', name)
            button("生成 1 项工具配置")
            wait_for("!document.querySelector('.openapi-import').open")

        select_from_file(replacement, "read_final")
        assert json.loads(browser("eval", "document.querySelector('.import-credentials input').value")) == ""
        button("保存连接")
        wait_for("!document.querySelector('dialog[open]')")
        connection = next(c for c in harness.rpc("snapshot")["connections"] if c["title"] == "OpenAPI 界面验收")
        params = {"id": connection["id"]}
        definition = harness.rpc("connections.detail", params)["definition"]
        assert definition["includeTools"] == ["read_final"] and definition["headers"] == {}
        assert [t["name"] for t in harness.rpc("connections.tools", params)["tools"]] == ["read_final"]
        checks.append("successive OpenAPI imports expose only the latest selection and clear discarded draft credentials")

        def edit():
            button("OpenAPI 界面验收 详情")
            button("编辑")
            wait_for("!!document.querySelector('dialog .openapi-import summary') && !document.querySelector('dialog fieldset').disabled")

        definition["excludeTools"] = ["excluded_tool"]
        harness.rpc("connections.save", {
            **params, "name": connection["name"], "title": connection["title"], "definition": definition,
        })
        edit()
        select_from_file(replacement, "read_updated")
        wait_for("document.querySelector('dialog fieldset[aria-label=\"导入后的工具范围\"]')?.innerText.includes('0 项可用') && document.querySelector('dialog footer .primary').disabled")
        browser("find", "label", "保留现有范围（本次导入中 0 项可用）", "click")
        button("保存连接")
        wait_for("!document.querySelector('dialog[open]')")
        assert harness.rpc("connections.detail", params)["definition"]["includeTools"] == ["read_final"]
        assert harness.rpc("connections.tools", params)["tools"] == []

        edit()
        select_from_file(replacement, "read_updated")
        wait_for("document.querySelector('dialog footer .primary').disabled")
        browser("find", "label", "使用本次选中的操作", "click")
        button("保存连接")
        wait_for("!document.querySelector('dialog[open]')")
        definition = harness.rpc("connections.detail", params)["definition"]
        assert definition["includeTools"] == ["read_updated"] and definition["excludeTools"] == ["excluded_tool"]
        assert [t["name"] for t in harness.rpc("connections.tools", params)["tools"]] == ["read_updated"]
        checks.append("a restricted existing connection requires a scope decision; either choice is persisted with its exclusions")

        edit()
        document["servers"] = [{"url": "https://another.example/v2"}]
        source.write_text(json.dumps(document), encoding="utf-8")
        select_from_file(source, "read_updated")
        wait_for("!!document.querySelector('dialog .warning-banner')")
        assert not api.requests
        browser("screenshot", str(record / "openapi-origin-warning.png"))
        browser("press", "Escape")
        wait_for("!document.querySelector('dialog[open]')")
        checks.append("OpenAPI file preview defaults to no selection, marks unsupported operations, wraps long routes at 620px, generates selected tools with empty protected credential inputs, preserves origin-change warnings and makes no API requests")

        button("添加 MCP")
        browser("find", "label", "显示名称", "fill", "内网目标验收")
        browser("find", "label", "服务标识", "fill", "private_origin_fixture")
        origin = "https://private.fixture.invalid:8443"
        browser("find", "label", "MCP 地址", "fill", origin + "/mcp")
        browser("find", "label", "允许此 HTTPS 来源访问内网", "click")
        button("仅保存")
        wait_for("!document.querySelector('dialog[open]')")
        managed = next(c for c in harness.rpc("snapshot")["connections"] if c["name"] == "private_origin_fixture")
        assert harness.rpc("connections.detail", {"id":managed["id"]})["definition"]["privateNetworkOrigin"] == origin
        checks.append("the connection editor persists explicit approval for the displayed HTTPS origin")

    def recovery_forms_acceptance():
        browser("set", "viewport", "940", "760")
        form_requests.clear()
        managed = harness.rpc("connections.save", {
            "name": "recovery_editor", "title": "恢复表单验收",
            "definition": {"url": harness.url},
        })["id"]
        harness.rpc("oauth.configure", {"id": managed, "settings": {"callbackPort": 43120}})
        entry = harness.rpc("gateway.save", {
            "title": "缺失服务入口", "connectionIds": [managed],
            "toolSelections": {managed: ["read_document"]},
        })
        with sqlite3.connect(harness.data / "mcplink.sqlite3") as db:
            raw, = db.execute("SELECT document FROM connections WHERE id=?", (entry["id"],)).fetchone()
            saved = json.loads(raw)
            saved["members"].append({"connectionId": "missing-fixture-member", "namespace": "missing"})
            db.execute("UPDATE connections SET document=? WHERE id=?", (json.dumps(saved), entry["id"]))

        click_button("刷新本机配置")
        browser("wait", "--text", "恢复表单验收")
        stale_editor["next"] = managed

        def open_editor():
            click_button("恢复表单验收 详情")
            click_button("编辑")

        open_editor()
        assert stale_held.wait(10), "The first definition response was not held"
        if not args.strict_editor_effects:
            wait_for("document.querySelector('dialog fieldset.editor-fields')?.disabled === true")
            browser("press", "Escape")
            wait_for("!document.querySelector('dialog[open]')")
            open_editor()
        title_input = "document.querySelector('dialog fieldset.editor-fields input')"
        current_definition = f"{title_input}?.value === '恢复表单验收' && !{title_input}.matches(':disabled')"
        wait_for(current_definition)
        stale_release.set()
        wait_for("window.__fixtureDetailsCompleted?.[" + json.dumps(managed) + "] >= 2")
        assert json.loads(browser("eval", current_definition))
        browser("press", "Escape")
        wait_for("!document.querySelector('dialog[open]')")
        checks.append("the later definition stays visible after an older response completes")

        click_button("统一入口")
        click_card_action("缺失服务入口", "服务与工具范围")
        missing = "dialog .warning-banner input[type=checkbox]"
        wait_for("document.querySelector('dialog .warning-banner')?.innerText.includes('missing-fixture-member') && document.querySelector(" + json.dumps(missing) + ")?.checked && document.querySelector('dialog footer .primary')?.disabled")
        browser("click", missing)
        click_button("保存入口")
        wait_for("!!document.querySelector('dialog .detail-status')")
        repaired = next(row for row in harness.rpc("gateway.list") if row["id"] == entry["id"])
        assert repaired["members"] == entry["members"]
        assert form_requests == [("gateway.save", entry["id"], None)]
        browser("press", "Escape")
        wait_for("!document.querySelector('dialog[open]')")
        checks.append("a missing member is visible, blocks save until removed, and a single repair preserves the surviving scope")

        click_button("账号与授权")
        click_card_action("恢复表单验收", "设置认证")
        browser("click", "dialog .oauth-option summary")
        port_input = 'dialog .oauth-option input[inputmode="numeric"]'
        wait_for("document.querySelector(" + json.dumps(port_input) + ")?.value === '43120'")
        for invalid in ["3.5", "1e3", "0", "65536", "-1"]:
            browser("fill", port_input, invalid)
            click_button("保存 OAuth 设置")
            wait_for("document.querySelector('dialog [role=alert]')?.innerText.includes('1–65535')")
        click_button("在浏览器授权")
        wait_for("document.querySelector('dialog [role=alert]')?.innerText.includes('1–65535')")
        assert form_requests == [("gateway.save", entry["id"], None)]
        assert harness.rpc("connections.detail", {"id": managed})["definition"]["oauthCallbackPort"] == 43120
        checks.append("invalid callback ports make zero OAuth requests and preserve the saved port")

        browser("fill", port_input, "43210")
        browser("eval", "(()=>{const b=[...document.querySelectorAll('dialog .oauth-option button')].find(b=>b.innerText==='保存 OAuth 设置');b.click();b.click()})()")
        wait_for("document.querySelector('dialog header button')?.disabled && document.querySelector('dialog footer button')?.disabled")
        browser("press", "Escape")
        point = json.loads(browser("eval", """(() => {
            const r = document.querySelector('dialog[open]').getBoundingClientRect();
            return [Math.round(r.right + 12), Math.round(r.top + 18)];
        })()"""))
        assert point[0] < 940
        browser("mouse", "move", *map(str, point))
        browser("mouse", "down", "left")
        browser("mouse", "up", "left")
        assert json.loads(browser("eval", "document.querySelector('dialog[open] header button')?.disabled"))
        oauth_release.set()
        wait_for("!document.querySelector('dialog[open]')")
        assert harness.rpc("connections.detail", {"id": managed})["definition"]["oauthCallbackPort"] == 43210
        assert form_requests == [("gateway.save", entry["id"], None), ("oauth.configure", managed, 43210)]
        browser("click", "nav button:first-child")
        wait_for("!document.querySelector('dialog[open]')")
        checks.append("a pending OAuth settings save ignores Esc and the backdrop, submits once, and persists the typed port")

    try:
        harness.rpc("connections.save", {"name":"public_http","title":"免认证服务","definition":{"url":url}})
        browser(*(["--profile",args.profile] if args.profile else []),
                "--executable-path",args.chrome,"--init-script",str(shim),"open",origin)
        browser("set","viewport","940","620")
        browser("wait","--text","免认证服务")
        if args.workspace_only:
            from workspace_ui import exercise
            exercise(harness, browser, click_button, wait_for, audit, modal_checkbox)
            checks.append("guided connection, reuse of an existing entry, consistent counts and tool discovery")
            result["conclusion"] = "PASS"
            return
        if args.antigravity_only:
            from antigravity import exercise_ui
            exercise_ui(harness, browser, click_button, wait_for, audit)
            checks.append("Antigravity recognizes a dynamic gateway and associates it without rewriting native configuration")
            result["conclusion"] = "PASS"
            return
        if args.import_only:
            import_acceptance()
            result["conclusion"] = "PASS"
            return
        if args.forms_only:
            recovery_forms_acceptance()
            import_acceptance()
            result["conclusion"] = "PASS"
            return
        modal_backdrop_acceptance()
        audit("services")
        browser("find","role","button","click","--name","账号与授权","--exact")
        wait_for("Array.from(document.querySelectorAll('article')).some(a=>a.textContent.includes('免认证服务') && a.textContent.includes('本机未配置独立凭据') && !a.textContent.includes('断开'))")
        checks.append("an unverified HTTP service shows the local credential state")
        browser("find","role","button","click","--name","AI 助手","--exact")
        browser("find","role","button","click","--name","添加来源","--exact")
        wait_for("document.querySelector('.agent-metrics strong')?.textContent === '2'")
        browser("find","first",".agent-services .cell-add","click")
        if "纳入托管并继续" in browser("snapshot"):
            browser("find","role","button","click","--name","纳入托管并继续")
        click_button("高级方式 · 独立入口或原生直连")
        wait_for("document.querySelector('dialog[open]') && !document.querySelector('dialog input[type=checkbox]:checked')")
        browser("press","Escape")
        checks.append("Agent page adds a second Codex source and requires a target choice")
        browser("click","nav button:first-child")
        browser("find","role","button","click","--name","免认证服务 详情")
        browser("find","role","button","click","--name","编辑","--exact")
        browser("wait","--fn","document.querySelector('dialog input[required]') && !document.querySelector('dialog button.primary').disabled")
        browser("find","label","显示名称","fill","更名后的服务")
        browser("find","role","button","click","--name","保存连接")
        browser("wait","--text","更名后的服务")
        click_button("更名后的服务 详情")
        click_button("添加到助手")
        click_button("高级方式 · 独立入口或原生直连")
        wait_for("document.querySelector('dialog[open]')?.contains(document.activeElement)")
        browser("press","Tab")
        wait_for("document.querySelector('dialog').contains(document.activeElement)")
        wait_for("document.querySelector('dialog footer').getBoundingClientRect().bottom <= innerHeight")
        audit("connect")
        browser("screenshot",str(record/"connect-min.png"))
        checks.append("minimum-size dialog keeps focus and preview button visible")
        wait_for("document.querySelector('dialog input[name=mode]:checked')?.value !== 'direct' && document.querySelector('dialog .mode-choices label.chosen')?.innerText.includes('独立入口')")
        browser("click","dialog .mode-choices label:first-child")
        browser("find","first","dialog label.target input","click")
        browser("find","role","button","click","--name","预览变更")
        browser("wait","--text","核对配置变更")
        browser("wait","--text","明文")
        browser("find","role","button","click","--name","应用配置")
        browser("wait","--text","接入结果")
        assert tomllib.loads((harness.home/".codex/config.toml").read_text())["mcp_servers"]["public_http"]["url"] == url
        checks.append("rename, direct-write disclosure, preview and apply preserve exact URL in native configuration")
        def button(name):
            label = json.dumps(name)
            wait_for("[...document.querySelectorAll('button')].some(b=>b.getClientRects().length && !b.matches(':disabled') && b.getAttribute('aria-disabled') !== 'true' && (b.getAttribute('aria-label') === " + label + " || b.innerText.trim() === " + label + "))")
            browser("find","role","button","click","--name",name,"--exact")

        def card_action_layout(context):
            for width in [940, 1180, 1280, 1440, 1944]:
                browser("set", "viewport", str(width), "780")
                wait_for("innerWidth === " + str(width) + " && document.fonts.status === 'loaded'")
                metrics = json.loads(browser("eval", """(() => {
                    const cards = [...document.querySelectorAll('.account-card')].map(card => {
                        const actions = card.querySelector('.card-actions');
                        const area = actions.getBoundingClientRect();
                        const buttons = [...actions.querySelectorAll('button')].map(button => {
                            const r = button.getBoundingClientRect();
                            return {label:button.innerText, left:r.left, right:r.right, top:r.top, bottom:r.bottom};
                        });
                        return {title:card.querySelector('h2').innerText, left:area.left, right:area.right,
                            scrollWidth:actions.scrollWidth, clientWidth:actions.clientWidth, buttons};
                    });
                    return {width:innerWidth, scrollWidth:document.documentElement.scrollWidth,
                        clientWidth:document.documentElement.clientWidth, cards};
                })()"""))
                result.setdefault("cardLayouts", []).append({"context":context, **metrics})
                (record / f"layout-{context}-{width}.json").write_text(json.dumps(metrics, indent=2)+"\n")
                browser("screenshot", str(record / f"layout-{context}-{width}.png"))
                assert metrics["cards"] and metrics["scrollWidth"] <= metrics["clientWidth"]+1, metrics
                for card in metrics["cards"]:
                    assert card["scrollWidth"] <= card["clientWidth"]+1, card
                    for index, current in enumerate(card["buttons"]):
                        assert current["left"] >= card["left"]-1 and current["right"] <= card["right"]+1, card
                        for previous in card["buttons"][:index]:
                            assert (current["right"] <= previous["left"]+1 or previous["right"] <= current["left"]+1
                                or current["bottom"] <= previous["top"]+1 or previous["bottom"] <= current["top"]+1), card
            browser("set", "viewport", "940", "620")
            wait_for("innerWidth === 940 && innerHeight === 620 && document.fonts.status === 'loaded'")

        def copy_import_value(label, expected):
            attribute = json.dumps(label, ensure_ascii=False)
            field = '.import-config [aria-label=' + attribute + ']'
            selector = '.import-config .import-value:has([aria-label=' + attribute + ']) button'
            wait_for('document.querySelector(' + json.dumps(field) + ')?.value === ' + json.dumps(expected))
            browser("scrollintoview", selector)
            # Scrolling a long form can move a button under the modal footer.
            # Verify the actual hit target before the one real clipboard click.
            wait_for('''(() => {
                const button = document.querySelector(SELECTOR);
                const body = document.querySelector('dialog .modal-body');
                if (!button || !body) return false;
                const r = button.getBoundingClientRect(), b = body.getBoundingClientRect();
                return r.top >= b.top && r.bottom <= b.bottom &&
                    button.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
            })()'''.replace('SELECTOR', json.dumps(selector)))
            button("复制" + label)
            wait_for("window.__fixtureClipboard === " + json.dumps(expected))

        button("完成")
        readonly = harness.home / "review-readonly.json"
        readonly.write_text(json.dumps({"mcpServers":{"readonly_notes":{"url":harness.url}}}))
        harness.rpc("sources.add",{"agent":"claude","path":str(readonly)})
        shared = harness.rpc("connections.save",{"name":"managed_docs","title":"研发文档","definition":{
            "url":harness.url,"headers":{"Authorization":"synthetic-fixture-authorization"}}})["id"]
        harness.rpc("connections.probe",{"id":shared})
        harness.changes(shared,["hermes:user"],mode="shared")
        unauth = harness.rpc("connections.save",{"name":"team_search","title":"团队检索","definition":{"url":harness.url}})["id"]
        harness.rpc("connections.probe",{"id":unauth})
        button("刷新本机配置")
        browser("wait","--text","readonly_notes")
        browser("set","viewport","1180","780")
        wait_for("[...document.querySelectorAll('article.service-card')].filter(a=>a.getBoundingClientRect().bottom<=innerHeight).length >= 5")
        browser("screenshot",str(record/"compact-list.png"))
        button("紧凑列表")
        wait_for("!document.querySelector('.service-list.compact')")
        button("紧凑列表")
        button("readonly_notes 详情")
        button("编辑并纳入托管")
        wait_for("!document.querySelector('dialog button.primary').disabled")
        button("取消")
        assert next(c for c in harness.rpc("snapshot")["connections"] if c["name"]=="readonly_notes")["detected"]
        button("readonly_notes 详情")
        button("编辑并纳入托管")
        wait_for("!document.querySelector('dialog button.primary').disabled")
        button("保存并纳入托管")
        wait_for("!document.querySelector('dialog[open]')")
        button("readonly_notes 详情")
        button("解除绑定")
        button("确认")
        wait_for("!document.querySelector('dialog[open]')")
        assert json.loads(readonly.read_text())["mcpServers"]["readonly_notes"]["url"]==harness.url
        assert any(c.get("detected") and c["name"]=="readonly_notes" for c in harness.rpc("snapshot")["connections"])
        checks.append("compact layout, explicit read-only adoption, cancel and detach preserving source")

        button("研发文档 详情")
        button("管理")
        wait_for("document.querySelector('dialog .target input:checked')?.closest('label').innerText.includes('Hermes') && document.querySelector('dialog input[name=mode]:checked')?.parentElement.innerText.includes('独立入口')")
        browser("screenshot",str(record/"manage-binding.png"))
        browser("press","Escape")
        button("研发文档 详情")
        button("编辑")
        wait_for("document.querySelector('dialog button.primary') && !document.querySelector('dialog button.primary').disabled")
        browser("find","label","MCP 地址","fill","http://127.0.0.1:1/mcp")
        wait_for("document.querySelector('dialog .warning-banner')?.innerText.includes('Hermes')")
        button("取消")
        button("研发文档 详情")
        button("检查工具")
        browser("wait","--text","search_documents")
        browser("press","Escape")
        button("账号与授权")
        wait_for("[...document.querySelectorAll('article')].some(a=>a.innerText.includes('团队检索') && a.innerText.includes('需要认证') && a.innerText.includes('本机未配置独立凭据'))")
        button("断开")
        button("确认")
        wait_for("!document.querySelector('dialog[open]')")
        browser("click","nav button:first-child")
        button("研发文档 详情")
        wait_for("document.querySelector('dialog')?.innerText.includes('已断开') && !document.querySelector('dialog details.tool')")
        browser("press","Escape")
        checks.append("binding keeps Hermes/shared, address warning lists affected agents, disconnect removes stale tools")

        button("变更与恢复")
        browser("wait","--text","新增")
        browser("find","first",".history-row button","click")
        browser("wait","--text","核对恢复内容")
        browser("wait","--text","移除当前条目")
        browser("screenshot",str(record/"restore-preview.png"))
        button("返回记录")
        assert any(b.get("connectionId")==shared for b in harness.rpc("snapshot")["bindings"])
        browser("find","first",".history-row button","click")
        browser("wait","--text","核对恢复内容")
        button("确认恢复")
        wait_for("document.querySelector('dialog[aria-label=变更与恢复]') && !document.querySelector('dialog[aria-label=核对恢复内容]')")
        assert not any(b.get("connectionId")==shared for b in harness.rpc("snapshot")["bindings"])
        browser("press","Escape")
        checks.append("restore requires a preview, cancelling keeps the entry, confirming removes it")

        rotating = harness.rpc("connections.save",{"name":"rotating","title":"密钥轮换","definition":{
            "url":harness.url,"headers":{"Authorization":"synthetic-before"}}})["id"]
        harness.changes(rotating,["codex:user"],mode="direct")
        harness.rpc("credentials.update",{"id":rotating,"value":"synthetic-after"})
        button("刷新本机配置")
        browser("wait","--text","密钥轮换")
        button("密钥轮换 详情")
        button("管理")
        button("预览变更")
        wait_for("document.querySelector('.field-changes')?.innerText.includes('Authorization · 已更换')")
        assert "synthetic-before" not in browser("snapshot") and "synthetic-after" not in browser("snapshot")
        browser("screenshot",str(record/"credential-diff.png"))
        checks.append("secret rotation is visible in the field diff without either credential value")
        browser("press","Escape")

        # New office clients: prepare imports while uninstalled, without claiming native loading.
        harness.launchers["workbuddy"].unlink()
        harness.launchers["qwenwork"].unlink()
        harness.launchers["pi"].unlink()
        office_url = harness.url + "?ui-office=1"
        office_id = harness.rpc("connections.save", {"name":"office_ui","title":"办公接入验收","definition":{
            "url":office_url,"headers":{"Authorization":"synthetic-fixture-authorization"}}})["id"]
        harness.rpc("connections.probe", {"id":office_id})
        button("刷新本机配置")
        button("AI 助手")
        wait_for("!!document.querySelector('button[aria-label=\"查看 WorkBuddy（未安装）\"]')")
        button("查看 WorkBuddy（未安装）")
        wait_for("document.querySelector('.agent-unavailable')?.innerText.includes('未安装，暂不可配置') && document.querySelector('.agent-panel-actions button')?.disabled")
        checks.append("uninstalled WorkBuddy remains visible with native writes disabled")
        button("查看 Pi Agent（未安装）")
        wait_for("document.querySelector('.agent-unavailable')?.innerText.includes('未安装，暂不可配置') && document.querySelector('.agent-panel-actions button')?.disabled")
        checks.append("uninstalled Pi stays visible with native writes disabled and a CLI selection entry")

        before = harness.rpc("snapshot")
        browser("set","viewport","940","620")
        for client in ("千问办公", "豆包工作"):
            button(f"查看 {client}（未安装）")
            wait_for("document.querySelector('.agent-unavailable')?.innerText.includes('导入结果需在客户端确认') && !document.querySelector('.agent-source-details')")
            button(f"生成 办公接入验收 的 {client} 配置")
            button("高级方式 · 独立入口或原生直连")
            wait_for("document.querySelectorAll('dialog .target input:checked').length === 1 && document.querySelector('dialog .target input:checked')?.closest('label').innerText.includes(" + json.dumps(client) + ")")
            browser("click","dialog .mode-choices label:first-child")
            button("生成导入配置")
            browser("wait","--text",f"{client} · 待客户端导入")
            wait_for("document.querySelector('dialog .modal-body').scrollTop === 0")
            browser("screenshot", str(record / ("qwen-import-top.png" if client == "千问办公" else "doubao-import-top.png")))
            wait_for("document.querySelector('dialog footer').getBoundingClientRect().bottom <= innerHeight && ![...document.querySelectorAll('dialog button')].some(b=>b.textContent==='应用配置')")
            if client == "千问办公":
                generated = json.loads(browser("eval", "document.querySelector('.import-config textarea').value"))
                assert json.loads(generated)["mcpServers"]["office_ui"]["url"] == office_url
                copy_import_value("JSON 配置", generated)
            else:
                assert json.loads(browser("eval", "document.querySelector('input[aria-label=\"服务器 URL\"]').value")) == office_url
                copy_import_value("服务器 URL", office_url)
                copy_import_value("Header Authorization", "synthetic-fixture-authorization")
            audit("qwen-import" if client == "千问办公" else "doubao-import")
            browser("screenshot", str(record / ("qwen-import.png" if client == "千问办公" else "doubao-import.png")))
            button("返回调整")
            browser("click","dialog .mode-choices label:nth-child(2)")
            button("生成导入配置")
            browser("wait","--text",f"{client} · 待客户端导入")
            if client == "千问办公":
                generated = json.loads(browser("eval", "document.querySelector('.import-config textarea').value"))
                definition = json.loads(generated)["mcpServers"]["office_ui"]
                assert definition["command"] == str(BINARY) and definition["args"] == ["bridge","--connection",office_id]
            else:
                assert json.loads(browser("eval", "document.querySelector('input[aria-label=运行命令]').value")) == str(BINARY)
                copy_import_value("参数 3", office_id)
            assert "synthetic-fixture-authorization" not in browser("snapshot")
            button("完成")
        after = harness.rpc("snapshot")
        assert before["bindings"] == after["bindings"] and before["history"] == after["history"]
        assert not any(b["agent"] in {"qwenwork","doubaowork"} for b in after["bindings"])
        checks.append("QwenWork JSON and DoubaoWork form values reach the clipboard adapter in direct and shared modes, with no binding or history mutation")

        harness.install_clients()
        button("刷新本机配置")
        wait_for("!!document.querySelector('button[aria-label=\"查看 千问办公\"]')")
        button("查看 千问办公")
        wait_for("!!document.querySelector('.agent-metrics') && !!document.querySelector('.agent-source-details')")
        if json.loads(browser("eval", "!!document.querySelector('.toast')")):
            button("关闭提示")
        browser("click", ".agent-source-details summary")
        wait_for("document.querySelector('.agent-source-details')?.innerText.includes('.qwenworkcn')")
        row = json.loads(browser("eval", "[...document.querySelectorAll('.agent-service-row')].findIndex(row=>row.querySelector('.service-name')?.textContent.includes('办公接入验收')) + 1"))
        assert row > 0
        browser("click", f".agent-service-row:nth-child({row}) .cell-add")
        button("高级方式 · 独立入口或原生直连")
        wait_for("document.querySelectorAll('dialog .target input:checked').length === 1 && !document.querySelector('dialog .target input:checked').closest('label').innerText.includes('客户端导入')")
        browser("click", "dialog .mode-choices label:first-child")
        button("预览变更")
        browser("wait", "--text", "核对配置变更")
        button("应用配置")
        browser("wait", "--text", "接入结果")
        qwen_path = harness.home / ".qwenworkcn/mcp.json"
        assert json.loads(qwen_path.read_text())["mcpServers"]["office_ui"]["url"] == office_url
        button("完成")
        audit("qwen-native")
        browser("screenshot", str(record/"qwen-native.png"))
        checks.append("installed QwenWork selects its native source by default and applies the exact HTTP entry through preview")

        import sys, os
        qwen_profile = harness.home / ("Library/Application Support/QwenWorkCN" if sys.platform=="darwin" else "AppData/Roaming/QwenWorkCN" if os.name=="nt" else ".config/QwenWorkCN")
        marker = qwen_profile / "data/agents.identity-v2.db"
        marker.parent.mkdir(parents=True, exist_ok=True);marker.touch()
        before_private = qwen_path.read_bytes()
        button("刷新本机配置")
        wait_for("document.querySelector('.agent-unavailable')?.innerText.includes('身份隔离') && !document.querySelector('.agent-source-details')")
        button("生成 办公接入验收 的 千问办公 配置")
        button("高级方式 · 独立入口或原生直连")
        button("生成导入配置")
        browser("wait", "--text", "千问办公 · 待客户端导入")
        assert qwen_path.read_bytes() == before_private
        button("完成")
        audit("qwen-private-fallback")
        browser("screenshot", str(record/"qwen-private-fallback.png"))
        marker.unlink()
        checks.append("QwenWork identity storage switches the UI to import with a concrete reason and leaves legacy JSON untouched")

        button("查看 Pi Agent")
        wait_for("!!document.querySelector('.agent-metrics') && !!document.querySelector('.agent-source-details')")
        row = json.loads(browser("eval", "[...document.querySelectorAll('.agent-service-row')].findIndex(row=>row.querySelector('.service-name')?.textContent.includes('办公接入验收')) + 1"))
        assert row > 0
        browser("click", f".agent-service-row:nth-child({row}) .cell-add")
        button("高级方式 · 独立入口或原生直连")
        wait_for("document.querySelectorAll('dialog .target input:checked').length === 1 && !document.querySelector('dialog .target input:checked').closest('label').innerText.includes('客户端导入')")
        browser("click", "dialog .mode-choices label:first-child")
        button("预览变更")
        browser("wait", "--text", "核对配置变更")
        button("应用配置")
        browser("wait", "--text", "接入结果")
        entry = json.loads((harness.home / '.pi/agent/mcp.json').read_text())["mcpServers"]["office_ui"]
        assert entry["url"] == office_url and entry["type"] == "http" and "transport" not in entry
        button("完成")
        audit("pi-native")
        browser("screenshot", str(record/"pi-native.png"))
        browser("click", ".agent-panel-actions button")
        wait_for("document.querySelector('dialog')?.innerText.includes('Pi 1.x') && !!document.querySelector('dialog option[value=project]')")
        assert json.loads(browser("eval", "!document.querySelector('dialog input[placeholder=\"完整 JSON 文件路径\"]')"))
        button("关闭")
        checks.append("installed Pi applies strict native HTTP through preview and explains its built-in MCP and project trust requirements")
        wait_for("!!document.querySelector('dialog[aria-label=配置来源]')")
        button("关闭")
        wait_for("!document.querySelector('dialog[open]')")

        browser("click", "nav button:first-child")
        button("办公接入验收 详情")
        button("编辑")
        wait_for("document.querySelector('dialog .modal-body')?.scrollHeight > document.querySelector('dialog .modal-body')?.clientHeight")
        browser("eval", "window.scrollTo(0, (document.documentElement.scrollHeight-innerHeight)/2)")
        wait_for("window.scrollY > 100 && window.scrollY < document.documentElement.scrollHeight-innerHeight-100")

        def modal_wheel(delta, inside=False):
            point = json.loads(browser("eval", "(()=>{const r=document.querySelector('dialog .modal-body').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()")) if inside else {"x":8,"y":300}
            before = json.loads(browser("eval", "window.scrollY"))
            browser("mouse", "move", str(round(point["x"])), str(round(point["y"])))
            browser("mouse", "wheel", str(delta))
            browser("eval", "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))")
            after = json.loads(browser("eval", "window.scrollY"))
            result.setdefault("scroll_observations", []).append({"inside":inside,"delta":delta,"before":before,"after":after})
            assert abs(after-before) <= 1, ("modal scrolled the background", before, after)

        modal_wheel(300)
        modal_wheel(200, inside=True)
        wait_for("document.querySelector('dialog .modal-body').scrollTop > 0")
        browser("eval", "document.querySelector('dialog .modal-body').scrollTop=1e6")
        modal_wheel(600, inside=True)
        browser("eval", "document.querySelector('dialog .modal-body').scrollTop=0")
        modal_wheel(-600, inside=True)
        browser("screenshot", str(record/"modal-scroll-contained.png"))
        button("关闭")
        wait_for("!document.querySelector('dialog[open]')")
        browser("eval", "window.scrollTo(0, (document.documentElement.scrollHeight-innerHeight)/2)")
        unlocked = json.loads(browser("eval", "window.scrollY"))
        browser("mouse", "move", "900", "300")
        browser("mouse", "wheel", "200")
        wait_for("window.scrollY > " + str(unlocked+50))
        checks.append("modal blocks backdrop and edge scroll chaining while its body scrolls, and closing unlocks the page")

        # A retained binding is not proof that its native configuration still exists.
        status_id = harness.rpc("connections.save", {"name":"binding_state","title":"接入状态验收",
            "definition":{"url":harness.url}})["id"]
        harness.changes(status_id, ["hermes:user"])
        hermes_path = harness.home / ".hermes/config.yaml"
        configured = hermes_path.read_text()
        assert "  binding_state:" in configured

        def service_state(expression):
            browser("click", "nav button:first-child")
            button("刷新本机配置")
            wait_for("[...document.querySelectorAll('.service-card')].some(card=>card.querySelector('.service-name strong')?.textContent==='接入状态验收' && (" + expression + "))")

        def account_state(expression):
            button("账号与授权")
            wait_for("[...document.querySelectorAll('.account-card')].some(card=>card.querySelector('.account-heading h2')?.textContent==='接入状态验收' && (" + expression + "))")

        linked_account = "[...card.querySelectorAll('dl > div')].find(row=>row.querySelector('dt')?.textContent==='关联助手')?.querySelector('dd')?.textContent"
        service_state("card.querySelector('.agent-tag')?.textContent.includes('Hermes')")
        account_state(linked_account + " === 'Hermes'")
        hermes_path.write_text(configured.replace("  binding_state:", "  moved_binding_state:", 1))
        assert any(b.get("connectionId")==status_id and b.get("missing") for b in harness.rpc("snapshot")["bindings"])
        service_state("card.innerText.includes('尚未配置助手')")
        account_state(linked_account + " === '尚未接入'")
        wait_for("[...document.querySelectorAll('.account-card')].some(card=>card.querySelector('.account-heading h2')?.textContent==='接入状态验收' && card.querySelector('.binding-warning')?.innerText.includes('Hermes · 配置缺失'))")
        audit("binding-missing")
        browser("scrollintoview", 'button[aria-label="接入状态验收：Hermes · 配置缺失"]')
        browser("screenshot", str(record/"account-binding-missing.png"))
        service_state("card.querySelector('.binding-warning')?.innerText.includes('Hermes · 配置缺失') && !card.querySelector('.agent-tag')")
        browser("scrollintoview", 'button[aria-label="接入状态验收：Hermes · 配置缺失"]')
        browser("screenshot", str(record/"binding-missing.png"))
        browser("find", "role", "button", "click", "--name", "接入状态验收：Hermes · 配置缺失")
        wait_for("document.querySelector('dialog')?.innerText.includes('配置条目缺失，可清理绑定')")
        browser("press", "Escape")
        checks.append("a removed native entry is excluded from both service and account summaries, with a repair link")

        browser("find", "role", "button", "click", "--name", "接入状态验收：Hermes · 配置缺失")
        button("管理")
        wait_for("document.querySelector('dialog select')?.value==='upsert' && document.querySelector('dialog .target')?.innerText.includes('配置缺失') && !document.querySelector('dialog .target')?.innerText.includes('已有接入')")
        button("预览变更")
        browser("wait", "--text", "核对配置变更")
        button("应用配置")
        browser("wait", "--text", "接入结果")
        button("完成")
        service_state("!card.querySelector('.binding-warning') && card.querySelector('.agent-tag')?.innerText.includes('Hermes')")
        account_state(linked_account + " === 'Hermes' && !card.querySelector('.binding-warning')")
        checks.append("managing a missing binding defaults to reattachment and preview/apply repairs both summaries")
        hermes_path.write_text(configured.replace("  binding_state:", "  moved_binding_state:", 1))

        harness.changes(status_id, ["codex:user"])
        service_state("card.querySelector('.agent-tag')?.innerText.includes('Codex') && !card.querySelector('.agent-tag')?.innerText.includes('Hermes') && card.querySelector('.binding-warning')?.innerText.includes('Hermes · 配置缺失')")
        account_state(linked_account + " === 'Codex'")
        hermes_path.write_text("mcp_servers: [broken\n")
        service_state("card.querySelector('.binding-warning')?.innerText.includes('Hermes · 来源无法读取') && card.querySelector('.agent-tag')?.innerText.includes('Codex')")
        account_state(linked_account + " === 'Codex' && card.querySelector('.binding-warning')?.innerText.includes('Hermes · 来源无法读取')")
        checks.append("remaining native bindings stay visible while missing and unreadable sources are reported separately")

        hermes_path.write_text(configured)
        harness.changes(status_id, ["hermes:user"], action="disable")
        service_state("!card.querySelector('.binding-warning') && [...card.querySelectorAll('.agent-tag')].some(tag=>tag.innerText.includes('Hermes') && tag.innerText.includes('已停用'))")
        account_state(linked_account + "?.includes('Hermes') && !card.querySelector('.binding-warning')")
        audit("binding-status")
        browser("screenshot", str(record/"binding-restored.png"))
        harness.changes(status_id, ["hermes:user", "codex:user"], action="remove")
        harness.rpc("connections.delete", {"id":status_id})
        checks.append("restored disabled configurations remain associated without a stale missing warning")
        for name, title in [("gateway_alpha", "聚合服务甲"), ("gateway_beta", "聚合服务乙")]:
            harness.rpc("connections.save", {"name":name,"title":title,"accountLabel":"隔离账号甲" if name == "gateway_alpha" else "隔离账号乙","definition":{"url":harness.url,"headers":{"Authorization":"synthetic-fixture-authorization"}}})
        button("刷新本机配置")
        wait_for("""["聚合服务甲", "聚合服务乙"].every(title =>
            [...document.querySelectorAll('.account-card .account-heading h2')]
                .some(heading => heading.textContent.trim() === title))""")
        button("统一入口")
        browser("click", ".header-actions button.primary")
        browser("find", "label", "入口名称", "fill", "桌面聚合入口")
        browser("uncheck", "dialog .target input[type=checkbox]")
        browser("find", "label", "聚合服务甲", "click")
        browser("find", "label", "聚合服务乙", "click")
        browser("find", "first", ".tool-range > button", "click")
        wait_for("document.querySelector('.tool-range-body')?.innerText.includes('沿用服务范围')")
        browser("find", "label", "仅开放所选工具", "click")
        wait_for("!![...document.querySelectorAll('.tool-range-list label')].find(l=>l.innerText==='read_document')")
        browser("find", "label", "read_document", "click")
        browser("fill", '.tool-range-body input[placeholder="搜索工具名称"]', "SEARCH")
        button("选择搜索结果（1）")
        wait_for("document.querySelector('.tool-range-list input')?.checked === true")
        browser("fill", '.tool-range-body input[placeholder="搜索工具名称"]', "read")
        button("取消搜索结果")
        wait_for("document.querySelector('.tool-range-list input')?.checked === false")
        browser("fill", '.tool-range-body input[placeholder="搜索工具名称"]', "no-matching-tool")
        wait_for("document.querySelector('.tool-range-list')?.innerText.includes('没有匹配') && [...document.querySelectorAll('.tool-range-body button')].filter(b=>b.innerText.includes('搜索结果')).every(b=>b.disabled)")
        browser("fill", '.tool-range-body input[placeholder="搜索工具名称"]', "read")
        button("选择搜索结果（1）")
        browser("fill", '.tool-range-body input[placeholder="搜索工具名称"]', "search")
        button("取消搜索结果")
        clear_field('.tool-range-body input[placeholder="搜索工具名称"]')
        wait_for("[...document.querySelectorAll('.tool-range-list input:checked')].length===1 && [...document.querySelectorAll('.tool-range-list label')].find(l=>l.innerText==='read_document')?.querySelector('input').checked")
        audit("gateway-selection")
        checks.append("entry bulk selection and removal affect only case-insensitive search results, preserve hidden selections and disable empty matches")
        button("保存入口")
        wait_for("document.querySelector('dialog')?.innerText.includes('入口中的服务') && document.querySelectorAll('dialog .binding-detail').length === 2")
        browser("press", "Escape")
        wait_for("document.querySelector('article h2')?.textContent === '桌面聚合入口'")
        card_action_layout("gateway")
        checks.append("aggregate entry actions stay within their cards without overlap or page overflow at five desktop widths")
        button("详情与绑定")
        wait_for("document.querySelector('dialog')?.innerText.includes('入口中的服务')")
        browser("press", "Escape")
        button("添加到助手")
        wait_for("document.querySelectorAll('dialog .mode-choices input').length === 1 && document.querySelector('dialog .mode-choices')?.innerText.includes('统一入口')")
        hermes_target = 'dialog[open] .target input[type=checkbox][value="hermes:user"]'
        modal_checkbox(hermes_target)
        wait_for("document.querySelectorAll('dialog[open] .target input:checked').length === 1 && document.querySelector('dialog[open] .target input:checked')?.closest('label').innerText.includes('Hermes · 用户配置')")
        button("预览变更")
        browser("wait", "--text", "核对配置变更")
        button("应用配置")
        browser("wait", "--text", "接入结果")
        button("完成")
        native_before = hermes_path.read_bytes()
        button("服务与工具范围")
        wait_for("document.querySelector('dialog .target input')?.checked === false")
        browser("find", "label", "聚合服务乙", "click")
        button("保存入口")
        wait_for("document.querySelector('dialog')?.innerText.includes('入口中的服务') && document.querySelectorAll('dialog .binding-detail').length === 2")
        browser("press", "Escape")
        wait_for("!document.querySelector('dialog[open]')")
        assert hermes_path.read_bytes() == native_before
        wait_for("document.querySelector('article')?.innerText.includes('1 项托管服务')")
        browser("screenshot", str(record/"gateway-entry.png"))
        audit("gateways")
        entry = harness.rpc("gateway.list")[0]
        assert not entry.get("dynamicTools")
        assert entry["members"][0]["includeTools"] == ["read_document"]
        alias = entry["members"][0]["namespace"] + "__read_document"
        import urllib.request
        def stats():
            with urllib.request.urlopen(f"http://127.0.0.1:{harness.port}/stats",timeout=5) as response:
                return json.load(response)
        calls_before = stats()["calls"]
        button("工具 CLI")
        wait_for("!!document.querySelector('.cli-tools button')")
        assert stats()["calls"] == calls_before
        browser("select", ".cli-source select", entry["members"][0]["connectionId"])
        wait_for("document.querySelectorAll('.cli-tools input').length === 2")
        browser("find", "label", "导出 read_document", "click")
        browser("fill", ".cli-tool-selection > label input", "SEARCH")
        button("选择搜索结果（1）")
        browser("fill", ".cli-tool-selection > label input", "read")
        button("取消搜索结果")
        browser("fill", ".cli-tool-selection > label input", "no-matching-tool")
        wait_for("document.querySelector('.cli-tools')?.innerText.includes('没有匹配') && [...document.querySelectorAll('.cli-tool-selection button')].filter(b=>b.innerText.includes('搜索结果')).every(b=>b.disabled)")
        clear_field(".cli-tool-selection > label input")
        wait_for("document.querySelectorAll('.cli-tools input:checked').length === 1 && document.querySelector('input[aria-label=\"导出 search_documents\"]')?.checked === true")
        assert stats()["calls"] == calls_before
        checks.append("CLI bulk selection and removal preserve hidden selections and do not execute tools")
        browser("select", ".cli-source select", entry["id"])
        wait_for("document.querySelectorAll('.cli-tools input').length === 1 && !!document.querySelector('.cli-tools button')")
        browser("find", "label", "导出 " + alias, "click")
        button("查看 " + alias + " 参数")
        wait_for("!!document.querySelector('.cli-tool-help textarea')")
        wait_for("document.querySelector('.cli-tool-name small')?.innerText.includes('隔离账号甲') && document.querySelector('.cli-source select option:checked')?.innerText.includes('统一入口')")
        wait_for("document.querySelector('.cli-tool-help').getBoundingClientRect().bottom <= document.querySelector('.cli-generation').getBoundingClientRect().top")
        for number in ["9007199254740993", "1e400"]:
            browser("find", "label", "调用参数（JSON 对象）", "fill", '{"id":"weekly-fixture","delay_ms":' + number + '}')
            button("实际调用一次")
            wait_for("document.querySelector('.cli-workflow [role=alert]')?.innerText.includes('精确')")
            assert stats()["calls"] == calls_before
        checks.append("unsafe JSON integers and non-finite numbers are refused in the desktop before any upstream dispatch")
        browser("find", "label", "调用参数（JSON 对象）", "fill", '{"id":"weekly-fixture"}')
        audit("tool-cli")
        browser("screenshot", str(record/"tool-cli.png"))
        browser("eval", "(()=>{const b=[...document.querySelectorAll('dialog button')].find(b=>b.innerText==='实际调用一次');b.click();b.click()})()")
        wait_for("!!document.querySelector('.cli-result') && !document.querySelector('dialog footer .primary').textContent.includes('调用工具')")
        assert stats()["calls"] == calls_before + 1
        browser("find", "label", "命令名称", "fill", "desktop-tools")
        button("选择目录")
        button("生成 CLI")
        wait_for("!!document.querySelector('.cli-generated')")
        manifest = record / "desktop-tools/desktop-tools.mcplink.json"
        assert manifest.is_file() and "synthetic-fixture-authorization" not in manifest.read_text()
        button("复制清单位置")
        wait_for("document.querySelector('.cli-workflow')?.innerText.includes('已复制清单位置')")
        # Windows accepts either separator, and the renderer appends a child to
        # the native dialog path. Verify the copied path opens the generated
        # file, rather than demanding one equivalent path spelling.
        assert Path(json.loads(browser("eval", "window.__fixtureClipboard"))).samefile(manifest)
        button("检查已有 CLI")
        wait_for("document.querySelector('.cli-contract')?.innerText.includes('工具契约一致')")
        browser("screenshot", str(record/"tool-cli-generated.png"))
        original_manifest = manifest.read_bytes()
        member_id = entry["members"][0]["connectionId"]
        detail = harness.rpc("connections.detail", {"id": member_id})
        harness.rpc("connections.save", {"id": member_id, "name": detail["connection"]["name"], "title": detail["connection"]["title"], "accountLabel": detail["connection"]["accountLabel"], "definition": detail["definition"] | {"url": f"http://127.0.0.1:{harness.port}/mcp-generated-changed"}})
        button("检查已有 CLI")
        wait_for("[...document.querySelectorAll('.cli-workflow [role=status]')].some(e=>e.innerText.includes('已变化') && e.innerText.includes('newOptionalFlag') && e.innerText.includes('BOOLEAN，可选'))")
        audit("cli-contract-changed")
        browser("screenshot", str(record/"tool-cli-contract-changed.png"))
        completed = json.loads(browser("eval", "window.__fixtureToolDiscoveryCompleted || 0"))
        button("刷新工具")
        wait_for("window.__fixtureToolDiscoveryCompleted > " + str(completed) + " && !!document.querySelector('.cli-tools button') && !document.querySelector('.cli-source > button').disabled")
        button("查看 " + alias + " 参数")
        wait_for("document.querySelector('.cli-parameters')?.innerText.includes('newOptionalFlag')")
        harness.rpc("credentials.update", {"id": member_id, "value": "synthetic-invalid-authorization"})
        button("检查已有 CLI")
        wait_for("[...document.querySelectorAll('.cli-workflow [role=status]')].some(e=>e.innerText.includes('未能核验') && e.innerText.includes('授权不可用') && !e.innerText.includes('当前不可用'))")
        audit("cli-contract-unchecked")
        browser("screenshot", str(record/"tool-cli-contract-unchecked.png"))
        harness.rpc("credentials.update", {"id": member_id, "value": "synthetic-fixture-authorization"})
        current_detail = harness.rpc("connections.detail", {"id": member_id})
        harness.rpc("connections.save", {"id": member_id, "name": current_detail["connection"]["name"], "title": current_detail["connection"]["title"], "accountLabel": current_detail["connection"]["accountLabel"], "definition": current_detail["definition"] | {"url": harness.url}})
        button("检查已有 CLI")
        wait_for("document.querySelector('.cli-contract')?.innerText.includes('工具契约一致')")
        assert manifest.read_bytes() == original_manifest and stats()["calls"] == calls_before + 1
        checks.append("contract UI shows parameter differences and distinguishes a failed member from removed tools, without calling or rewriting files")
        button("关闭")
        checks.append("desktop shows service/account ownership, explains a tool, guards double submission, generates and checks a credential-free CLI with explicit directory selection")
        wait_for("!document.querySelector('dialog[open], [aria-busy=true]') && document.querySelector('.gateway-stats')?.innerText.includes('上次发现')")
        button("通知助手刷新")
        checks.append("entry exposes an explicit list-refresh action")
        member_id = entry["members"][0]["connectionId"]
        harness.rpc("credentials.update", {"id": member_id, "value": "synthetic-invalid-authorization"})
        button("服务与工具范围")
        browser("find", "first", ".tool-range > button", "click")
        wait_for("!!document.querySelector('.tool-range-body [role=alert]')")
        browser("find", "label", "仅开放所选工具", "click")
        wait_for("document.querySelector('.tool-range-list input')?.checked === true")
        button("保存入口")
        wait_for("document.querySelector('dialog')?.innerText.includes('入口中的服务')")
        browser("press", "Escape")
        assert harness.rpc("gateway.list")[0]["members"][0]["includeTools"] == ["read_document"]
        harness.rpc("credentials.update", {"id": member_id, "value": "synthetic-fixture-authorization"})
        assert harness.rpc("connections.probe", {"id": member_id})["connection"]["status"] == "ready"
        checks.append("a failed tool discovery preserves the entry's saved allowlist through edit and save")
        button("账号与授权")
        wait_for("![...document.querySelectorAll('article h2')].some(h=>h.textContent === '桌面聚合入口') && [...document.querySelectorAll('article')].some(a=>a.querySelector('h2')?.textContent === '聚合服务甲' && a.innerText.includes('Hermes'))")
        card_action_layout("accounts")
        checks.append("account card actions preserve their layout at five desktop widths")
        browser("click", "nav button:first-child")
        wait_for("![...document.querySelectorAll('.service-name')].some(b=>b.innerText.includes('桌面聚合入口'))")
        checks.append("desktop creates an aggregate entry, configures Hermes once, updates its service view without rewriting native config and attributes shared accounts correctly")
        button("统一入口")
        browser("click", ".header-actions button.primary")
        browser("find", "label", "入口名称", "fill", "异步关闭入口")
        button("保存入口")
        browser("press", "Escape")
        wait_for("document.querySelectorAll('.account-card').length === 2 && !document.querySelector('dialog[open]')")
        card_action_layout("multiple-entries")
        checks.append("closing an aggregate editor during an in-flight save refreshes the entry without reopening a dialog")

        # HTTP definition inspection must remain separate from real API calls.
        browser("click", "nav button:first-child")
        button("添加 MCP")
        browser("find", "label", "显示名称", "fill", "HTTP API 桌面验收")
        browser("find", "label", "服务标识", "fill", "desktop_http_api")
        browser("select", "dialog[open] select", "http-api")
        browser("find", "label", "HTTP API 基础 URL", "fill", api.endpoint)
        definition = {"tools": [http_tool()]}
        browser("fill", 'dialog textarea[aria-label="HTTP API 工具与请求映射"]', json.dumps(definition))
        browser("find", "label", "Authorization 值", "fill", "Bearer fixture-http-api")
        button("保存连接")
        wait_for("!document.querySelector('dialog[open]')")
        button("HTTP API 桌面验收 详情")
        button("查看工具")
        wait_for("[...document.querySelectorAll('dialog details summary code')].some(n=>n.textContent==='echo')")
        wait_for("document.querySelector('.toast')?.innerText.includes('尚未核验') || document.body.innerText.includes('本地工具定义有效')")
        assert not api.requests
        button("运行探测")
        wait_for("document.querySelector('dialog')?.innerText.includes('未配置探测操作')")
        assert not api.requests
        button("取消")
        checks.append("HTTP API editor saves a definition, and unverified local tools remain visible without a network call or invented probe")

        button("HTTP API 桌面验收 详情")
        button("编辑")
        wait_for("!!document.querySelector('dialog textarea[aria-label=\"HTTP API 工具与请求映射\"]') && !document.querySelector('dialog button.primary').disabled")
        payload = {"id":"desktop-probe","count":1,"enabled":False,"items":[1]}
        definition["probe"] = {"tool":"echo","arguments":payload}
        browser("fill", 'dialog textarea[aria-label="HTTP API 工具与请求映射"]', json.dumps(definition))
        button("保存连接")
        wait_for("!document.querySelector('dialog[open]')")
        button("HTTP API 桌面验收 详情")
        button("运行探测")
        wait_for("document.querySelector('dialog')?.innerText.includes('POST /echo/{id}')")
        assert "fixture-http-api" not in browser("get", "text", "dialog")
        assert not api.requests
        button("取消")
        assert not api.requests
        checks.append("probe confirmation identifies the saved HTTP operation, hides managed credentials, and cancelling sends no request")

        api_id = next(c["id"] for c in harness.rpc("snapshot")["connections"] if c["name"] == "desktop_http_api")
        button("HTTP API 桌面验收 详情")
        button("运行探测")
        wait_for("document.querySelector('dialog')?.innerText.includes('POST /echo/{id}')")
        harness.rpc("credentials.update", {"id":api_id,"value":"Bearer fixture-http-api"})
        button("确认并运行一次")
        wait_for("document.querySelector('dialog [role=alert]')?.innerText.includes('变化')")
        assert not api.requests
        button("关闭")
        checks.append("a changed connection rejects the pending desktop probe before any HTTP dispatch")

        button("HTTP API 桌面验收 详情")
        button("运行探测")
        wait_for("document.querySelector('dialog')?.innerText.includes('POST /echo/{id}')")
        browser("eval", "(()=>{const b=document.querySelector('dialog button.primary');b.click();b.click()})()")
        wait_for("document.querySelector('dialog')?.innerText.includes('真实探测调用已通过')")
        assert len(api.requests) == 1
        audit("http-probe")
        button("关闭")
        checks.append("one explicit desktop confirmation performs exactly one authenticated HTTP probe and updates the verified state")

        detail = harness.rpc("connections.detail", {"id":api_id})
        definition["tools"][0]["path"] = "/slow/{id}"
        detail["definition"]["httpApi"] = definition
        harness.rpc("connections.save", {"id":api_id,"name":"desktop_http_api","title":"HTTP API 桌面验收","definition":detail["definition"]})
        button("刷新本机配置")
        button("HTTP API 桌面验收 详情")
        button("运行探测")
        wait_for("document.querySelector('dialog')?.innerText.includes('POST /slow/{id}')")
        button("确认并运行一次")
        browser("press", "Escape")
        wait_for("!document.querySelector('dialog[open]') && document.body.innerText.includes('HTTP API 桌面验收')")
        deadline = time.monotonic() + 8
        while harness.rpc("connections.detail", {"id":api_id})["connection"]["status"] != "ready":
            assert time.monotonic() < deadline
            time.sleep(.05)
        assert len(api.requests) == 2
        wait_for("!document.querySelector('dialog[open]')")
        checks.append("closing an in-flight probe keeps the dialog closed after completion and does not replay the operation")

        harness.rpc("credentials.update", {"id":api_id,"value":"Bearer synthetic-invalid-api"})
        button("刷新本机配置")
        button("HTTP API 桌面验收 详情")
        button("运行探测")
        wait_for("document.querySelector('dialog')?.innerText.includes('POST /slow/{id}')")
        button("确认并运行一次")
        wait_for("document.querySelector('dialog')?.innerText.includes('HTTP 401')")
        assert len(api.requests) == 3
        wait_for("document.querySelector('dialog button.primary').disabled")
        button("关闭")
        button("HTTP API 桌面验收 详情")
        button("查看工具")
        wait_for("[...document.querySelectorAll('dialog details summary code')].some(n=>n.textContent==='echo')")
        # Toasts intentionally expire after seven seconds. The service detail
        # is the persistent state, including on a slow browser runner.
        browser("eval", "document.querySelector('.toast button')?.click()")
        wait_for("!document.querySelector('.toast')")
        wait_for("document.querySelector('dialog .diagnostics')?.innerText.includes('HTTP 401')")
        failed_detail = harness.rpc("connections.detail", {"id": api_id})["connection"]
        assert failed_detail["status"] != "ready" and "HTTP 401" in failed_detail["lastError"]
        assert len(api.requests) == 3
        checks.append("a failed real probe remains failed, cannot replay from its confirmation, and local inspection still shows tools plus the last upstream failure")

        delay_inspection.set()
        button("查看工具")
        assert inspection_held.wait(10), "The local tool inspection response was not held"
        browser("press", "Escape")
        wait_for("!document.querySelector('dialog[open], .toast')")
        inspection_release.set()
        wait_for("document.querySelector('.toast')?.innerText.includes('上次上游调用未通过')")
        assert json.loads(browser("eval", "!document.querySelector('dialog[open]')"))
        assert len(api.requests) == 3
        checks.append("a delayed local tool inspection keeps a dismissed service dialog closed and sends no upstream request")
        browser("click", "nav button:first-child")
        recovery_forms_acceptance()
        result["conclusion"]="PASS"
    finally:
        stale_release.set()
        inspection_release.set()
        oauth_release.set()
        try:
            if result["conclusion"] != "PASS":
                # Public logs contain only allowlisted, synthetic state; raw diagnostics stay private.
                print("RENDERER_FAILURE " + json.dumps({"action":current_action,"completedChecks":len(checks),"lastPassed":checks[-1] if checks else None}), flush=True)
                try:
                    # Only geometry and checkbox state enter public CI logs.
                    # Do not print paths, input values or dialog/business text.
                    state = json.loads(browser("eval", """(() => {
                        const dialog = document.querySelector('dialog[open]');
                        const input = dialog?.querySelector('.target input[value="hermes:user"]');
                        const r = input?.getBoundingClientRect();
                        return {viewport:[innerWidth,innerHeight], openDialogCount:document.querySelectorAll('dialog[open]').length,
                            targetPresent:!!input, disabled:input?.disabled, checked:input?.checked,
                            bounds:r ? {x:r.x,y:r.y,width:r.width,height:r.height}:null};
                    })()"""))
                    print("RENDERER_FAILURE_GEOMETRY " + json.dumps(state), flush=True)
                except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
                    pass
                try:
                    (record/"failure-snapshot.txt").write_text(browser("snapshot"))
                    browser("screenshot", str(record/"failure.png"))
                except (OSError, subprocess.SubprocessError):
                    pass
                try:
                    browser("close")
                except (OSError, subprocess.SubprocessError):
                    pass
            else:
                browser("close")
        finally:
            server.shutdown()
            server.server_close()
            api.close()
            harness.close(False)
            shim.unlink(missing_ok=True)
            (record/"report.json").write_text(json.dumps({**result,"checks":checks},indent=2)+"\n")
    print("PASS", record)


if __name__ == "__main__":
    main()

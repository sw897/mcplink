import React, { useEffect, useState } from "react";
import { ArrowRight, KeyRound, Loader2 } from "lucide-react";
import { Connection, Definition, rpc } from "./contracts";
import { Modal } from "./Modal";
import { CredentialInput, OpenApiImport } from "./OpenApiImport";

import { suggestName } from "./serviceInput";

export function Editor({
  existing,
  connection,
  sharedAgents,
  onClose,
  onDone,
}: {
  existing: Connection[];
  connection?: Connection;
  sharedAgents: string[];
  onClose: () => void;
  onDone: (saved: Connection, check: boolean) => Promise<void>;
}) {
  const [name, setName] = useState(connection?.name || "");
  const [title, setTitle] = useState(connection?.title || "");
  const [type, setType] = useState("http");
  const [url, setUrl] = useState("");
  const [approvedOrigin, setApprovedOrigin] = useState<string>();
  const [command, setCommand] = useState("");
  const [paste, setPaste] = useState("");
  const [parsing, setParsing] = useState(false);
  const [pasteError, setPasteError] = useState("");
  const proposed = suggestName(title, type === "stdio" ? "" : url, existing);
  const [args, setArgs] = useState("");
  const [account, setAccount] = useState(connection?.accountLabel || "");
  const [token, setToken] = useState("");
  const [environment, setEnvironment] = useState("{}");
  const [customHeaders, setCustomHeaders] = useState("{}");
  const [httpApi, setHttpApi] = useState('{"tools": []}');
  const [cwd, setCwd] = useState("");
  const [definition, setDefinition] = useState<Definition>();
  const [pending, setPending] = useState(false);
  const saving = React.useRef(false);
  const [error, setError] = useState("");
  const [transferHeaders, setTransferHeaders] = useState<
    Record<string, string>
  >({});
  const [importedTools, setImportedTools] = useState<string[]>();
  const [importRange, setImportRange] = useState<"current" | "imported">();
  const [importedCredentials, setImportedCredentials] = useState<
    CredentialInput[]
  >([]);
  const [importedValues, setImportedValues] = useState<Record<string, string>>(
    {},
  );
  useEffect(() => {
    if (connection) {
      let active = true;
      setDefinition(undefined);
      setError("");
      void rpc<{ connection?: Connection; definition: Definition }>(
        connection.detected
          ? "connections.source_detail"
          : "connections.detail",
        connection.detected
          ? { sourceId: connection.sourceId, sourceName: connection.name }
          : { id: connection.id },
      )
        .then((result) => {
          if (!active) return;
          const current = result.connection || connection;
          setName(current.name);
          setTitle(current.title);
          setAccount(current.accountLabel);
          setDefinition(result.definition);
          setType(
            result.definition.httpApi
              ? "http-api"
              : result.definition.url
                ? "http"
                : "stdio",
          );
          setHttpApi(
            JSON.stringify(result.definition.httpApi || { tools: [] }, null, 2),
          );
          setUrl(result.definition.url || "");
          setApprovedOrigin(result.definition.privateNetworkOrigin);
          setCommand(result.definition.command || "");
          setArgs(result.definition.args.join("\n"));
          setEnvironment(JSON.stringify(result.definition.env, null, 2));
          setCustomHeaders(JSON.stringify(result.definition.headers, null, 2));
          setCwd(result.definition.cwd || "");
        })
        .catch((error) => {
          if (active) setError(error.message);
        });
      return () => {
        active = false;
      };
    }
  }, [connection]);
  const origin = (address: string) => {
    try {
      return new URL(address).origin;
    } catch {
      return address;
    }
  };
  const originChanged =
    type !== "stdio" &&
    !!definition?.url &&
    !!url &&
    origin(definition.url) !== origin(url);
  const privateOrigin = origin(url);
  const updateUrl = (value: string) => {
    setUrl(value);
    setApprovedOrigin((current) =>
      current === origin(value) ? current : undefined,
    );
  };
  const transferFields =
    type === "http-api" &&
    connection &&
    !connection.detected &&
    definition?.command
      ? Object.keys(definition.env)
      : [];
  const loading = !!connection && !definition;
  const hasAllowlist =
    !!definition?.includeSpecified || !!definition?.includeTools?.length;
  const reviewRange =
    type === "http-api" &&
    !!importedTools &&
    !!connection &&
    (hasAllowlist || !!definition?.excludeTools?.length);
  const retainedToolCount = importedTools?.filter(
    (tool) =>
      (!hasAllowlist || definition?.includeTools?.includes(tool)) &&
      !definition?.excludeTools?.includes(tool),
  ).length;
  const close = () => {
    if (!saving.current) onClose();
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving.current || parsing || loading || (reviewRange && !importRange))
      return;
    saving.current = true;
    setPending(true);
    setError("");
    try {
      if (type === "stdio" && args.includes("<替换为可信软件包名>"))
        throw new Error("请将示例占位符替换为核对过的软件包名。");
      const next: Definition = {
        args: [],
        env: {},
        headers: {},
        enabled: true,
        oauth: false,
        ...definition,
        command: type === "stdio" ? command : undefined,
        url: type !== "stdio" ? url : undefined,
        privateNetworkOrigin: type !== "stdio" ? approvedOrigin : undefined,
        httpApi: type === "http-api" ? JSON.parse(httpApi) : undefined,
      };
      if (type === "stdio") {
        next.args =
          definition && args === definition.args.join("\n")
            ? definition.args
            : args === ""
              ? []
              : args.split("\n");
        next.headers = {};
        next.oauth = false;
        next.clientId = undefined;
        next.clientSecret = undefined;
        next.oauthScopes = [];
        next.oauthCallbackPort = undefined;
        next.cwd = cwd || undefined;
        next.env = JSON.parse(environment);
      } else {
        if (definition?.command) {
          next.args = [];
          next.env = {};
          next.cwd = undefined;
        }
        next.headers = JSON.parse(customHeaders);
        for (const [key, value] of Object.entries(
          type === "http-api" ? importedValues : {},
        )) {
          if (!value) continue;
          next.headers = Object.fromEntries(
            Object.entries(next.headers).filter(
              ([old]) => old.toLowerCase() !== key.toLowerCase(),
            ),
          );
          next.headers[key] = value;
        }
      }
      for (const map of [next.env, next.headers]) {
        if (
          !map ||
          Array.isArray(map) ||
          typeof map !== "object" ||
          Object.values(map).some((v) => typeof v !== "string")
        )
          throw new Error("环境变量与请求头需要键值均为字符串的 JSON 对象");
      }
      if (type === "http-api") {
        next.oauth = false;
        next.clientId = undefined;
        next.clientSecret = undefined;
        next.oauthScopes = [];
        next.oauthCallbackPort = undefined;
        if (importedTools && (!reviewRange || importRange === "imported")) {
          next.includeTools = importedTools;
          next.includeSpecified = true;
        }
      }
      if (token && type !== "stdio") {
        next.headers = Object.fromEntries(
          Object.entries(next.headers).filter(
            ([key]) => key.toLowerCase() !== "authorization",
          ),
        );
        next.headers.Authorization = token;
        next.oauth = false;
      }
      const credentialMappings = transferFields.flatMap((name) => {
        const header = transferHeaders[name]?.trim();
        return header
          ? [
              {
                from: { field: "env", name },
                to: { field: "headers", name: header },
              },
            ]
          : [];
      });
      const check =
        (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
        "check";
      const identifier = name.trim() || proposed;
      const saved = await rpc<Connection>("connections.save", {
        ...(connection?.detected
          ? { sourceId: connection.sourceId, sourceName: connection.name }
          : { id: connection?.id }),
        name: identifier,
        title: title.trim() || identifier,
        accountLabel: account || "默认账号",
        definition: next,
        ...(credentialMappings.length ? { credentialMappings } : {}),
      });
      await onDone(saved, check);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      saving.current = false;
      setPending(false);
    }
  };
  return (
    <Modal
      title={
        connection?.detected
          ? "编辑并纳入托管"
          : connection
            ? "编辑服务连接"
            : "添加 MCP 服务"
      }
      onClose={close}
      closeDisabled={pending}
    >
      <form className="modal-body" onSubmit={(event) => void save(event)}>
        {connection?.detected && (
          <p className="field-help">
            保存后由 mcplink 托管此连接。原客户端配置保留在原处。
          </p>
        )}
        <fieldset
          className="editor-fields"
          disabled={pending || loading || parsing}
        >
          {!connection && type !== "http-api" && (
            <details className="paste-panel">
              <summary>粘贴 MCP 地址、JSON 或 TOML 配置</summary>
              <p>仅解析一个服务，不自动连接。请勿粘贴密钥或完整客户端配置。</p>
              <div className="samples">
                {Object.entries({
                  "远程 MCP":
                    '{"mcpServers":{"docs":{"url":"https://example.com/mcp"}}}',
                  "本地 npx":
                    '{"command":"npx","args":["-y","<替换为可信软件包名>"]}',
                  "本地 uvx":
                    '[mcp_servers.local]\ncommand = "uvx"\nargs = ["<替换为可信软件包名>"]',
                }).map(([label, value]) => (
                  <button
                    type="button"
                    className="text-button"
                    key={label}
                    onClick={() => {
                      setPaste(value);
                      setPasteError("");
                    }}
                  >
                    {label} 示例
                  </button>
                ))}
              </div>
              <textarea
                rows={3}
                aria-label="粘贴配置"
                spellCheck={false}
                value={paste}
                onChange={(e) => setPaste(e.target.value)}
                placeholder={
                  '{"mcpServers":{"docs":{"url":"https://example.com/mcp"}}}'
                }
              />
              <button
                type="button"
                className="button small"
                disabled={!paste.trim()}
                onClick={async (e) => {
                  const panel = e.currentTarget.closest("details");
                  setParsing(true);
                  try {
                    const item = await rpc<{
                      title: string;
                      url: string;
                      command: string;
                      args: string;
                    }>("connections.parse_input", { text: paste });
                    setType(item.command ? "stdio" : "http");
                    setTitle(item.title);
                    setName("");
                    updateUrl(item.url);
                    setApprovedOrigin(undefined);
                    setToken("");
                    setAccount("");
                    setEnvironment("{}");
                    setCwd("");
                    setCustomHeaders("{}");
                    setCommand(item.command);
                    setArgs(item.args);
                    setPaste("");
                    setPasteError("");
                    panel?.removeAttribute("open");
                  } catch (err) {
                    setPasteError((err as Error).message);
                  } finally {
                    setParsing(false);
                  }
                }}
              >
                填入表单
              </button>
              {pasteError && (
                <p role="alert" className="inline-error">
                  {pasteError}
                </p>
              )}
            </details>
          )}
          <div className="form-grid">
            <label className="field">
              <span>显示名称</span>
              <input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="例如 腾讯文档 · 工作账号"
              />
            </label>
            <label className="field">
              <span>服务标识{!connection && " · 自动生成"}</span>
              <input
                required={!!connection}
                pattern={"[A-Za-z0-9_\\-]{1,80}"}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={proposed}
                title="使用英文、数字、下划线或连字符，最多 80 个字符"
              />
            </label>
          </div>
          <label className="field">
            <span>服务类型</span>
            <select
              value={type}
              onChange={(event) => setType(event.target.value)}
            >
              <option value="http">粘贴服务地址 · HTTP MCP</option>
              <option value="http-api">高级 · HTTP API 转 MCP</option>
              <option value="stdio">运行本地服务 · STDIO</option>
            </select>
          </label>
          {type !== "stdio" ? (
            <>
              <label className="field">
                <span>
                  {type === "http-api" ? "HTTP API 基础 URL" : "MCP 地址"}
                </span>
                <input
                  required
                  value={url}
                  onChange={(event) => updateUrl(event.target.value)}
                  placeholder={
                    type === "http-api"
                      ? "https://api.example.com"
                      : "https://example.com/mcp"
                  }
                />
              </label>
              {privateOrigin.startsWith("https://") && (
                <label className="field">
                  <span>
                    <input
                      type="checkbox"
                      checked={approvedOrigin === privateOrigin}
                      onChange={(event) =>
                        setApprovedOrigin(
                          event.target.checked ? privateOrigin : undefined,
                        )
                      }
                    />
                    允许此 HTTPS 来源访问内网
                  </span>
                  <small className="field-help">{privateOrigin}</small>
                </label>
              )}
              {type === "http-api" && (
                <OpenApiImport
                  disabled={pending}
                  onApply={(result) => {
                    updateUrl(result.definition.url || "");
                    setHttpApi(
                      JSON.stringify(result.definition.httpApi, null, 2),
                    );
                    setName((current) => current || result.suggestedName);
                    setTitle((current) => current || result.title);
                    setImportedTools(result.definition.includeTools || []);
                    setImportRange(undefined);
                    setImportedCredentials(result.credentialInputs);
                    setImportedValues({});
                  }}
                />
              )}
              {transferFields.length > 0 && (
                <details className="field">
                  <summary>迁移已存环境变量</summary>
                  <p className="field-help">
                    填写目标请求头名称。保存时会核对目标服务并请你确认。
                  </p>
                  {transferFields.map((name) => (
                    <label className="field" key={name}>
                      <span>{name} 的目标请求头</span>
                      <input
                        value={transferHeaders[name] || ""}
                        onChange={(event) =>
                          setTransferHeaders((current) => ({
                            ...current,
                            [name]: event.target.value,
                          }))
                        }
                        placeholder="可留空"
                        maxLength={256}
                        autoComplete="off"
                      />
                    </label>
                  ))}
                </details>
              )}
              {reviewRange && (
                <fieldset className="field" aria-label="导入后的工具范围">
                  <p className="field-help">
                    此连接已有工具范围限制。原有排除项继续生效。
                  </p>
                  <label>
                    <input
                      type="radio"
                      name="import-range"
                      checked={importRange === "current"}
                      onChange={() => setImportRange("current")}
                    />
                    保留现有范围（本次导入中 {retainedToolCount} 项可用）
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="import-range"
                      checked={importRange === "imported"}
                      onChange={() => setImportRange("imported")}
                    />
                    使用本次选中的操作
                  </label>
                </fieldset>
              )}
              {type === "http-api" && importedCredentials.length > 0 && (
                <div className="import-credentials">
                  <p className="field-help">
                    所选操作需要以下认证。文档没有提供实际凭据；可以在此填写，或保存后再配置。
                  </p>
                  {importedCredentials
                    .filter(
                      (item) => item.header.toLowerCase() !== "authorization",
                    )
                    .map((item) => (
                      <label className="field" key={item.header}>
                        <span>{item.header}</span>
                        <input
                          type="password"
                          autoComplete="off"
                          value={importedValues[item.header] || ""}
                          placeholder={item.hint}
                          onChange={(event) =>
                            setImportedValues((current) => ({
                              ...current,
                              [item.header]: event.target.value,
                            }))
                          }
                        />
                      </label>
                    ))}
                </div>
              )}
              {type === "http-api" && (
                <label className="field">
                  <span>工具与请求映射 · JSON</span>
                  <textarea
                    aria-label="HTTP API 工具与请求映射"
                    rows={12}
                    value={httpApi}
                    onChange={(event) => setHttpApi(event.target.value)}
                    spellCheck={false}
                  />
                  <span className="field-help">
                    填写工具参数、HTTP
                    请求与结果映射。凭据使用下方认证字段；此服务通过 mcplink
                    共享入口调用。
                  </span>
                </label>
              )}
              {originChanged && (
                <div className="warning-banner" role="status">
                  保存后连接将暂停，旧地址的认证不会发送到新地址。请在账号页设置新凭据，或确认地址后重新连接。
                  {sharedAgents.length > 0 && (
                    <p>受影响的共享 Agent · {sharedAgents.join("、")}</p>
                  )}
                </div>
              )}
              <label className="field">
                <span>认证信息 · Authorization 值（选填）</span>
                <input
                  type="password"
                  autoComplete="off"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  placeholder={
                    connection
                      ? originChanged
                        ? "新地址的认证值"
                        : "留空保留现有认证"
                      : "按要求填写完整值，例如 Bearer …，或留空检查登录要求"
                  }
                />
              </label>
              {!connection && (
                <p className="field-help">
                  使用网页登录的服务可先留空。检查提示需要授权时，选择“设置认证”。
                </p>
              )}
              <label className="field">
                <span>账号标签（选填）</span>
                <input
                  value={account}
                  onChange={(event) => setAccount(event.target.value)}
                  placeholder="工作账号（用于本机识别）"
                />
              </label>
            </>
          ) : (
            <>
              <label className="field">
                <span>启动命令</span>
                <input
                  required
                  value={command}
                  onChange={(event) => setCommand(event.target.value)}
                  placeholder="npx 或可执行文件完整路径"
                />
              </label>
              <label className="field">
                <span>启动参数，每行一个。编号标记保留对应的已存参数。</span>
                <textarea
                  value={args}
                  onChange={(event) => setArgs(event.target.value)}
                  placeholder={
                    "-y\n@modelcontextprotocol/server-filesystem\n/path/to/folder"
                  }
                  rows={4}
                />
              </label>
            </>
          )}
          {type === "stdio" && (
            <p className="field-help">
              检查时会在本机执行命令。请先核对程序来源和所有参数。
            </p>
          )}
          <details className="oauth-option">
            <summary>更多连接设置</summary>
            {type === "stdio" ? (
              <>
                <label className="field">
                  <span>工作目录</span>
                  <input
                    value={cwd}
                    onChange={(e) => setCwd(e.target.value)}
                    placeholder="可留空"
                  />
                </label>
                <label className="field">
                  <span>环境变量 · JSON</span>
                  <textarea
                    rows={4}
                    value={environment}
                    onChange={(e) => setEnvironment(e.target.value)}
                    spellCheck={false}
                  />
                </label>
              </>
            ) : (
              <label className="field">
                <span>自定义请求头 · JSON</span>
                <textarea
                  rows={4}
                  value={customHeaders}
                  onChange={(e) => setCustomHeaders(e.target.value)}
                  spellCheck={false}
                />
              </label>
            )}
            <p className="field-help">
              •••••••• 表示保留已存值；变量引用可使用 $&#123;env:NAME&#125;。
            </p>
          </details>
        </fieldset>
        {error && (
          <div className="warning-banner" role="alert">
            {error}
          </div>
        )}
        <footer className="modal-footer">
          <button
            type="button"
            className="button"
            disabled={pending}
            onClick={close}
          >
            取消
          </button>
          {!connection && type !== "http-api" && (
            <button
              className="button"
              type="submit"
              disabled={pending || parsing}
            >
              仅保存
            </button>
          )}
          <button
            value={!connection && type !== "http-api" ? "check" : "save"}
            className="button primary"
            disabled={
              pending || parsing || loading || (reviewRange && !importRange)
            }
          >
            {(pending || (loading && !error)) && (
              <Loader2 className="spin" size={15} />
            )}
            {connection?.detected
              ? "保存并纳入托管"
              : connection || type === "http-api"
                ? "保存连接"
                : type === "stdio"
                  ? "保存并运行检查"
                  : "保存并检查"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

export function CredentialDialog({
  connection,
  onClose,
  onDone,
}: {
  connection: Connection;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [token, setToken] = useState("");
  const [pending, setPending] = useState(false);
  const working = React.useRef(false);
  const [error, setError] = useState("");
  const [oauth, setOauth] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [scopes, setScopes] = useState("");
  const [callbackPort, setCallbackPort] = useState("");
  const [oauthLoaded, setOauthLoaded] = useState(false);
  const [oauthSaved, setOauthSaved] = useState(false);
  useEffect(() => {
    let active = true;
    void rpc<{ definition: Definition }>("connections.detail", {
      id: connection.id,
    })
      .then(({ definition }) => {
        if (!active) return;
        setClientId(definition.clientId || "");
        setClientSecret(definition.clientSecret || "");
        setScopes((definition.oauthScopes || []).join(" "));
        setCallbackPort(definition.oauthCallbackPort?.toString() || "");
        setOauthLoaded(true);
      })
      .catch((error) => {
        if (active) setError(error.message);
      });
    return () => {
      active = false;
    };
  }, [connection.id]);
  const saveOauth = async () => {
    const port = callbackPort.trim();
    const parsed = port === "" ? null : Number(port);
    if (
      parsed !== null &&
      (!/^\d+$/.test(port) ||
        !Number.isInteger(parsed) ||
        parsed < 1 ||
        parsed > 65535)
    ) {
      throw new Error("本地回调端口须为 1–65535 的整数，或留空让系统分配。");
    }
    const result = await rpc<{ definition: Definition }>("oauth.configure", {
      id: connection.id,
      settings: {
        clientId: clientId.trim() || null,
        clientSecret: clientSecret || null,
        scopes: scopes.trim() ? scopes.trim().split(/\s+/) : [],
        callbackPort: parsed,
      },
    });
    setClientSecret(result.definition.clientSecret || "");
    setOauthSaved(true);
  };
  const submit = async (operation: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setPending(true);
    setError("");
    try {
      await operation();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      working.current = false;
      setPending(false);
    }
  };
  const close = () => {
    if (!working.current) onClose();
  };
  return (
    <Modal
      title={`${connection.title} · 认证`}
      closeDisabled={pending}
      onClose={close}
    >
      <form
        className="modal-body"
        onSubmit={(event) => {
          event.preventDefault();
          if (token)
            void submit(async () => {
              await rpc("credentials.update", {
                id: connection.id,
                header: "Authorization",
                value: token,
              });
              await onDone();
            });
        }}
      >
        <p className="muted">
          认证保存在系统凭据库，使用这项共享连接的 Agent 会共用更新后的值。
        </p>
        {connection.endpoint.includes("docs.qq.com") && (
          <button
            className="button full"
            type="button"
            onClick={() =>
              void rpc("browser.open", {
                url: "https://docs.qq.com/open/auth/mcp.html",
              }).catch((error) => setError(error.message))
            }
          >
            打开腾讯文档授权页面
            <ArrowRight size={14} />
          </button>
        )}
        <label className="field">
          <span>Authorization 完整值</span>
          <input
            required
            type="password"
            autoComplete="off"
            value={token}
            disabled={pending}
            onChange={(event) => setToken(event.target.value)}
            placeholder="粘贴服务提供的令牌或完整 Bearer 值"
          />
        </label>
        <p className="field-help">
          按上游要求原样保存，更新后可检查连接并查看实际工具。
        </p>
        <details
          className="oauth-option"
          hidden={connection.transport === "http-api"}
        >
          <summary>服务使用 OAuth 浏览器授权</summary>
          <p className="muted">
            适用于提供标准 MCP OAuth
            元数据的服务；可使用动态注册或你自己的预注册应用。
          </p>
          <label className="field">
            <span>Client ID · 预注册应用</span>
            <input
              value={clientId}
              disabled={pending || !oauthLoaded}
              onChange={(event) => {
                setClientId(event.target.value);
                setOauthSaved(false);
              }}
              placeholder="支持动态注册时可留空"
              autoComplete="off"
            />
          </label>
          <label className="field">
            <span>客户端机密 · 按注册应用要求填写</span>
            <input
              type="password"
              value={clientSecret}
              disabled={pending || !oauthLoaded}
              onChange={(event) => {
                setClientSecret(event.target.value);
                setOauthSaved(false);
              }}
              autoComplete="off"
              placeholder="保存在系统凭据库；清空可删除已存值"
            />
          </label>
          <label className="field">
            <span>授权 scope · 用空格分隔</span>
            <input
              value={scopes}
              disabled={pending || !oauthLoaded}
              onChange={(event) => {
                setScopes(event.target.value);
                setOauthSaved(false);
              }}
              placeholder="留空使用服务建议的 scope"
            />
          </label>
          <label className="field">
            <span>本地回调端口 · 可选</span>
            <input
              inputMode="numeric"
              value={callbackPort}
              disabled={pending || !oauthLoaded}
              onChange={(event) => {
                setCallbackPort(event.target.value);
                setOauthSaved(false);
              }}
              placeholder="留空自动分配，路径为 /callback"
            />
          </label>
          <p className="field-help">
            •••••••• 表示保留已存机密。更换 OAuth
            应用或权限后需要重新授权；授权准备失败会保留原有认证。
          </p>
          <button
            className="button"
            type="button"
            disabled={pending || !oauthLoaded}
            onClick={() =>
              void submit(async () => {
                await saveOauth();
                await onDone();
              })
            }
          >
            保存 OAuth 设置
          </button>
          {oauthSaved && <p className="muted">OAuth 客户端设置已保存。</p>}
          <button
            className="button"
            type="button"
            disabled={pending || !oauthLoaded}
            onClick={() =>
              void submit(async () => {
                await saveOauth();
                const result = await rpc<{ url: string }>("oauth.start", {
                  id: connection.id,
                });
                await rpc("browser.open", { url: result.url });
                setOauth(true);
              })
            }
          >
            <KeyRound size={15} />
            在浏览器授权
          </button>
          {oauth && (
            <p className="muted">
              已打开浏览器，完成授权后返回并刷新账号状态。
            </p>
          )}
        </details>
        {error && (
          <div className="warning-banner" role="alert">
            {error}
          </div>
        )}
        <footer className="modal-footer">
          <button
            type="button"
            className="button"
            disabled={pending}
            onClick={close}
          >
            关闭
          </button>
          <button className="button primary" disabled={pending || !token}>
            {pending && <Loader2 className="spin" size={15} />}更新认证
          </button>
        </footer>
      </form>
    </Modal>
  );
}

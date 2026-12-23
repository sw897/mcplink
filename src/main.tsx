import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { getVersion, invoke, listen, open } from "./desktop";
import {
  ArrowLeftRight,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleHelp,
  Clock3,
  Download,
  FolderPlus,
  History,
  KeyRound,
  Link2,
  Loader2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings2,
  ShieldCheck,
  Wrench,
  Unplug,
  Users,
  X,
} from "lucide-react";
import {
  Agent,
  agents,
  Binding,
  Change,
  changeLabel,
  restoreLabel,
  Json,
  Connection,
  Operation,
  Snapshot,
  DesktopStatus,
  Tool,
  ToolInventory,
  Dialog,
  agentLabel,
  time,
  rpc,
} from "./contracts";
import { Status, ModalNotice, Modal } from "./Modal";
import { SourceDialog } from "./SourceDialog";
import { ConnectDialog, ChangeDiff } from "./ConnectDialog";
import { GatewayDialog } from "./GatewayDialog";
import { CliDialog } from "./CliDialog";
import { HttpProbeDialog } from "./HttpProbeDialog";
import { UpdateDialog } from "./UpdateDialog";
import { importInstructions } from "./ImportConfigCard";
import { Editor, CredentialDialog } from "./ConnectionEditor";
import {
  Diagnostics,
  GatewayStats,
  needsAttention,
  Overview,
  RoutePicker,
  routeLabel,
  ToolsPage,
} from "./Workspace";
import "./style.css";

const toolKey = (connection: Connection) =>
  JSON.stringify([connection.id, connection.revision, connection.checkedAt]);
function App() {
  const [appVersion, setAppVersion] = useState("");
  const [page, setPage] = useState<
    "services" | "gateways" | "accounts" | "agents" | "tools"
  >("services");
  const [data, setData] = useState<Snapshot>();
  const [desktop, setDesktop] = useState<DesktopStatus>();
  const [toolSource, setToolSource] = useState<Connection>();
  const openTools = (entry?: Connection) => {
    setToolSource(entry);
    setPage("tools");
  };
  const [activeAgent, setActiveAgent] = useState<Agent>("codex");
  const [agentOnlyConfigured, setAgentOnlyConfigured] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [compact, setCompact] = useState(
    () => localStorage.getItem("mcplink.serviceLayout") !== "cards",
  );
  const [selected, setSelected] = useState<string[]>([]);
  const [dialog, setDialog] = useState<Dialog>();
  const [checks, setChecks] = useState<
    Record<string, { at: number; result: string }[]>
  >({});
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [failure, setFailure] = useState("");
  const [olderHistory, setOlderHistory] = useState<Operation[]>([]);
  const [historyEnd, setHistoryEnd] = useState(false);

  const [refreshing, setRefreshing] = useState(false);
  const loadSequence = useRef(0);
  const [tools, setTools] = useState<Record<string, Tool[]>>({});

  const load = useCallback(async (retryAuth = false) => {
    const sequence = ++loadSequence.current;
    setRefreshing(true);
    try {
      const next = await rpc<Snapshot>("snapshot", {}, retryAuth);
      if (sequence !== loadSequence.current) return;
      if (
        !Array.isArray(next.agents) ||
        next.agents.length !== agents.length ||
        new Set(next.agents.map((client) => client.id)).size !==
          agents.length ||
        next.agents.some(
          (client) =>
            !agents.includes(client.id) ||
            client.supportsImport !==
              ["qwenwork", "doubaowork"].includes(client.id) ||
            (client.management === "manual"
              ? !client.supportsImport || !client.configurable
              : client.management !== "writable" ||
                client.configurable !== client.installed),
        )
      )
        throw new Error(
          "后台版本或支持名单与当前桌面不一致，请退出并重新启动 mcplink。",
        );
      setData(next);
      const validKeys = new Set(
        next.connections
          .filter(
            (c) =>
              c.active && (c.status === "ready" || c.transport === "http-api"),
          )
          .map(toolKey),
      );
      setTools((previous) =>
        Object.fromEntries(
          Object.entries(previous).filter(([key]) => validKeys.has(key)),
        ),
      );
      void invoke<DesktopStatus>("desktop_status")
        .then(setDesktop)
        .catch((error) => {
          setNotice({ text: String(error), error: true });
        });
      setDialog((previous) => {
        if (previous?.kind === "detail") {
          const connection = next.connections.find(
            (c) => c.id === previous.connection.id,
          );
          return connection ? { ...previous, connection } : undefined;
        }
        return previous?.kind === "addSource" &&
          !next.agents.some(
            (client) => client.id === previous.agent && client.configurable,
          )
          ? undefined
          : previous;
      });
      setSelected((previous) =>
        previous.filter((id) =>
          next.connections.some((connection) => connection.id === id),
        ),
      );
      setFailure("");
    } catch (error) {
      if (sequence !== loadSequence.current) return;
      setFailure(error instanceof Error ? error.message : "无法读取本机配置");
    } finally {
      if (sequence === loadSequence.current) setRefreshing(false);
    }
  }, []);
  useEffect(() => {
    void load();
    void getVersion()
      .then(setAppVersion)
      .catch(() => {});
  }, [load]);
  useEffect(() => {
    const subscriptions = [
      listen("gateway-changed", () => void load()),
      listen<DesktopStatus>("desktop-status-changed", (event) =>
        setDesktop(event.payload),
      ),
      listen<string>("desktop-error", (event) =>
        setNotice({ text: event.payload, error: true }),
      ),
    ];
    return () => {
      subscriptions.forEach(
        (subscription) => void subscription.then((unlisten) => unlisten()),
      );
    };
  }, [load]);
  useEffect(() => {
    const refresh = () => {
      void load();
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [load]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), 7000);
    return () => clearTimeout(timer);
  }, [notice]);

  const action = async <T,>(
    label: string,
    method: string,
    params: Json = {},
  ) => {
    setBusy(label);
    setNotice(undefined);
    try {
      const result = await rpc<T>(method, params);
      await load();
      return result;
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : "操作未完成",
        error: true,
      });
      return undefined;
    } finally {
      setBusy("");
    }
  };
  const connect = (
    connections: Connection[],
    targetAgent?: Agent,
    binding?: Binding,
  ) => {
    setDialog(
      connections.some((c) => c.detected)
        ? {
            kind: "adopt",
            intent: "connect",
            connections,
            targetAgent,
            binding,
          }
        : !binding && connections.every((c) => !c.members)
          ? { kind: "route", connections, targetAgent }
          : { kind: "connect", connections, targetAgent, binding },
    );
  };
  const probe = async (connection: Connection, afterSave = false) => {
    if (connection.detected) {
      setDialog({ kind: "adopt", intent: "probe", connections: [connection] });
      return;
    }
    const recheck =
      connection.active &&
      connection.authKind === "oauth" &&
      connection.status === "needs_auth" &&
      connection.revision !== undefined;
    const result = await action<ToolInventory>(
      recheck ? "重新核验授权" : "查看工具",
      recheck ? "connections.probe" : "connections.tools",
      {
        id: connection.id,
        ...(recheck ? { expectedRevision: connection.revision } : {}),
      },
    );
    const outcome = !result
      ? "未完成"
      : result.connection.lastError
        ? "存在异常"
        : result.verification?.upstream === "not_checked"
          ? "仅检查本地定义"
          : result.connection.status === "ready"
            ? `发现 ${result.tools?.length ?? 0} 个工具`
            : "未通过";
    setChecks((old) => ({
      ...old,
      [connection.id]: [
        { at: Date.now() / 1000, result: outcome },
        ...(old[connection.id] || []),
      ].slice(0, 8),
    }));
    if (result) {
      setTools((previous) => ({
        ...previous,
        [toolKey(result.connection)]: result.tools || [],
      }));
      setNotice({
        text:
          result.verification?.upstream === "not_checked"
            ? result.connection.lastError
              ? `本地工具定义有效；上次上游调用未通过：${result.connection.lastError}`
              : "本地工具定义有效，尚未核验上游访问；查看工具不会执行 HTTP API。"
            : result.verification?.upstream === "previous_call"
              ? "已读取本地工具定义；上游状态来自最近一次实际调用。"
              : result.connection.status === "ready"
                ? result.connection.lastError ||
                  `已连接，发现 ${result.tools.length} 个工具`
                : result.connection.lastError || "上游返回错误，请查看连接详情",
        error:
          result.verification?.upstream === "not_checked"
            ? !!result.connection.lastError
            : result.connection.status !== "ready" ||
              !!result.connection.lastError,
      });
      // Keep a dismissal or another dialog opened while the request was pending.
      setDialog((current) =>
        current === dialog ||
        (afterSave &&
          current?.kind === "detail" &&
          current.connection.id === connection.id)
          ? { kind: "detail", connection: result.connection }
          : current,
      );
    }
  };
  const visibleTools =
    dialog?.kind === "detail" && dialog.connection.active
      ? tools[toolKey(dialog.connection)]
      : undefined;
  const ownBindings = (connection: Connection) =>
    data?.bindings.filter(
      (binding) =>
        binding.connectionId === connection.id || binding.id === connection.id,
    ) || [];
  const viaGateways = (connection: Connection) =>
    data?.connections.filter((entry) =>
      entry.members?.some((member) => member.connectionId === connection.id),
    ) || [];
  const presentBindings = (connection: Connection) =>
    [
      ...ownBindings(connection),
      ...viaGateways(connection).flatMap(ownBindings),
    ].filter((binding) => !binding.missing);
  const bindingWarning = (connection: Connection) => {
    const warnings = [
      ...new Set(
        ownBindings(connection)
          .filter((binding) => binding.missing)
          .map(
            (binding) =>
              `${agentLabel(binding.agent)} · ${binding.unavailable ? "来源无法读取" : "配置缺失"}`,
          ),
      ),
    ].join("、");
    return warnings ? (
      <button
        className="text-button binding-warning"
        aria-label={`${connection.title}：${warnings}`}
        onClick={() => setDialog({ kind: "detail", connection })}
      >
        <CircleHelp size={14} />
        <span>{warnings}</span>
      </button>
    ) : null;
  };
  const list =
    data?.connections.filter((connection) => {
      const matches =
        `${connection.title} ${connection.name} ${connection.endpoint} ${connection.accountLabel}`
          .toLowerCase()
          .includes(query.toLowerCase());
      return (
        !connection.members &&
        matches &&
        (filter === "all" ||
          filter === connection.transport ||
          (filter === "attention" && needsAttention(connection)) ||
          (filter === "shared" &&
            presentBindings(connection).some(
              (binding) => binding.mode === "shared",
            )))
      );
    }) || [];
  const sourcesFor = (agent: Agent) =>
    data?.sources.filter((source) => source.agent === agent) || [];
  const localAgents = data?.agents || [];
  const isInstalled = (agent?: Agent) =>
    localAgents.some((client) => client.id === agent && client.installed);

  const currentAgent =
    localAgents.find((client) => client.id === activeAgent) || localAgents[0];
  const currentImportOnly =
    currentAgent?.supportsImport &&
    (currentAgent.management === "manual" || !currentAgent.installed);
  const currentSources = currentAgent ? sourcesFor(currentAgent.id) : [];
  const entries = data?.connections.filter((c) => c.members) || [];
  const services = data?.connections.filter((c) => !c.members) || [];
  const attachedEntries = entries.filter((c) =>
    ownBindings(c).some((b) => b.agent === currentAgent?.id && !b.missing),
  );
  const configuredServices = services.filter((c) =>
    presentBindings(c).some((b) => b.agent === currentAgent?.id),
  );
  const currentServices =
    agentOnlyConfigured && !currentImportOnly ? configuredServices : services;
  const chooseAgent = (agent: Agent) => {
    setActiveAgent(agent);
    setAgentOnlyConfigured(false);
  };

  const addSource = async (agent: Agent) => {
    if (agent !== "codex" && agent !== "hermes") {
      setDialog({ kind: "addSource", agent });
      return;
    }
    try {
      const path = await open({
        title: `选择 ${agentLabel(agent)} 配置`,
        multiple: false,
        filters: [
          {
            name: "配置文件",
            extensions: agent === "codex" ? ["toml"] : ["yaml", "yml"],
          },
        ],
      });
      if (typeof path === "string")
        await action("添加来源", "sources.add", { agent, path });
    } catch (error) {
      setNotice({ text: String(error), error: true });
    }
  };

  const bindingCell = (connection: Connection, agent: Agent) => {
    const client = data?.agents.find((client) => client.id === agent);
    if (
      client?.supportsImport &&
      (client.management === "manual" || !client.installed)
    )
      return (
        <button
          className="cell-add"
          aria-label={`生成 ${connection.title} 的 ${agentLabel(agent)} 配置`}
          onClick={() => void connect([connection], agent)}
        >
          <Plus size={13} />
          生成配置
        </button>
      );
    if (!isInstalled(agent)) return <span className="muted">未安装</span>;
    const direct = ownBindings(connection).filter(
      (binding) => binding.agent === agent,
    );
    const routes = viaGateways(connection).flatMap((entry) =>
      ownBindings(entry)
        .filter((binding) => binding.agent === agent && !binding.missing)
        .map((binding) => ({ entry, binding })),
    );
    const route = routes.find(({ binding }) => binding.enabled) ?? routes[0];
    const bindings = [...direct, ...routes.map((r) => r.binding)];
    if (!bindings.length) {
      const available = sourcesFor(agent);
      const missing = available.length === 0;
      const writable = available.some((source) => !source.readOnly);
      return (
        <button
          className="cell-add"
          disabled={!writable && !missing}
          onClick={() =>
            missing ? void addSource(agent) : void connect([connection], agent)
          }
        >
          <Plus size={13} />
          {missing ? "添加来源" : writable ? "接入" : "只读来源"}
        </button>
      );
    }
    const changed = bindings.some(
      (binding) => binding.changed || binding.needsUpdate,
    );
    const enabled = bindings.some((binding) => binding.enabled);
    return (
      <button
        className={`binding ${changed ? "changed" : ""} ${enabled ? "" : "disabled"}`}
        onClick={() =>
          setDialog({
            kind: "detail",
            connection: direct.length
              ? connection
              : (route?.entry ?? connection),
          })
        }
      >
        <span>
          {changed ? (
            <CircleHelp size={14} />
          ) : enabled ? (
            <Check size={14} />
          ) : (
            <Unplug size={14} />
          )}
          {changed
            ? bindings.some((b) => b.changed)
              ? "配置已变化"
              : "待同步"
            : enabled
              ? "已配置"
              : "已停用"}
        </span>
        <small>
          {bindings.some((b) => b.external) && connection.members
            ? "已识别 · 未关联"
            : route && !direct.length
              ? "经统一入口"
              : routeLabel(bindings, entries)}
          {direct.length > 1 ? ` · ${direct.length} 个位置` : ""}
        </small>
      </button>
    );
  };

  useEffect(() => {
    setNotice(undefined);
    window.scrollTo(0, 0);
  }, [page]);
  const toast = notice && (
    <div className={`toast ${notice.error ? "error" : ""}`} role="status">
      {notice.error ? <CircleHelp size={18} /> : <CheckCircle2 size={18} />}
      <span>{notice.text}</span>
      <button
        className="icon"
        onClick={() => setNotice(undefined)}
        aria-label="关闭提示"
      >
        <X size={14} />
      </button>
    </div>
  );
  const content = (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" onClick={() => setPage("services")}>
          <span className="brand-mark">
            <Link2 size={24} strokeWidth={2.3} />
          </span>
          <span>mcplink</span>
        </a>
        <nav>
          {(
            [
              { id: "services", label: "MCP 服务", icon: Server },
              { id: "agents", label: "AI 助手", icon: Users },
              { id: "gateways", label: "统一入口", icon: Link2 },
              { id: "tools", label: "工具中心", icon: Wrench },
              { id: "accounts", label: "账号与授权", icon: KeyRound },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              aria-label={item.label}
              className={page === item.id ? "active" : ""}
              onClick={() => {
                if (page === "tools") void load();
                setPage(item.id);
                setToolSource(undefined);
                setSelected([]);
              }}
            >
              <item.icon size={18} />
              {item.label}
              {item.id === "services" && data && (
                <span>{data.connections.filter((c) => !c.members).length}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <h2 className="settings-heading">设置与维护</h2>
          <button
            className="utility"
            onClick={() => setDialog({ kind: "updates" })}
          >
            <Download size={16} />
            软件更新
          </button>
          <button
            className="utility"
            onClick={() => setDialog({ kind: "background" })}
          >
            <Server size={16} />
            后台运行
          </button>
          <button
            className="utility"
            onClick={() => setDialog({ kind: "sources" })}
          >
            <Settings2 size={16} />
            配置来源
          </button>
          <button
            className="utility"
            onClick={async () => {
              setOlderHistory([]);
              setHistoryEnd(false);
              setDialog({ kind: "history" });
              if (data?.history.some((op) => !op.kind))
                await action("读取历史", "changes.history");
            }}
          >
            <History size={16} />
            变更与恢复
          </button>
          <div className="runtime">
            <i
              className={
                failure || !data || data.gateway.paused ? "paused" : ""
              }
            />
            <span>
              本机管理
              {failure
                ? "连接异常"
                : !data
                  ? "连接中"
                  : data.gateway.paused
                    ? " · 共享已暂停"
                    : "已连接"}
            </span>
            <small>
              {data?.version || appVersion
                ? `v${data?.version || appVersion}`
                : "读取版本中…"}
            </small>
          </div>
        </div>
      </aside>
      <main>
        <header className="page-header">
          <div>
            <h1>
              {
                {
                  services: "MCP 服务",
                  agents: "AI 助手",
                  gateways: "统一入口",
                  accounts: "账号与授权",
                  tools: "工具中心",
                }[page]
              }
            </h1>
            <p className="subtitle">
              {
                {
                  services: "检查服务连接，选择要使用这些服务的助手。",
                  agents: "按助手查看统一入口、服务和配置文件。",
                  gateways: "一次配置多个服务，按需加载工具。",
                  accounts: "登录或更新凭据，查看哪些助手共用授权。",
                  tools: "查找工具、查看参数、试用工具或生成终端命令。",
                }[page]
              }
            </p>
          </div>
          <div className="header-actions">
            <button
              className="button"
              disabled={!!busy || refreshing}
              aria-busy={refreshing}
              onClick={() => void load(true)}
              aria-label="刷新本机配置"
            >
              <RefreshCw size={15} className={refreshing ? "spin" : ""} />
              {refreshing ? "刷新中…" : "刷新"}
            </button>
            {["services", "gateways"].includes(page) && (
              <button
                className="button primary"
                onClick={() =>
                  setDialog({
                    kind: page === "gateways" ? "gateway" : "editor",
                  })
                }
              >
                <Plus size={16} />
                {page === "gateways" ? "创建统一入口" : "添加 MCP"}
              </button>
            )}
          </div>
        </header>
        {failure && (
          <div className="error-banner" role="alert">
            <CircleHelp size={18} />
            <div>
              <strong>本机数据暂时无法读取</strong>
              <p>{failure}</p>
            </div>
            <button className="text-button" onClick={() => void load()}>
              重试
            </button>
          </div>
        )}
        {!data && !failure && (
          <div className="empty loading">
            <Loader2 className="spin" size={25} />
            <p>正在读取本机配置…</p>
            <p className="muted">
              如有系统文件访问提示，请先处理；完成后可点击右上角“刷新”。
            </p>
          </div>
        )}
        {data && (
          <>
            {page === "tools" && (
              <ToolsPage
                initial={toolSource}
                connections={data.connections}
                onAdd={() => setDialog({ kind: "editor" })}
              />
            )}
            {data.sources.some((source) => source.error) && (
              <div className="warning-banner">
                部分配置读取失败，已显示其他可读取的服务。
                <button
                  className="text-button"
                  onClick={() => setDialog({ kind: "sources" })}
                >
                  查看来源
                </button>
              </div>
            )}
            {page === "services" && (
              <>
                <Overview
                  data={data}
                  onFilter={(value) => {
                    setFilter(value);
                    setQuery("");
                    setSelected([]);
                  }}
                  onAgents={() => setPage("agents")}
                  onGateways={() => setPage("gateways")}
                  onTools={openTools}
                />
                <div className="toolbar">
                  <div className="filters">
                    {[
                      ["all", "全部"],
                      ["stdio", "本地进程"],
                      ["http", "HTTP"],
                      ["http-api", "HTTP API"],
                      ["shared", "共享"],
                      ["attention", "需处理"],
                    ].map(([id, label]) => (
                      <button
                        key={id}
                        className={filter === id ? "active" : ""}
                        onClick={() => setFilter(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <button
                    className="button small density-toggle"
                    aria-pressed={compact}
                    onClick={() => {
                      localStorage.setItem(
                        "mcplink.serviceLayout",
                        compact ? "cards" : "compact",
                      );
                      setCompact(!compact);
                    }}
                  >
                    紧凑列表
                  </button>
                  <label className="search">
                    <Search size={16} />
                    <input
                      placeholder="搜索服务或账号"
                      aria-label="搜索服务或账号"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </label>
                </div>
                {selected.length > 0 && (
                  <div className="selection-bar">
                    <span>已选 {selected.length} 项</span>
                    <button
                      className="button small"
                      disabled={!!busy}
                      onClick={() =>
                        void connect(
                          data.connections.filter((connection) =>
                            selected.includes(connection.id),
                          ),
                        )
                      }
                    >
                      <ArrowLeftRight size={14} />
                      批量接入
                    </button>
                    <button
                      className="text-button"
                      onClick={() => setSelected([])}
                    >
                      取消选择
                    </button>
                  </div>
                )}
                <section
                  className={compact ? "service-list compact" : "service-list"}
                  aria-label="MCP 服务列表"
                >
                  {list.length > 0 && (
                    <label className="service-list-heading">
                      <input
                        type="checkbox"
                        aria-label="选择全部服务"
                        checked={list.every((connection) =>
                          selected.includes(connection.id),
                        )}
                        onChange={(event) =>
                          setSelected(
                            event.target.checked
                              ? list.map((connection) => connection.id)
                              : [],
                          )
                        }
                      />
                      <span>服务连接</span>
                      <small>{list.length} 项</small>
                    </label>
                  )}
                  {list.map((connection) => {
                    const linkedAgents = localAgents.filter((client) =>
                      presentBindings(connection).some(
                        (binding) => binding.agent === client.id,
                      ),
                    );
                    return (
                      <article className="service-card" key={connection.id}>
                        <div className="service-card-heading">
                          <input
                            type="checkbox"
                            aria-label={`选择 ${connection.title}`}
                            checked={selected.includes(connection.id)}
                            onChange={(event) =>
                              setSelected((previous) =>
                                event.target.checked
                                  ? [...previous, connection.id]
                                  : previous.filter(
                                      (id) => id !== connection.id,
                                    ),
                              )
                            }
                          />
                          <button
                            className="service-name"
                            onClick={() =>
                              setDialog({ kind: "detail", connection })
                            }
                          >
                            <span
                              className={`service-icon ${connection.transport}`}
                            >
                              <Server size={18} />
                            </span>
                            <span>
                              <strong>{connection.title}</strong>
                              <small title={connection.endpoint}>
                                {connection.endpoint}
                              </small>
                              {connection.authKind !== "none" && (
                                <em>{connection.accountLabel}</em>
                              )}
                            </span>
                          </button>
                          <div className="service-health">
                            <Status value={connection.status} />
                            {connection.checkedAt && (
                              <small className="checked-at">
                                {time(connection.checkedAt)}
                              </small>
                            )}
                          </div>
                          <button
                            className="icon"
                            aria-label={`${connection.title} 详情`}
                            onClick={() =>
                              setDialog({ kind: "detail", connection })
                            }
                          >
                            <MoreHorizontal size={19} />
                          </button>
                        </div>
                        <div className="service-card-footer">
                          <div
                            className="linked-agents"
                            role="group"
                            aria-label="助手接入状态"
                          >
                            {linkedAgents.length ? (
                              linkedAgents.map((client) => (
                                <button
                                  className="agent-tag"
                                  key={client.id}
                                  onClick={() => {
                                    chooseAgent(client.id);
                                    setPage("agents");
                                  }}
                                >
                                  <span className={`agent-avatar ${client.id}`}>
                                    {client.label[0]}
                                  </span>
                                  {client.label}
                                  <small>
                                    {!client.installed
                                      ? "未安装"
                                      : routeLabel(
                                          presentBindings(connection).filter(
                                            (b) => b.agent === client.id,
                                          ),
                                          entries,
                                        )}
                                  </small>
                                </button>
                              ))
                            ) : (
                              <span className="muted">尚未配置助手</span>
                            )}
                            {bindingWarning(connection)}
                          </div>
                          <button
                            className="button small"
                            disabled={
                              !!busy ||
                              !localAgents.some((client) => client.configurable)
                            }
                            onClick={() => {
                              if (
                                connection.detected ||
                                !connection.active ||
                                (connection.status !== "needs_auth" &&
                                  (connection.lastError ||
                                    connection.status === "error" ||
                                    linkedAgents.length))
                              ) {
                                setDialog({ kind: "detail", connection });
                              } else if (connection.status === "needs_auth") {
                                setDialog({ kind: "credential", connection });
                              } else if (
                                connection.status === "configured" &&
                                connection.transport !== "http-api"
                              ) {
                                void probe(connection);
                              } else connect([connection]);
                            }}
                          >
                            {connection.detected
                              ? "查看配置"
                              : !connection.active
                                ? "重新连接"
                                : connection.status === "needs_auth"
                                  ? "处理授权"
                                  : needsAttention(connection)
                                    ? "诊断连接"
                                    : linkedAgents.length
                                      ? "管理"
                                      : connection.status === "configured" &&
                                          connection.transport !== "http-api"
                                        ? "检查连接"
                                        : "添加到助手"}
                          </button>
                        </div>
                      </article>
                    );
                  })}
                  {!list.length && (
                    <div className="empty">
                      <Server size={30} />
                      <h3>
                        {query || filter !== "all"
                          ? "没有匹配的服务"
                          : "添加第一个 MCP 服务"}
                      </h3>
                      <p>
                        {query || filter !== "all"
                          ? "尝试其他名称或筛选条件。"
                          : "粘贴服务地址或配置，检查连接，再选择要使用它的助手。"}
                      </p>
                      {!query && filter === "all" && (
                        <div className="empty-actions">
                          <button
                            className="button primary"
                            onClick={() => setDialog({ kind: "editor" })}
                          >
                            添加第一个服务
                          </button>
                          <button
                            className="button"
                            onClick={() => setDialog({ kind: "sources" })}
                          >
                            <FolderPlus size={16} />
                            从配置文件查找
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </section>
                <footer className="table-footer">
                  <span>{list.length} 项服务连接</span>
                  <span>
                    <ShieldCheck size={13} />
                    托管认证保存在系统凭据库
                  </span>
                </footer>
              </>
            )}
            {page === "gateways" && (
              <div className="account-list">
                {data.connections
                  .filter((c) => c.members)
                  .map((entry) => (
                    <article className="account-card" key={entry.id}>
                      <div className="account-heading">
                        <span className="service-icon http">
                          <Link2 size={21} />
                        </span>
                        <div>
                          <h2>{entry.title}</h2>
                          <p>
                            {entry.members!.length} 项托管服务 · 配置名称
                            mcplink
                          </p>
                        </div>
                      </div>
                      <GatewayStats entry={entry} />
                      <p>
                        {entry
                          .members!.map(
                            (m) =>
                              data.connections.find(
                                (c) => c.id === m.connectionId,
                              )?.title || "服务已移除",
                          )
                          .join("、") || "尚未选择服务"}
                      </p>
                      <p className="muted">
                        {[
                          ...new Set(
                            presentBindings(entry).map((b) =>
                              agentLabel(b.agent),
                            ),
                          ),
                        ].join("、") || "尚未配置助手"}{" "}
                        · 使用上游托管认证
                      </p>
                      {entry.lastError && (
                        <p className="inline-error">{entry.lastError}</p>
                      )}
                      <div className="card-actions">
                        <button
                          className="button small primary"
                          onClick={() => connect([entry])}
                        >
                          添加到助手
                        </button>
                        <button
                          className="button small"
                          onClick={() =>
                            setDialog({ kind: "gateway", connection: entry })
                          }
                        >
                          服务与工具范围
                        </button>
                        <button
                          className="button small"
                          onClick={() =>
                            setDialog({ kind: "cli", connection: entry })
                          }
                        >
                          工具 CLI
                        </button>
                        <button
                          className="button small"
                          disabled={!!busy}
                          onClick={() =>
                            void action("通知刷新工具", "gateway.refresh", {
                              id: entry.id,
                            })
                          }
                        >
                          通知助手刷新
                        </button>
                        <button
                          className="button small"
                          onClick={() =>
                            setDialog({ kind: "detail", connection: entry })
                          }
                        >
                          详情与绑定
                        </button>
                      </div>
                    </article>
                  ))}
                {!data.connections.some((c) => c.members) && (
                  <div className="empty">
                    <Link2 size={30} />
                    <h2>用一个入口接入多个服务</h2>
                    <p>
                      选择要共享的服务，再选择助手。已有的登录授权可以继续使用。
                    </p>
                    <button
                      className="button primary"
                      onClick={() => setDialog({ kind: "gateway" })}
                    >
                      创建统一入口
                    </button>
                  </div>
                )}
              </div>
            )}
            {page === "accounts" && (
              <div className="account-list">
                {data.connections
                  .filter(
                    (connection) =>
                      !connection.members &&
                      (connection.authKind !== "none" ||
                        connection.transport.startsWith("http")),
                  )
                  .map((connection) => (
                    <article className="account-card" key={connection.id}>
                      <div className="account-heading">
                        <span className="service-icon http">
                          <KeyRound size={21} />
                        </span>
                        <div>
                          <h2>{connection.title}</h2>
                          <p>{connection.accountLabel || "账号信息待确认"}</p>
                        </div>
                        <Status value={connection.status} />
                      </div>
                      <dl>
                        <div>
                          <dt>认证维护</dt>
                          <dd>
                            {connection.authKind === "none"
                              ? "本机未配置独立凭据"
                              : connection.detected
                                ? "原客户端 / 服务"
                                : connection.authKind === "oauth"
                                  ? "mcplink · OAuth"
                                  : "mcplink · 令牌"}
                          </dd>
                        </div>
                        <div>
                          <dt>关联助手</dt>
                          <dd>
                            {[
                              ...new Set(
                                presentBindings(connection).map((binding) =>
                                  agentLabel(binding.agent),
                                ),
                              ),
                            ].join("、") || "尚未接入"}
                          </dd>
                        </div>
                        {ownBindings(connection).some(
                          (binding) => binding.missing,
                        ) && (
                          <div>
                            <dt>待修复接入</dt>
                            <dd>{bindingWarning(connection)}</dd>
                          </div>
                        )}
                        <div>
                          <dt>最近核验</dt>
                          <dd>{time(connection.checkedAt)}</dd>
                        </div>
                      </dl>
                      {connection.lastError && (
                        <p className="inline-error">{connection.lastError}</p>
                      )}
                      <div className="card-actions">
                        <button
                          className="button small"
                          disabled={!!busy}
                          onClick={() => void probe(connection)}
                        >
                          {connection.transport === "http-api"
                            ? "查看工具"
                            : "检查连接"}
                        </button>
                        <button
                          className="button small"
                          onClick={() =>
                            setDialog(
                              connection.detected &&
                                connection.transport.startsWith("http")
                                ? {
                                    kind: "adopt",
                                    intent: "credential",
                                    connections: [connection],
                                  }
                                : {
                                    kind: connection.transport.startsWith(
                                      "http",
                                    )
                                      ? "credential"
                                      : "editor",
                                    connection,
                                  },
                            )
                          }
                        >
                          {connection.transport === "stdio"
                            ? "编辑启动配置"
                            : connection.authKind === "none"
                              ? "设置认证"
                              : "更新认证"}
                        </button>
                        {!connection.active && !connection.detected && (
                          <button
                            className="button small"
                            onClick={() =>
                              setDialog({
                                kind: "confirm",
                                title: "重新连接",
                                message: `重新启用 ${connection.title}（${connection.endpoint}）后，已接入的助手可再次请求该服务。`,
                                method: "connections.reconnect",
                                params: { id: connection.id },
                              })
                            }
                          >
                            重新连接
                          </button>
                        )}
                        {!connection.detected &&
                          connection.active &&
                          connection.authKind !== "none" && (
                            <button
                              className="text-button danger"
                              onClick={() =>
                                setDialog({
                                  kind: "confirm",
                                  title: "断开托管认证",
                                  message: `断开 ${connection.title} 的认证？共享此账号的助手将需要重新认证。原生直连凭据需在相应客户端处理。`,
                                  method: "credentials.disconnect",
                                  params: { id: connection.id },
                                })
                              }
                            >
                              断开
                            </button>
                          )}
                      </div>
                    </article>
                  ))}
                {!data.connections.some(
                  (connection) =>
                    !connection.members &&
                    (connection.authKind !== "none" ||
                      connection.transport.startsWith("http")),
                ) && (
                  <div className="empty">
                    <KeyRound size={30} />
                    <h2>账号会随服务一起出现</h2>
                    <p>添加需要认证的 HTTP MCP，或从已有配置纳入管理。</p>
                  </div>
                )}
              </div>
            )}
            {page === "agents" && currentAgent && (
              <div className="agent-workspace">
                <aside className="agent-directory" aria-label="选择 Agent">
                  {[true, false].map((installed) => (
                    <div
                      className="agent-directory-group"
                      key={String(installed)}
                    >
                      <h2>
                        {installed ? "已安装" : "未安装"}
                        <span>
                          {
                            localAgents.filter(
                              (client) => client.installed === installed,
                            ).length
                          }
                        </span>
                      </h2>
                      {localAgents
                        .filter((client) => client.installed === installed)
                        .map((client) => (
                          <button
                            className={`agent-choice ${currentAgent.id === client.id ? "active" : ""}`}
                            key={client.id}
                            aria-pressed={currentAgent.id === client.id}
                            aria-label={`查看 ${client.label}${client.installed ? "" : "（未安装）"}`}
                            onClick={() => chooseAgent(client.id)}
                          >
                            <span className={`agent-avatar ${client.id}`}>
                              {client.label[0]}
                            </span>
                            <span className="agent-choice-name">
                              {client.label}
                            </span>
                            {client.installed && (
                              <span
                                className="installed-dot"
                                aria-label="已安装"
                              />
                            )}
                          </button>
                        ))}
                    </div>
                  ))}
                </aside>
                <section
                  className="agent-panel"
                  aria-label={`${currentAgent.label} MCP 接入`}
                >
                  <header className="agent-panel-heading">
                    <div className="agent-panel-title">
                      <span className={`agent-avatar large ${currentAgent.id}`}>
                        {currentAgent.label[0]}
                      </span>
                      <div>
                        <h2>{currentAgent.label}</h2>
                        <span
                          className={`presence-badge ${currentAgent.installed ? "installed" : ""}`}
                        >
                          {currentAgent.installed ? "已安装" : "未安装"}
                        </span>
                      </div>
                    </div>
                    <div className="agent-panel-actions">
                      {currentImportOnly ? (
                        <span className="pill">客户端导入</span>
                      ) : (
                        <button
                          className="button small"
                          disabled={!currentAgent.configurable}
                          onClick={() => void addSource(currentAgent.id)}
                        >
                          <FolderPlus size={14} />
                          添加来源
                        </button>
                      )}
                    </div>
                  </header>
                  {currentImportOnly ? (
                    <div className="agent-unavailable">
                      <ArrowRight size={19} />
                      <div>
                        <strong>选择服务，生成导入配置</strong>
                        {currentAgent.managementReason && (
                          <p>{currentAgent.managementReason}</p>
                        )}
                        <p>{importInstructions(currentAgent.id)}</p>
                        <p>
                          可在安装客户端前准备配置。导入结果需在客户端确认，此处不显示已接入状态。
                        </p>
                      </div>
                    </div>
                  ) : !currentAgent.installed ? (
                    <div className="agent-unavailable">
                      <Unplug size={19} />
                      <div>
                        <strong>未安装，暂不可配置</strong>
                        <p>
                          安装 {currentAgent.label} 后点击刷新，即可接入 MCP
                          服务。
                          {currentAgent.detected ? "已找到配置文件。" : ""}
                        </p>
                        <button
                          className="button small"
                          disabled={!!busy}
                          onClick={async () => {
                            try {
                              const path = await open({
                                multiple: false,
                                title: `选择 ${currentAgent.label} 的${["workbuddy", "qwenwork"].includes(currentAgent.id) ? "应用程序" : " CLI 可执行文件"}`,
                              });
                              if (typeof path === "string")
                                await action(
                                  "核验客户端程序",
                                  "agents.launcher",
                                  { agent: currentAgent.id, path },
                                );
                            } catch (e) {
                              setNotice({ text: String(e), error: true });
                            }
                          }}
                        >
                          {["workbuddy", "qwenwork"].includes(currentAgent.id)
                            ? "选择已安装的程序"
                            : "选择已安装的 CLI"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="agent-metrics">
                      <span>
                        <strong>
                          {
                            currentSources.filter((source) => source.exists)
                              .length
                          }
                        </strong>
                        处配置
                      </span>
                      <span>
                        <strong>{configuredServices.length}</strong>项已配置服务
                      </span>
                      <span>
                        <strong>{attachedEntries.length}</strong>个统一入口
                      </span>
                    </div>
                  )}
                  {attachedEntries.map((entry) => {
                    const external = ownBindings(entry).some(
                      (b) => b.agent === currentAgent.id && b.external,
                    );
                    return (
                      <div className="agent-entry" key={entry.id}>
                        <div>
                          <strong>{entry.title}</strong>
                          <small>
                            统一入口 · 动态工具发现
                            {entry.dynamicTools ? "已开启" : "已关闭"}
                          </small>
                          {external && (
                            <small>
                              已有配置可保留。关联后才能在这里管理。
                            </small>
                          )}
                        </div>
                        {bindingCell(entry, currentAgent.id)}
                      </div>
                    );
                  })}
                  <div className="agent-service-heading">
                    <h3>MCP 服务</h3>
                    {!currentImportOnly && (
                      <div
                        className="agent-service-filters"
                        aria-label="按接入状态筛选"
                      >
                        <button
                          className={!agentOnlyConfigured ? "active" : ""}
                          onClick={() => setAgentOnlyConfigured(false)}
                        >
                          全部 {services.length}
                        </button>
                        <button
                          className={agentOnlyConfigured ? "active" : ""}
                          onClick={() => setAgentOnlyConfigured(true)}
                        >
                          已接入 {configuredServices.length}
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="agent-services">
                    {currentServices.map((connection) => (
                      <div className="agent-service-row" key={connection.id}>
                        <button
                          className="service-name"
                          onClick={() =>
                            setDialog({ kind: "detail", connection })
                          }
                        >
                          <span
                            className={`service-icon ${connection.transport}`}
                          >
                            <Server size={17} />
                          </span>
                          <span>
                            <strong>{connection.title}</strong>
                            <small title={connection.endpoint}>
                              {connection.accountLabel || connection.endpoint}
                            </small>
                          </span>
                        </button>
                        {bindingCell(connection, currentAgent.id)}
                      </div>
                    ))}
                    {!currentServices.length && (
                      <div className="agent-empty">
                        <Server size={22} />
                        <p>
                          {agentOnlyConfigured
                            ? "该客户端尚未接入 MCP 服务"
                            : "暂无 MCP 服务，可先在 MCP 服务页添加"}
                        </p>
                      </div>
                    )}
                  </div>
                  {!currentImportOnly && (
                    <details className="agent-source-details">
                      <summary>
                        配置位置<span>{currentSources.length}</span>
                        <ChevronDown size={14} />
                      </summary>
                      <div>
                        {currentSources.map((source) => (
                          <div className="agent-source-item" key={source.id}>
                            <strong>
                              {source.label}
                              <small>
                                {source.readOnly
                                  ? "只读"
                                  : !currentAgent.installed
                                    ? "不可配置"
                                    : source.exists
                                      ? "已找到"
                                      : "尚未创建"}
                              </small>
                            </strong>
                            <code>{source.path}</code>
                            {source.error && (
                              <p className="inline-error">{source.error}</p>
                            )}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </section>
              </div>
            )}
          </>
        )}
      </main>
      {!dialog && toast}
      {busy && (
        <div className="busy-indicator">
          <Loader2 className="spin" size={15} />
          {busy}
        </div>
      )}
      {dialog?.kind === "sources" && (
        <Modal title="配置来源" wide onClose={() => setDialog(undefined)}>
          <div className="modal-body">
            <p className="muted">
              支持 {localAgents.length} 类助手，已安装{" "}
              {localAgents.filter((a) => a.installed).length}{" "}
              类。写入前会预览变更。只读配置、插件和客户端原有授权保持原样。
            </p>
            {data?.sources.map((source) => (
              <div className="source-row" key={source.id}>
                <span className={`agent-avatar ${source.agent}`}>
                  {agentLabel(source.agent)[0]}
                </span>
                <div>
                  <strong>
                    {agentLabel(source.agent)} · {source.label}
                  </strong>
                  <code>{source.path}</code>
                  {source.project && <code>项目：{source.project}</code>}
                  <small className={source.error ? "inline-error" : "muted"}>
                    {(!isInstalled(source.agent)
                      ? "未安装 · 不可配置"
                      : source.error) ||
                      (source.exists ? "已找到配置" : "尚未创建配置文件") +
                        (source.readOnly ? " · 只读来源" : "")}
                  </small>
                </div>
              </div>
            ))}
            <div className="split-buttons">
              {data?.agents
                .filter((client) => client.management === "writable")
                .map(({ id: agent }) => (
                  <button
                    className="button"
                    key={agent}
                    disabled={!isInstalled(agent)}
                    onClick={() => void addSource(agent)}
                  >
                    <FolderPlus size={15} />
                    {isInstalled(agent)
                      ? `添加 ${agentLabel(agent)} 配置`
                      : `${agentLabel(agent)} · 未安装`}
                  </button>
                ))}
            </div>
          </div>
        </Modal>
      )}
      {dialog?.kind === "addSource" && (
        <SourceDialog
          agent={dialog.agent}
          onClose={() => setDialog({ kind: "sources" })}
          onSaved={async () => {
            await load();
            setDialog({ kind: "sources" });
          }}
        />
      )}
      {dialog?.kind === "history" && (
        <Modal title="变更与恢复" wide onClose={() => setDialog(undefined)}>
          <div className="modal-body">
            <p className="muted">
              恢复仅处理该次操作涉及的条目，后续改动会先核对。
            </p>
            {data?.history.length ? (
              [
                ...data.history,
                ...olderHistory.filter(
                  (op) => !data.history.some((recent) => recent.id === op.id),
                ),
              ].map((operation) => (
                <div className="history-row" key={operation.id}>
                  <Clock3 size={17} />
                  <div>
                    <strong>
                      {changeLabel(operation.kind)} · {operation.name}
                    </strong>
                    {data.sources
                      .filter((s) => s.id === operation.sourceId)
                      .map((s) => (
                        <p key={s.id}>
                          {agentLabel(s.agent)} · {s.label} ·{" "}
                          {time(operation.createdAt)}
                          <br />
                          <code className="source-path">{s.path}</code>
                        </p>
                      ))}
                    {operation.status === "applied" && (
                      <small>{restoreLabel(operation.restoreEffect)}</small>
                    )}
                    {operation.error && (
                      <small className="inline-error">{operation.error}</small>
                    )}
                  </div>
                  <Status
                    value={operation.status}
                    label={
                      operation.status === "applied" &&
                      operation.kind === "cleanup"
                        ? "已清理"
                        : undefined
                    }
                  />
                  {operation.status === "pending" && (
                    <button
                      className="button small"
                      disabled={!!busy}
                      onClick={async () => {
                        const result = await action<{ remaining: number }>(
                          "核对写入",
                          "changes.reconcile",
                        );
                        if (result)
                          setNotice({
                            text: result.remaining
                              ? "仍有待核对的写入，请查看记录中的原因"
                              : "已核对写入记录",
                            error: result.remaining > 0,
                          });
                      }}
                    >
                      重新核对
                    </button>
                  )}
                  {["applied", "failed"].includes(operation.status) &&
                    operation.restoreEffect !== "none" && (
                      <button
                        className="button small"
                        disabled={
                          !!busy ||
                          !isInstalled(
                            data.sources.find(
                              (source) => source.id === operation.sourceId,
                            )?.agent,
                          )
                        }
                        onClick={async () => {
                          const result = await action<{
                            change?: Change;
                            effect: string;
                          }>("预览恢复", "changes.preview_restore", {
                            operationId: operation.id,
                          });
                          if (result?.change)
                            setDialog({
                              kind: "restore",
                              operation,
                              change: result.change,
                              effect: result.effect,
                            });
                        }}
                      >
                        预览恢复
                      </button>
                    )}
                </div>
              ))
            ) : (
              <div className="empty">
                <History size={27} />
                <p>配置变更后，恢复记录会显示在这里。</p>
              </div>
            )}
            {data?.history.length === 25 && !historyEnd && (
              <button
                className="button"
                disabled={!!busy}
                onClick={async () => {
                  setBusy("读取历史");
                  try {
                    const before = (olderHistory.at(-1) || data.history.at(-1))!
                      .cursor;
                    const next = await rpc<Operation[]>("changes.history", {
                      before,
                    });
                    setOlderHistory([...olderHistory, ...next]);
                    setHistoryEnd(next.length < 25);
                  } catch (e) {
                    setNotice({ text: String(e), error: true });
                  } finally {
                    setBusy("");
                  }
                }}
              >
                查看更早的记录
              </button>
            )}
          </div>
        </Modal>
      )}
      {dialog?.kind === "updates" && (
        <UpdateDialog onClose={() => setDialog(undefined)} />
      )}
      {dialog?.kind === "background" && (
        <Modal title="后台运行" onClose={() => setDialog(undefined)}>
          <div className="modal-body background-settings">
            <div className="gateway-control">
              <div>
                <strong>
                  {data?.gateway.paused ? "MCP 共享已暂停" : "MCP 共享运行中"}
                </strong>
                <p className="muted">
                  暂停后停止共享调用，后台重启后仍保持暂停。
                </p>
              </div>
              <button
                className="button"
                disabled={!!busy || !data}
                onClick={() =>
                  void action(
                    "调整共享后台",
                    data?.gateway.paused ? "gateway.resume" : "gateway.pause",
                  )
                }
              >
                {data?.gateway.paused ? "恢复共享" : "暂停共享"}
              </button>
            </div>
            {desktop?.supported && (
              <>
                <div className="gateway-control">
                  <div>
                    <strong>
                      {desktop.platform === "macos" ? "登录时启动" : "开机启动"}
                    </strong>
                    <p className="muted">
                      登录 {desktop.platform === "macos" ? "macOS" : "Windows"}{" "}
                      后启动{desktop.platform === "macos" ? "菜单栏" : "托盘"}
                      和后台，主窗口保持隐藏。
                    </p>
                  </div>
                  <button
                    className="button"
                    disabled={!!busy}
                    aria-pressed={desktop.autostartEnabled}
                    onClick={async () => {
                      setBusy("设置开机启动");
                      try {
                        const next = await invoke<DesktopStatus>(
                          "desktop_autostart",
                          { enabled: !desktop.autostartEnabled },
                        );
                        setDesktop(next);
                        setNotice({
                          text: next.autostartEnabled
                            ? "已开启开机启动"
                            : "已关闭开机启动",
                        });
                      } catch (error) {
                        setNotice({ text: String(error), error: true });
                      } finally {
                        setBusy("");
                      }
                    }}
                  >
                    {desktop.autostartEnabled
                      ? "已开启 · 关闭"
                      : "已关闭 · 开启"}
                  </button>
                </div>
                <div className="background-note">
                  <strong>关闭窗口后继续运行</strong>
                  <p>
                    {desktop.platform === "macos"
                      ? "关闭窗口后仅保留菜单栏图标，Dock 不再显示运行状态。通过菜单栏的“显示主窗口”或再次启动应用可重新打开窗口。"
                      : "点击关闭会收起到系统托盘。左键点击图标可打开窗口，右键可暂停共享或调整开机启动。"}
                  </p>
                  <p>
                    “退出
                    mcplink”会停止后台并清理共享服务；“只退出界面”保留代理运行。后续
                    助手请求仍可按需启动后台。
                  </p>
                  <button
                    className="button small"
                    disabled={!!busy}
                    onClick={async () => {
                      try {
                        await invoke("desktop_menu");
                      } catch (error) {
                        setNotice({ text: String(error), error: true });
                      }
                    }}
                  >
                    {desktop.platform === "macos"
                      ? "打开菜单栏菜单"
                      : "打开托盘菜单"}
                  </button>
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
      {dialog?.kind === "detail" && (
        <Modal
          title={dialog.connection.title}
          wide
          onClose={() => {
            setNotice(undefined);
            setDialog(undefined);
          }}
        >
          <div className="modal-body">
            <div className="detail-status">
              <Status
                value={dialog.connection.status}
                label={
                  dialog.connection.members &&
                  dialog.connection.status === "ready"
                    ? !dialog.connection.checkedAt
                      ? "入口已保存"
                      : dialog.connection.lastError
                        ? "部分可用"
                        : undefined
                    : undefined
                }
              />
              <span className="muted">{time(dialog.connection.checkedAt)}</span>
            </div>
            <dl className="details">
              <div>
                <dt>接入名称</dt>
                <dd>
                  <code>{dialog.connection.name}</code>
                </dd>
              </div>
              <div>
                <dt>类型</dt>
                <dd>
                  {dialog.connection.members
                    ? "多服务聚合入口"
                    : dialog.connection.transport === "http-api"
                      ? "HTTP API → MCP"
                      : dialog.connection.transport === "http"
                        ? "HTTP MCP"
                        : "本地进程 · STDIO"}
                </dd>
              </div>
              <div>
                <dt>服务</dt>
                <dd>{dialog.connection.endpoint}</dd>
              </div>
              <div>
                <dt>账号</dt>
                <dd>{dialog.connection.accountLabel || "原生服务维护"}</dd>
              </div>
            </dl>
            {!!checks[dialog.connection.id]?.length && (
              <details className="check-history">
                <summary>
                  本次使用期间的检查记录（{checks[dialog.connection.id].length}
                  ）
                </summary>
                {checks[dialog.connection.id].map((check, i) => (
                  <p key={i}>
                    {time(check.at)} · {check.result}
                  </p>
                ))}
              </details>
            )}
            {needsAttention(dialog.connection) && (
              <Diagnostics
                key={dialog.connection.id}
                connection={dialog.connection}
              />
            )}
            {dialog.connection.members && (
              <GatewayStats entry={dialog.connection} />
            )}
            {dialog.connection.members && (
              <p className="field-help">
                检查工具会读取业务清单，不会执行工具，也不能确认助手已加载配置。
              </p>
            )}
            {dialog.connection.status === "needs_auth" &&
              !dialog.connection.detected &&
              !dialog.connection.members && (
                <button
                  className="button"
                  onClick={() =>
                    setDialog({
                      kind: "credential",
                      connection: dialog.connection,
                    })
                  }
                >
                  设置认证
                </button>
              )}
            <div className="split-buttons">
              <button
                className="button primary"
                disabled={!!busy}
                onClick={() => void connect([dialog.connection])}
              >
                <ArrowLeftRight size={15} />
                添加到助手
              </button>
              <button
                className="button"
                disabled={!!busy}
                onClick={() => void probe(dialog.connection)}
              >
                <RefreshCw size={15} />
                {dialog.connection.transport === "http-api"
                  ? "查看工具"
                  : "检查工具"}
              </button>
              {dialog.connection.transport === "http-api" &&
                !dialog.connection.detected && (
                  <button
                    className="button"
                    disabled={!!busy || !dialog.connection.active}
                    onClick={() =>
                      setDialog({
                        kind: "httpProbe",
                        connection: dialog.connection,
                      })
                    }
                  >
                    运行探测
                  </button>
                )}
              {!dialog.connection.detected && (
                <button
                  className="button"
                  disabled={!!busy}
                  onClick={() =>
                    setDialog({ kind: "cli", connection: dialog.connection })
                  }
                >
                  工具 CLI
                </button>
              )}
              <button
                className="button"
                disabled={!!busy}
                onClick={() =>
                  setDialog({
                    kind: dialog.connection.members ? "gateway" : "editor",
                    connection: dialog.connection,
                  })
                }
              >
                {dialog.connection.members
                  ? "服务选择"
                  : dialog.connection.detected
                    ? "编辑并纳入托管"
                    : "编辑"}
              </button>
              {dialog.connection.detected && (
                <button
                  className="button"
                  disabled={!!busy}
                  onClick={() =>
                    setDialog({
                      kind: "adopt",
                      intent: "detail",
                      connections: [dialog.connection],
                    })
                  }
                >
                  纳入托管
                </button>
              )}
              {!dialog.connection.active && (
                <button
                  className="button"
                  onClick={() =>
                    setDialog({
                      kind: "confirm",
                      title: "重新连接",
                      message: `重新启用 ${dialog.connection.title}（${dialog.connection.endpoint}）后，已接入的助手可再次请求该服务。`,
                      method: "connections.reconnect",
                      params: { id: dialog.connection.id },
                    })
                  }
                >
                  重新连接
                </button>
              )}
            </div>
            {!!dialog.connection.members?.length && (
              <>
                <h3 className="section-label">入口中的服务</h3>
                {dialog.connection.members.map((member) => (
                  <div className="binding-detail" key={member.connectionId}>
                    <div>
                      <strong>
                        {data?.connections.find(
                          (c) => c.id === member.connectionId,
                        )?.title || "服务已移除"}
                      </strong>
                      <small>
                        {member.includeTools
                          ? `仅开放 ${member.includeTools.length} 个工具`
                          : "沿用服务的工具范围"}
                      </small>
                    </div>
                  </div>
                ))}
              </>
            )}
            <h3 className="section-label">助手接入</h3>
            {viaGateways(dialog.connection).map((entry) => (
              <button
                key={entry.id}
                className="gateway-route"
                onClick={() => setDialog({ kind: "detail", connection: entry })}
              >
                通过「{entry.title}」使用 ·{" "}
                {ownBindings(entry)
                  .filter((b) => !b.missing)
                  .map(
                    (b) => agentLabel(b.agent) + (b.enabled ? "" : "（停用）"),
                  )
                  .join("、") || "尚未配置助手"}{" "}
                <ArrowRight size={14} />
              </button>
            ))}
            {ownBindings(dialog.connection).map((binding) => (
              <div
                className="binding-detail"
                key={`${binding.sourceId}:${binding.name}`}
              >
                <div>
                  <strong>{agentLabel(binding.agent)}</strong>
                  <small>
                    {
                      data?.sources.find(
                        (source) => source.id === binding.sourceId,
                      )?.label
                    }{" "}
                    ·{" "}
                    {binding.mode === "shared"
                      ? "通过 mcplink 共享账号"
                      : "直连"}{" "}
                    · {binding.enabled ? "启用" : "停用"}
                    {binding.external && ` · 已识别 ${binding.name}，尚未关联`}
                    {binding.unavailable
                      ? " · 来源无法读取，可解除绑定"
                      : binding.missing
                        ? " · 配置条目缺失，可清理绑定"
                        : binding.changed
                          ? " · 外部配置有变化"
                          : binding.needsUpdate
                            ? " · 待同步更新"
                            : ""}
                    {binding.changed &&
                      !binding.missing &&
                      binding.mode === "direct" && (
                        <button
                          className="button small"
                          onClick={async () => {
                            const result = await action(
                              "采用来源更新",
                              "connections.adopt_source",
                              {
                                sourceId: binding.sourceId,
                                name: binding.name,
                              },
                            );
                            if (result) setDialog(undefined);
                          }}
                        >
                          采用来源更新
                        </button>
                      )}
                    {!!binding.overriddenIn?.length && (
                      <span>
                        {" "}
                        · 在 {binding.overriddenIn.length}{" "}
                        个已登记项目来源中被更高作用域覆盖
                      </span>
                    )}
                  </small>
                </div>
                <button
                  className="text-button"
                  disabled={
                    !!busy ||
                    binding.unavailable ||
                    data?.sources.find((s) => s.id === binding.sourceId)
                      ?.readOnly
                  }
                  onClick={() =>
                    binding.external
                      ? setDialog({
                          kind: "confirm",
                          title: "关联已有入口",
                          message: `核对并关联 ${agentLabel(binding.agent)} 中的 ${binding.name} 和「${dialog.connection.title}」。只保存绑定记录，保留现有配置文件。`,
                          method: "connections.import",
                          params: {
                            sourceId: binding.sourceId,
                            name: binding.name,
                            expectedConnectionId: dialog.connection.id,
                          },
                        })
                      : connect([dialog.connection], binding.agent, binding)
                  }
                >
                  {binding.external ? "关联已有入口" : "管理"}
                </button>
                {!binding.external && !dialog.connection.detected && (
                  <button
                    className="text-button"
                    disabled={!!busy}
                    onClick={() =>
                      setDialog({
                        kind: "confirm",
                        title: "解除托管绑定",
                        message: `保留 ${agentLabel(binding.agent)} 配置中的 ${binding.name}，仅解除 mcplink 的绑定记录。${binding.mode === "shared" ? "原配置仍引用此连接，删除连接后该入口将失效。" : ""}`,
                        method: "connections.detach",
                        params: {
                          id: dialog.connection.id,
                          sourceId: binding.sourceId,
                          name: binding.name,
                        },
                      })
                    }
                  >
                    解除绑定
                  </button>
                )}
              </div>
            ))}
            <h3 className="section-label">
              {dialog.connection.transport === "http-api"
                ? "本地工具定义"
                : dialog.connection.members
                  ? "业务工具"
                  : "实际工具"}{" "}
              {visibleTools ? `· ${visibleTools.length}` : ""}
            </h3>
            {visibleTools?.map((tool) => (
              <details className="tool" key={tool.name}>
                <summary>
                  <code>{tool.name}</code>
                  <ChevronDown size={14} />
                </summary>
                <p>{tool.description || "上游未提供描述"}</p>
                <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
              </details>
            ))}
            {!visibleTools && (
              <p className="muted">
                {dialog.connection.active
                  ? dialog.connection.transport === "http-api"
                    ? "点击“查看工具”读取本地定义。上游访问需实际调用或明确运行探测。"
                    : "点击“检查工具”读取当前服务暴露的工具与参数。"
                  : "重新连接并检查后，可查看当前账号的工具。"}
              </p>
            )}
            {!dialog.connection.detected &&
              ownBindings(dialog.connection).length === 0 &&
              (viaGateways(dialog.connection).length ? (
                <p className="muted">
                  如需删除此服务，请先从上方列出的统一入口中移除。
                </p>
              ) : (
                <button
                  className="text-button danger"
                  disabled={!!busy}
                  onClick={() =>
                    setDialog({
                      kind: "confirm",
                      title: "删除本地连接",
                      message: `确认删除「${dialog.connection.title}」的本地记录？`,
                      method: "connections.delete",
                      params: { id: dialog.connection.id },
                    })
                  }
                >
                  删除本地连接
                </button>
              ))}
          </div>
        </Modal>
      )}
      {dialog?.kind === "httpProbe" && (
        <HttpProbeDialog
          connection={dialog.connection}
          onClose={() => setDialog(undefined)}
          onEdit={() =>
            setDialog({ kind: "editor", connection: dialog.connection })
          }
          onCall={() =>
            setDialog({ kind: "cli", connection: dialog.connection })
          }
          onResult={async (result) => {
            await load();
            setTools((previous) => ({
              ...previous,
              [toolKey(result.connection)]: result.tools || [],
            }));
          }}
        />
      )}
      {dialog?.kind === "adopt" && (
        <Modal title="纳入托管" onClose={() => setDialog(undefined)}>
          <div className="modal-body">
            <p>
              继续前，将下列来源的连接设置和认证保存到
              mcplink，并与原配置建立绑定。
            </p>
            <ul>
              {dialog.connections
                .filter((c) => c.detected)
                .map((c) => (
                  <li key={c.id}>
                    {c.title} ·{" "}
                    {data?.sources.find((s) => s.id === c.sourceId)?.label}
                  </li>
                ))}
            </ul>
            <footer className="modal-footer">
              <button
                className="button"
                disabled={!!busy}
                onClick={() => setDialog(undefined)}
              >
                取消
              </button>
              <button
                className="button primary"
                disabled={!!busy}
                onClick={async () => {
                  const managed: Connection[] = [];
                  for (const c of dialog.connections) {
                    const result = c.detected
                      ? await action<Connection>(
                          "纳入托管",
                          "connections.import",
                          { sourceId: c.sourceId, name: c.name },
                        )
                      : c;
                    if (!result) return;
                    managed.push(result);
                  }
                  if (dialog.intent === "probe") await probe(managed[0]);
                  else if (dialog.intent === "credential")
                    setDialog({ kind: "credential", connection: managed[0] });
                  else if (dialog.intent === "detail")
                    setDialog({ kind: "detail", connection: managed[0] });
                  else connect(managed, dialog.targetAgent, dialog.binding);
                }}
              >
                纳入托管并继续
              </button>
            </footer>
          </div>
        </Modal>
      )}
      {dialog?.kind === "restore" && (
        <Modal
          title="核对恢复内容"
          onClose={() => setDialog({ kind: "history" })}
        >
          <div className="modal-body">
            <h3>
              {restoreLabel(dialog.effect)} · {dialog.change.name}
            </h3>
            <p>
              {agentLabel(dialog.change.agent)} · {dialog.change.sourceLabel}
            </p>
            <code className="source-path">{dialog.change.path}</code>
            {dialog.change.after && (
              <p>
                {dialog.change.mode === "shared"
                  ? "恢复共享入口"
                  : "恢复直连配置，凭据可能以明文写入该文件"}
              </p>
            )}
            <ChangeDiff change={dialog.change} />
            <footer className="modal-footer">
              <button
                className="button"
                onClick={() => setDialog({ kind: "history" })}
              >
                返回记录
              </button>
              <button
                className="button primary"
                disabled={!!busy}
                onClick={async () => {
                  if (
                    await action("恢复配置", "changes.restore", {
                      operationId: dialog.operation.id,
                    })
                  ) {
                    setOlderHistory([]);
                    setHistoryEnd(false);
                    setDialog({ kind: "history" });
                    setNotice({ text: "配置已恢复，请在对应 Agent 重新加载" });
                  }
                }}
              >
                确认恢复
              </button>
            </footer>
          </div>
        </Modal>
      )}
      {dialog?.kind === "confirm" && (
        <Modal title={dialog.title} onClose={() => setDialog(undefined)}>
          <div className="modal-body">
            <p>{dialog.message}</p>
            <footer className="modal-footer">
              <button className="button" onClick={() => setDialog(undefined)}>
                取消
              </button>
              <button
                className="button primary"
                disabled={!!busy}
                onClick={async () => {
                  const result = await action(
                    dialog.title,
                    dialog.method,
                    dialog.params,
                  );
                  if (result) setDialog(undefined);
                }}
              >
                确认
              </button>
            </footer>
          </div>
        </Modal>
      )}
      {dialog?.kind === "route" && (
        <RoutePicker
          entries={entries}
          connections={dialog.connections}
          bindings={data?.bindings || []}
          target={dialog.targetAgent}
          onCancel={() => setDialog(undefined)}
          onAdvanced={() => setDialog({ ...dialog, kind: "connect" })}
          onChoose={(entry) => {
            if (
              entry &&
              dialog.connections.every((c) =>
                entry.members?.some((m) => m.connectionId === c.id),
              )
            ) {
              if (
                dialog.targetAgent &&
                ownBindings(entry).some(
                  (b) => !b.missing && b.agent === dialog.targetAgent,
                )
              )
                setDialog({ kind: "detail", connection: entry });
              else connect([entry], dialog.targetAgent);
            } else
              setDialog({
                kind: "gateway",
                connection: entry,
                additions: dialog.connections,
                targetAgent: dialog.targetAgent,
              });
          }}
        />
      )}
      {dialog?.kind === "connect" && (
        <ConnectDialog
          connections={dialog.connections}
          targetAgent={dialog.targetAgent}
          binding={dialog.binding}
          sources={data?.sources || []}
          clients={localAgents}
          bindings={data?.bindings || []}
          onClose={() => {
            setNotice(undefined);
            setDialog(undefined);
          }}
          onDone={async () => {
            setSelected([]);
            await load();
          }}
          onNotice={setNotice}
          onVerify={(connection) => {
            setDialog({ kind: "detail", connection });
            void probe(connection, true);
          }}
        />
      )}
      {dialog?.kind === "editor" && (
        <Editor
          key={dialog.connection?.id}
          existing={services}
          connection={dialog.connection}
          sharedAgents={
            dialog.connection
              ? [
                  ...new Set(
                    presentBindings(dialog.connection)
                      .filter((b) => b.mode === "shared" && !b.missing)
                      .map((b) => agentLabel(b.agent)),
                  ),
                ]
              : []
          }
          onClose={() => setDialog(undefined)}
          onDone={async (saved, check) => {
            if (check) {
              setDialog({ kind: "detail", connection: saved });
              await probe(saved, true);
              return;
            }
            await load();
            setDialog((previous) =>
              previous === dialog ? undefined : previous,
            );
          }}
        />
      )}
      {dialog?.kind === "gateway" && (
        <GatewayDialog
          key={dialog.connection?.id}
          connection={dialog.connection}
          additions={dialog.additions}
          affected={
            dialog.connection
              ? [
                  ...new Set(
                    ownBindings(dialog.connection)
                      .filter((b) => !b.missing)
                      .map((b) => agentLabel(b.agent)),
                  ),
                ]
              : []
          }
          connections={data?.connections || []}
          onClose={() => setDialog(undefined)}
          onDone={async (entry) => {
            await load();
            setSelected([]);
            const linked = ownBindings(entry).some(
              (b) =>
                !b.missing &&
                (!dialog.targetAgent || b.agent === dialog.targetAgent),
            );
            setDialog((previous) =>
              previous !== dialog
                ? previous
                : dialog.additions && !linked
                  ? {
                      kind: "connect",
                      connections: [entry],
                      targetAgent: dialog.targetAgent,
                    }
                  : { kind: "detail", connection: entry },
            );
          }}
        />
      )}
      {dialog?.kind === "cli" && (
        <CliDialog
          connection={dialog.connection}
          connections={data?.connections || []}
          onClose={() => {
            setDialog(undefined);
            void load();
          }}
        />
      )}
      {dialog?.kind === "credential" && (
        <CredentialDialog
          key={dialog.connection.id}
          connection={dialog.connection}
          onClose={() => setDialog(undefined)}
          onDone={async () => {
            await load();
            setDialog((previous) =>
              previous === dialog ? undefined : previous,
            );
          }}
        />
      )}
    </div>
  );
  return <ModalNotice.Provider value={toast}>{content}</ModalNotice.Provider>;
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

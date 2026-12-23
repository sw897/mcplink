import { useState } from "react";
import {
  ArrowRight,
  Boxes,
  ChevronRight,
  CircleAlert,
  Link2,
  Users,
  Wrench,
} from "lucide-react";
import {
  Agent,
  agentLabel,
  Binding,
  Connection,
  dynamicToolLabel,
  Snapshot,
  time,
} from "./contracts";
import { Modal } from "./Modal";
import { CliDialog } from "./CliDialog";

export function needsAttention(c: Connection) {
  return (
    !!c.lastError || ["needs_auth", "error", "disconnected"].includes(c.status)
  );
}

export function routeLabel(bindings: Binding[], gateways: Connection[]) {
  const active = bindings.filter((b) => b.enabled && !b.missing);
  if (!active.length) return "已停用";
  const labels = new Set(
    active.map((b) =>
      b.mode === "direct"
        ? "直连"
        : gateways.some((g) => g.id === b.connectionId)
          ? "统一入口"
          : "独立入口",
    ),
  );
  return [...labels].join(" + ");
}

export function GatewayStats({ entry }: { entry: Connection }) {
  const count =
    entry.checkedAt && entry.status === "ready" ? entry.toolCount : undefined;
  return (
    <span className="gateway-stats">
      <span>{entry.dynamicTools ? dynamicToolLabel(entry) : "完整加载"}</span>
      <span>
        {count == null
          ? "业务工具待检查"
          : `${entry.lastError ? "部分可用 · " : ""}上次发现 ${count} 个业务工具`}
      </span>
      {entry.dynamicTools && count != null && count > 4 && !entry.lastError && (
        <span>初始工具数减少 {((1 - 4 / count) * 100).toFixed(1)}%</span>
      )}
    </span>
  );
}

export function Overview({
  data,
  onFilter,
  onAgents,
  onGateways,
  onTools,
}: {
  data: Snapshot;
  onFilter: (filter: string) => void;
  onAgents: () => void;
  onGateways: () => void;
  onTools: (entry: Connection) => void;
}) {
  const entries = data.connections.filter((c) => c.members);
  const services = data.connections.filter((c) => !c.members);
  const configured = new Set(
    data.bindings.filter((b) => !b.missing).map((b) => b.agent),
  ).size;
  const stats = [
    {
      icon: Boxes,
      label: "服务总数",
      count: services.length,
      action: () => onFilter("all"),
    },
    { icon: Users, label: "已配置助手", count: configured, action: onAgents },
    {
      icon: Link2,
      label: "统一入口",
      count: entries.length,
      action: onGateways,
    },
    {
      icon: CircleAlert,
      label: "需处理的服务",
      count: services.filter(needsAttention).length,
      action: () => onFilter("attention"),
    },
  ];
  return (
    <section className="overview" aria-label="运行概览">
      <div className="summary-grid">
        {stats.map(({ icon: Icon, label, count, action }) => (
          <button
            key={label}
            onClick={action}
            className={label === "需处理的服务" && count ? "attention" : ""}
          >
            <Icon size={17} />
            <span>{label}</span>
            <strong>{count}</strong>
          </button>
        ))}
      </div>
      {entries.length === 1 ? (
        <div className="entry-summary">
          <strong>{entries[0].title}</strong>
          <GatewayStats entry={entries[0]} />
          <button className="text-button" onClick={() => onTools(entries[0])}>
            查看工具 <ChevronRight size={14} />
          </button>
        </div>
      ) : entries.length > 1 ? (
        <button className="summary-link" onClick={onGateways}>
          按入口查看助手、服务范围和工具数量 <ArrowRight size={14} />
        </button>
      ) : (
        services.length > 0 && (
          <button className="summary-link" onClick={onGateways}>
            把多个服务放进一个入口，供助手按需使用 <ArrowRight size={14} />
          </button>
        )
      )}
    </section>
  );
}

export function RoutePicker({
  entries,
  connections,
  bindings,
  target,
  onCancel,
  onAdvanced,
  onChoose,
}: {
  entries: Connection[];
  connections: Connection[];
  bindings: Binding[];
  target?: Agent;
  onCancel: () => void;
  onAdvanced: () => void;
  onChoose: (entry?: Connection) => void;
}) {
  const usedBy = (entry: Connection) => [
    ...new Set(
      bindings
        .filter((b) => !b.missing && b.connectionId === entry.id)
        .map((b) => b.agent),
    ),
  ];
  const matched = target
    ? entries.filter((e) => usedBy(e).includes(target))
    : [];
  const [id, setId] = useState(
    matched.length === 1
      ? matched[0].id
      : entries.length === 1
        ? entries[0].id
        : entries.length
          ? ""
          : "new",
  );
  const chosen = entries.find((e) => e.id === id);
  const affected = chosen ? usedBy(chosen) : [];
  const additions = connections.filter(
    (c) => !chosen?.members?.some((m) => m.connectionId === c.id),
  );
  return (
    <Modal
      title={target ? "添加到 " + agentLabel(target) : "添加到助手"}
      onClose={onCancel}
    >
      <div className="modal-body">
        <p className="selected-services">
          {connections.map((c) => c.title).join("、")}
        </p>
        <h3 className="section-label">通过统一入口使用 · 推荐</h3>
        <p className="field-help">
          每个助手只需配置一次。以后新增服务，更新入口即可。
        </p>
        {[...entries, undefined].map((entry) => {
          const key = entry?.id ?? "new";
          return (
            <label key={key} className="target">
              <input
                type="radio"
                name="entry"
                checked={id === key}
                onChange={() => setId(key)}
              />
              <div>
                <strong>{entry?.title ?? "创建统一入口"}</strong>
                <small>
                  {entry
                    ? usedBy(entry).map(agentLabel).join("、") || "尚未配置助手"
                    : "选择服务后，再选择助手并预览配置"}
                </small>
              </div>
            </label>
          );
        })}
        {chosen && affected.length > 0 && (
          <p className="field-help">
            {additions.length
              ? "保存后，已有助手也能使用新增的服务。下一步可核对工具权限。"
              : "所选服务均已在此入口中，无需重复添加。"}
          </p>
        )}
        <button className="text-button separate-route" onClick={onAdvanced}>
          高级方式 · 独立入口或原生直连
        </button>
      </div>
      <footer className="modal-footer">
        <button className="button" onClick={onCancel}>
          取消
        </button>
        <button
          className="button primary"
          disabled={!id}
          onClick={() => onChoose(chosen)}
        >
          {additions.length ? "核对服务范围" : "查看并配置助手"}
        </button>
      </footer>
    </Modal>
  );
}

export function ToolsPage({
  connections,
  initial,
  onAdd,
}: {
  connections: Connection[];
  initial?: Connection;
  onAdd: () => void;
}) {
  const [choice, setChoice] = useState(initial?.id);
  const options = connections.filter((c) => !c.detected);
  const source = options.find((c) => c.id === choice);
  if (source)
    return (
      <CliDialog
        embedded
        connection={source}
        connections={connections}
        onClose={() => setChoice(undefined)}
      />
    );
  return (
    <section className="catalog">
      <h2>选择要查看的工具清单</h2>
      <p>只检查你选择的服务或入口。查看参数不会执行业务工具。</p>
      {!options.length && (
        <button className="button" onClick={onAdd}>
          添加第一个服务
        </button>
      )}
      {[...options]
        .sort((a, b) => Number(!!b.members) - Number(!!a.members))
        .map((c) => (
          <button
            key={c.id}
            className="catalog-choice"
            onClick={() => setChoice(c.id)}
          >
            {c.members ? <Link2 size={18} /> : <Wrench size={18} />}
            <span>
              <strong>{c.title}</strong>
              {c.members ? (
                <GatewayStats entry={c} />
              ) : (
                <small>
                  {c.name} · {c.accountLabel}
                </small>
              )}
            </span>
            <span>{c.members ? "统一入口" : "单个服务"}</span>
            <ChevronRight size={16} />
          </button>
        ))}
    </section>
  );
}

export function Diagnostics({ connection: c }: { connection: Connection }) {
  const [copied, setCopied] = useState("");
  const guidance = !c.active
    ? "此服务已断开。请先重新连接，再检查工具。"
    : c.status === "needs_auth"
      ? "请在账号与授权中登录或更新凭据，然后重新检查。"
      : c.members
        ? "逐个检查入口内的服务。部分服务异常时，其他工具仍可能可用。"
        : c.transport === "stdio"
          ? "检查启动命令、工作目录和运行环境，确认程序已安装。"
          : c.transport === "http-api"
            ? "核对地址、认证和请求映射。查看工具只检查本地定义，探测请求需单独确认。"
            : "先核对服务地址和登录状态，再检查网络、DNS 或代理。系统暂时无法确定具体原因。";
  return (
    <div className="diagnostics">
      <strong>连接诊断 · {time(c.checkedAt)}</strong>
      {c.lastError && <p>{c.lastError}</p>}
      <p>{guidance}</p>
      <button
        className="text-button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(
              [
                "mcplink",
                c.transport,
                c.status,
                time(c.checkedAt),
                guidance,
              ].join("\n"),
            );
            setCopied("已复制，不含地址、原始错误和凭据");
          } catch {
            setCopied("无法访问剪贴板");
          }
        }}
      >
        {copied || "复制诊断摘要"}
      </button>
    </div>
  );
}

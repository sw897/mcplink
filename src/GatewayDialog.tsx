import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Connection, rpc } from "./contracts";
import { Modal, Status } from "./Modal";

function ToolRange({
  connection,
  value,
  onChange,
}: {
  connection: Connection;
  value: string[] | null;
  onChange: (value: string[] | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [tools, setTools] = useState<
    { name: string; description?: string }[] | null
  >(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!expanded) return;
    let active = true;
    setError("");
    setTools(null);
    void rpc<{
      tools: { name: string; description?: string }[];
      error?: unknown;
    }>("connections.tools", { id: connection.id })
      .then((result) => {
        if (result.error)
          throw new Error(
            typeof result.error === "string"
              ? result.error
              : "无法获取工具，请检查服务与账号授权；已保存的选择将保留。",
          );
        if (active) setTools(result.tools);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [expanded, connection.id, attempt]);
  const names = [
    ...new Set([...(tools || []).map((t) => t.name), ...(value || [])]),
  ];
  const visibleNames = names.filter((name) =>
    name.toLowerCase().includes(search.toLowerCase()),
  );
  const availableNames = new Set((tools || []).map((tool) => tool.name));
  const selectableNames = visibleNames.filter((name) =>
    availableNames.has(name),
  );
  return (
    <div className="tool-range">
      <button
        type="button"
        className="button small"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        工具范围：{value === null ? "沿用服务范围" : `已选 ${value.length} 项`}
      </button>
      {expanded && (
        <div className="tool-range-body">
          <label>
            <input
              type="radio"
              name={`range-${connection.id}`}
              checked={value === null}
              onChange={() => onChange(null)}
            />
            沿用服务范围
          </label>
          <label>
            <input
              type="radio"
              name={`range-${connection.id}`}
              checked={value !== null}
              onChange={() => onChange([])}
            />
            仅开放所选工具
          </label>
          <p className="field-help">
            入口范围只能收窄服务的工具范围。选择 0
            项时不开放工具，资源和提示词不受影响。
          </p>
          {error ? (
            <div role="alert" className="warning-banner">
              {error}{" "}
              <button
                className="button small"
                onClick={() => setAttempt(attempt + 1)}
              >
                重新获取
              </button>
            </div>
          ) : tools === null ? (
            <p className="muted">正在获取工具…</p>
          ) : null}
          {value !== null && (
            <>
              <input
                aria-label={`${connection.title} 搜索工具`}
                placeholder="搜索工具名称"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <div className="toolbar compact">
                <button
                  className="button small"
                  disabled={
                    !!error ||
                    !selectableNames.some((name) => !value.includes(name))
                  }
                  onClick={() =>
                    onChange([
                      ...new Set([...(value || []), ...selectableNames]),
                    ])
                  }
                >
                  选择搜索结果（{selectableNames.length}）
                </button>
                <button
                  className="button small"
                  disabled={!visibleNames.some((name) => value.includes(name))}
                  onClick={() =>
                    onChange(
                      value.filter((name) => !visibleNames.includes(name)),
                    )
                  }
                >
                  取消搜索结果
                </button>
                <button className="button small" onClick={() => onChange([])}>
                  清空全部选择
                </button>
              </div>
              <div className="tool-range-list">
                {!visibleNames.length && (
                  <p className="muted">没有匹配的工具</p>
                )}
                {visibleNames.map((name) => (
                  <label key={name}>
                    <input
                      type="checkbox"
                      checked={value.includes(name)}
                      onChange={(e) =>
                        onChange(
                          e.target.checked
                            ? [...value, name]
                            : value.filter((n) => n !== name),
                        )
                      }
                    />
                    <span>
                      {name}
                      {tools && !tools.some((t) => t.name === name) && (
                        <small className="muted">
                          当前不可用，保留已保存选择
                        </small>
                      )}
                    </span>
                  </label>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function GatewayDialog({
  affected,
  additions,
  connection,
  connections,
  onClose,
  onDone,
}: {
  additions?: Connection[];
  affected: string[];
  connection?: Connection;
  connections: Connection[];
  onClose: () => void;
  onDone: (entry: Connection) => Promise<void>;
}) {
  const [title, setTitle] = useState(connection?.title || "mcplink");
  const [dynamicTools, setDynamicTools] = useState(
    connection ? !!connection.dynamicTools : true,
  );
  const [selected, setSelected] = useState([
    ...new Set([
      ...(connection?.members || []).map((m) => m.connectionId),
      ...(additions || []).map((c) => c.id),
    ]),
  ]);
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const [selections, setSelections] = useState<Record<string, string[] | null>>(
    () =>
      Object.fromEntries(
        connection?.members?.map((m) => [
          m.connectionId,
          m.includeTools ?? null,
        ]) || [],
      ),
  );
  const [error, setError] = useState("");
  const available = connections.filter((c) => !c.detected && !c.members);
  const availableIds = new Set(available.map((service) => service.id));
  const missing = selected.filter((id) => !availableIds.has(id));
  const noAddition =
    additions && !additions.some((c) => selected.includes(c.id));
  const cannotSave = !title.trim() || missing.length > 0 || !!noAddition;
  const save = async () => {
    if (saving.current || cannotSave) return;
    saving.current = true;
    setPending(true);
    setError("");
    try {
      const entry = await rpc<Connection>("gateway.save", {
        id: connection?.id,
        editVersion: connection?.editVersion,
        title,
        dynamicTools,
        connectionIds: selected,
        toolSelections: Object.fromEntries(
          selected.map((id) => [id, selections[id] ?? null]),
        ),
      });
      await onDone(entry);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
      saving.current = false;
    }
  };
  return (
    <Modal
      title={connection ? "编辑统一入口" : "创建统一入口"}
      wide
      onClose={onClose}
    >
      <div className="modal-body" inert={pending}>
        {affected.length > 0 && (
          <div className="impact">
            <strong>将影响 {affected.join("、")}</strong>
            <p>
              保存后，这些助手会共用下方选择的服务和工具权限。若要单独授权，请新建入口。
            </p>
          </div>
        )}
        <label className="field">
          <span>入口名称</span>
          <input
            value={title}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <p className="field-help">
          此名称只在本机显示。新接入助手时，配置名称为 mcplink。
        </p>
        <label className="target">
          <input
            type="checkbox"
            checked={dynamicTools}
            disabled={pending}
            onChange={(event) => setDynamicTools(event.target.checked)}
          />
          <div>
            <strong>按需加载工具（推荐）</strong>
            <small>
              助手初始只加载 4
              个入口工具，需要时再查找业务工具。关闭后加载完整清单。
            </small>
          </div>
        </label>
        {dynamicTools && (
          <p className="field-help">
            业务调用共用 call_tool。请逐次核对目标工具和参数，避免全部自动批准。
          </p>
        )}
        <h3 className="section-label">
          提供给助手的服务 · 已选 {selected.length} 项
        </h3>
        {missing.length > 0 && (
          <div className="warning-banner" role="alert">
            <p>部分已选服务无法读取。确认移除这些服务后可保存入口。</p>
            {missing.map((id) => (
              <label className="target" key={id}>
                <input
                  type="checkbox"
                  checked
                  disabled={pending}
                  onChange={() =>
                    setSelected((current) =>
                      current.filter((member) => member !== id),
                    )
                  }
                />
                <span>
                  不可用服务 <code>{id}</code>
                </span>
              </label>
            ))}
          </div>
        )}
        {available.map((c) => (
          <div className="gateway-member" key={c.id}>
            <label className="target" key={c.id}>
              <input
                type="checkbox"
                value={c.id}
                checked={selected.includes(c.id)}
                onChange={(e) =>
                  setSelected((previous) =>
                    e.target.checked
                      ? [...previous, c.id]
                      : previous.filter((id) => id !== c.id),
                  )
                }
              />
              <div>
                <strong>{c.title}</strong>
                <small>
                  {c.name} · {c.accountLabel || c.endpoint}
                </small>
              </div>
              <Status value={c.status} />
            </label>
            {selected.includes(c.id) && (
              <ToolRange
                connection={c}
                value={selections[c.id] ?? null}
                onChange={(value) =>
                  setSelections((previous) => ({ ...previous, [c.id]: value }))
                }
              />
            )}
          </div>
        ))}
        {!available.length && (
          <p className="muted">请先添加服务，或将已有服务纳入托管。</p>
        )}
        <p className="field-help">
          {connection
            ? "保存后立即更新现有入口。请在助手中刷新工具清单。"
            : "保存入口后，还需选择助手并应用配置。"}{" "}
          {noAddition
            ? "请至少保留一项本次要接入的服务。"
            : !selected.length && "未选服务时入口不提供任何工具。"}
        </p>
        {error && (
          <div className="warning-banner" role="alert">
            {error}
          </div>
        )}
      </div>
      <footer className="modal-footer">
        <button className="button" disabled={pending} onClick={onClose}>
          取消
        </button>
        <button
          className="button primary"
          disabled={pending || cannotSave}
          onClick={() => void save()}
        >
          {pending && <Loader2 size={15} className="spin" />}保存入口
        </button>
      </footer>
    </Modal>
  );
}

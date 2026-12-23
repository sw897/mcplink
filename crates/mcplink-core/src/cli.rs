use anyhow::{Context, Result, bail};
use clap::{ArgAction, CommandFactory, Parser, Subcommand};
use mcplink_core::{
    config, generated,
    runtime::{self, Client},
};
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    fs,
    io::{IsTerminal, Write},
    path::PathBuf,
};
use tokio::io::AsyncReadExt;

const SKILL: &str = include_str!("../../../skills/mcplink/SKILL.md");
const INPUT_LIMIT: u64 = 8 * 1024 * 1024;

#[derive(Parser)]
#[command(
    name = "mcplink",
    version,
    about = "MCP 管理 CLI；默认输出 JSON，不启动桌面或浏览器"
)]
struct Args {
    /// 管理数据目录；默认使用 MCPLINK_DATA_DIR 或系统应用目录
    #[arg(long, global = true)]
    data_dir: Option<PathBuf>,
    /// macOS：禁止本进程显示钥匙串授权弹窗；未获许可时直接失败
    #[arg(long, global = true)]
    no_auth_ui: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// 离线输出命令、参数和标准输入契约，不连接后台
    Schema,
    /// macOS 固定钥匙串助手；预览离线，授权须核对清单后明确确认
    Keychain {
        #[command(subcommand)]
        command: KeychainCommand,
    },
    /// 离线将 OpenAPI/Swagger 文档转换为待审阅的 HTTP API 配置
    HttpApi {
        #[command(subcommand)]
        command: HttpApiCommand,
    },
    /// 扫描原生配置并返回连接、绑定、来源、历史和后台状态
    Status,
    /// 校验 stdin 参数后调用指定连接的精确工具名，不自动重试
    Call {
        id: String,
        tool: String,
        #[arg(long, required = true)]
        stdin: bool,
        /// 可选的固定工具 Schema 摘要；不匹配时拒绝派发
        #[arg(long)]
        schema_hash: Option<String>,
    },
    /// 生成、检查、重新绑定或运行不含凭据的轻量工具 CLI
    Cli {
        #[command(subcommand)]
        command: CliCommand,
    },
    /// 管理支持文件配置的客户端原生 MCP 来源
    Sources {
        #[command(subcommand)]
        command: SourceCommand,
    },
    /// 管理托管连接；list 包含尚未导入的 detected 条目
    Connections {
        #[command(subcommand)]
        command: ConnectionCommand,
    },
    /// 更新或断开托管凭据，获取 OAuth 授权地址
    Credentials {
        #[command(subcommand)]
        command: CredentialCommand,
    },
    /// 预览、应用、恢复原生配置变更
    Changes {
        #[command(subcommand)]
        command: ChangeCommand,
    },
    /// 查看、暂停或恢复共享 Gateway
    Gateway {
        #[command(subcommand)]
        command: GatewayCommand,
    },
    /// 查看上游能力或发送一条 MCP 请求；不会自动重试
    Mcp {
        #[command(subcommand)]
        command: McpCommand,
    },
    /// 导出或安装 mcplink 自身的管理 Skill
    Skill {
        #[command(subcommand)]
        command: SkillCommand,
    },
    /// 底层管理 RPC；成功响应保持 {"ok":...} 兼容格式
    Rpc {
        #[arg(long, conflicts_with_all = ["method", "params"])]
        stdin: bool,
        method: Option<String>,
        #[arg(long, default_value = "{}")]
        params: String,
    },
    /// 前台运行独立后台（通常由 CLI 按需启动）
    Daemon {
        #[arg(long)]
        port: Option<u16>,
    },
    /// Agent MCP STDIO 入口，stdout 专用于 MCP 协议
    Bridge {
        #[arg(long)]
        connection: String,
    },
}

#[derive(Subcommand)]
enum KeychainCommand {
    Preview {
        #[arg(long)]
        helper: PathBuf,
        /// 额外授权明确指定的历史配置恢复项目
        #[arg(long)]
        operation: Vec<String>,
    },
    /// 首次安装固定助手并逐项请求系统授权，全部成功后启用；不改写凭据
    Authorize {
        #[arg(long)]
        helper: PathBuf,
        #[arg(long)]
        preview_hash: String,
        #[arg(long, required = true)]
        confirm: bool,
        #[arg(long)]
        operation: Vec<String>,
    },
    /// 预览独立助手迁移；保留当前助手，不读取凭据值
    MigratePreview {
        #[arg(long)]
        helper: PathBuf,
        #[arg(long)]
        operation: Vec<String>,
    },
    /// 逐项核对候选权限后原子切换；--no-auth-ui 仅检查已有授权
    Migrate {
        #[arg(long)]
        helper: PathBuf,
        #[arg(long)]
        preview_hash: String,
        #[arg(long, required = true)]
        confirm: bool,
        #[arg(long)]
        operation: Vec<String>,
    },
    /// 预览上次迁移回滚或未激活文件隔离；不读取凭据
    RecoverPreview,
    /// 仅执行已核对的恢复计划，不覆盖助手或改写钥匙串
    Recover {
        #[arg(long)]
        preview_hash: String,
        #[arg(long, required = true)]
        confirm: bool,
    },
}

#[derive(Subcommand)]
enum HttpApiCommand {
    /// 预览操作；显式选择后生成配置，不连接后台或调用上游
    Import {
        #[arg(long, required_unless_present = "stdin", conflicts_with = "stdin")]
        file: Option<PathBuf>,
        /// JSON 对象：source 为 JSON/YAML 文档正文，另可传 serverUrl、operations、all、toolNames
        #[arg(long, conflicts_with_all = ["server", "operation", "all"])]
        stdin: bool,
        /// 明确选择本机、内网或其他服务 URL
        #[arg(long)]
        server: Option<String>,
        /// 重复选择实际操作键，例如 --operation "GET /notes/{id}"
        #[arg(long, conflicts_with = "all")]
        operation: Vec<String>,
        /// 显式选择全部受支持操作，仍只输出预览
        #[arg(long)]
        all: bool,
    },
}

#[derive(Subcommand)]
enum SourceCommand {
    List,
    /// 添加真实来源；Claude 按作用域定位，OpenCode 使用当前配置格式
    Add {
        #[arg(long, value_parser = ["codex", "hermes", "claude", "opencode", "zcode", "deepseek", "openclaw", "kimicode", "workbuddy", "qwenwork", "antigravity", "pi"])]
        agent: String,
        #[arg(long)]
        path: Option<PathBuf>,
        #[arg(long)]
        label: Option<String>,
        #[arg(long, value_parser = ["user", "local", "project"])]
        scope: Option<String>,
        #[arg(long)]
        project: Option<PathBuf>,
    },
}

#[derive(Subcommand)]
enum CliCommand {
    /// 为明确选定的工具生成 POSIX/Windows 入口和版本化清单
    Generate {
        id: String,
        #[arg(long)]
        name: String,
        /// 尚不存在的目录；父目录须已存在
        #[arg(long)]
        output: PathBuf,
        #[arg(long, required = true)]
        tool: Vec<String>,
    },
    /// 离线检查清单，不打开凭据库或后台
    Inspect { manifest: PathBuf },
    /// 检查当前托管工具契约，不执行工具或修改生成文件
    Check { manifest: PathBuf },
    /// 核对全部工具契约后，显式绑定当前数据目录的连接
    Rebind {
        manifest: PathBuf,
        #[arg(long)]
        connection: String,
    },
    /// 生成入口使用的执行命令；-- 后传递工具子命令和参数
    Run {
        #[arg(long)]
        manifest: PathBuf,
        #[arg(last = true)]
        arguments: Vec<OsString>,
    },
}

#[derive(Subcommand)]
enum ConnectionCommand {
    List,
    /// 生成千问办公 JSON 或豆包工作表单字段；直连输出含明文凭据，不写客户端或建立绑定
    ExportConfig {
        #[arg(long, value_parser = ["qwenwork", "doubaowork"])]
        agent: String,
        #[arg(long, required = true)]
        connection: Vec<String>,
        #[arg(long, default_value = "shared", value_parser = ["direct", "shared"])]
        mode: String,
    },
    Show {
        id: String,
    },
    Import {
        #[arg(long)]
        source: String,
        #[arg(long)]
        name: String,
    },
    /// 解除托管绑定并保留 Agent 的原生配置
    Detach {
        id: String,
        #[arg(long)]
        source: String,
        #[arg(long)]
        name: String,
    },
    /// 重新启用已断开的连接
    Reconnect {
        id: String,
    },
    /// 采用已绑定直连条目的外部修改
    Adopt {
        #[arg(long)]
        source: String,
        #[arg(long)]
        name: String,
    },
    /// 从 stdin JSON 新建或替换完整连接定义，不写 Agent 配置
    Save {
        #[arg(long, required = true)]
        stdin: bool,
    },
    /// 删除托管连接及其托管凭据
    Delete {
        id: String,
        /// 保留原生文件，并解除与登记内容一致的直连绑定
        #[arg(long)]
        keep_native: bool,
    },
    /// 主动检查上游；非 ready 状态退出 1
    Probe {
        id: String,
    },
    /// 主动检查并返回工具 Schema；非 ready 状态退出 1
    Tools {
        id: String,
        /// 只查看指定工具的 Schema 和摘要，不执行工具
        #[arg(long)]
        tool: Option<String>,
    },
}

#[derive(Subcommand)]
enum CredentialCommand {
    /// stdin JSON: 可选 clientId/clientSecret/scopes/callbackPort；未提供的字段保持原值
    OauthConfig {
        id: String,
        #[arg(long, required = true)]
        stdin: bool,
    },
    /// stdin JSON: {"value":"原样凭据","header":"Authorization"}
    Update {
        id: String,
        #[arg(long, required = true)]
        stdin: bool,
    },
    Disconnect {
        id: String,
    },
    /// 返回授权 URL，不打开浏览器；授权完成后另行 probe
    Login {
        id: String,
    },
}

#[derive(Subcommand)]
enum ChangeCommand {
    /// 生成有效期 10 分钟的脱敏计划，不写原生配置
    Preview {
        #[arg(long, required = true)]
        connection: Vec<String>,
        #[arg(long, required = true)]
        target: Vec<String>,
        #[arg(long, default_value = "direct", value_parser = ["direct", "shared"])]
        mode: String,
        #[arg(long, default_value = "upsert", value_parser = ["upsert", "disable", "enable", "remove"])]
        action: String,
        /// 预览替换同一来源中所选服务的单服务共享入口，保留原生直连
        #[arg(long)]
        replace_shared: bool,
    },
    /// 应用指定预览；逐目标返回结果，任一失败退出 1
    Apply { plan_id: String },
    /// 恢复指定操作的单个条目，保留无关后续修改
    Restore { operation_id: String },
    /// 核对待完成的写入记录
    Reconcile,
    /// 分页读取操作历史；before 使用上一页末项的 cursor
    History {
        #[arg(long)]
        before: Option<i64>,
    },
}

#[derive(Subcommand)]
enum GatewayCommand {
    /// 通知客户端刷新此入口或服务的清单；不调用业务工具
    Refresh {
        connection: String,
    },
    /// 查看已保存的聚合入口及其服务选择
    List,
    /// 保存聚合入口；只引用现有连接，不创建或复制账号授权
    Save {
        #[arg(long, required = true)]
        stdin: bool,
    },
    Status,
    Pause,
    Resume,
    /// 停止已有后台并等待清理；不启动缺席的后台，不改暂停偏好
    Stop,
}

#[derive(Subcommand)]
enum McpCommand {
    Describe {
        id: String,
    },
    /// stdin JSON: {"method":"tools/list","params":{}}
    Request {
        id: String,
        #[arg(long, required = true)]
        stdin: bool,
    },
}

#[derive(Subcommand)]
enum SkillCommand {
    Show,
    /// 安装独立副本；已存在不同内容时拒绝覆盖
    Install {
        #[arg(long, value_parser = ["codex", "hermes", "claude", "opencode"])]
        agent: String,
    },
}

fn command_schema(command: &clap::Command) -> Value {
    let arguments: Vec<_> = command.get_arguments().filter(|arg| arg.get_id() != "help" && arg.get_id() != "version").map(|arg| {
        let values = arg.get_value_parser().possible_values().map(|items| items.map(|v| v.get_name().to_owned()).collect::<Vec<_>>());
        json!({"name":arg.get_id().as_str(),"long":arg.get_long(),"required":arg.is_required_set(),
            "repeatable":matches!(arg.get_action(), ArgAction::Append),"takesValue":matches!(arg.get_action(),ArgAction::Set|ArgAction::Append),
            "default":arg.get_default_values().iter().map(|v|v.to_string_lossy()).collect::<Vec<_>>(),"values":values,"description":arg.get_help().map(ToString::to_string)})
    }).collect();
    json!({"name":command.get_name(),"description":command.get_about().map(ToString::to_string),"arguments":arguments,
        "commands":command.get_subcommands().filter(|c| c.get_name()!="help").map(command_schema).collect::<Vec<_>>()})
}

fn schema() -> Value {
    let mut command = Args::command();
    command.build();
    json!({"schemaVersion":1,"version":env!("CARGO_PKG_VERSION"),"executable":std::env::current_exe().ok(),
        "output":{"success":{"ok":"result"},"failure":{"error":{"code":"error category","message":"safe diagnostic"},"result":"optional partial result"}},
        "cliCheck":{"managementApi":22,"fields":["compatible","datasetMatches","connectionId","discovery","tools"],
            "discoveryStatus":["complete","partial","failed","not_checked"],"toolStatus":["current","changed","unavailable","unchecked"],
            "semantics":"Inspection only, no tool calls or file changes. Read the report, not just exit code 0. Partial discovery keeps healthy tools checkable; failed members are unchecked, not removed. Changes compare saved parameter metadata, not complete schemas."},
        "exitCodes":{"0":"success","1":"operation failure, non-ready probe, upstream error or partial apply","2":"invalid CLI arguments or stdin"},
        "httpApi":{"managementApi":23,"definitionField":"httpApi","transport":"http-api","baseUrlField":"url","authentication":"managed definition.headers; no MCP OAuth; shared connections only",
            "tools":{"required":["name","description","inputSchema","method","path","response"],"optional":["pathParams","query","queryEncoding","body","requestContentType","annotations"],"methods":["GET","POST","PUT","PATCH","DELETE","HEAD"]},
            "mapping":{"input":{"$input":"JSON Pointer","default":"optional literal"},"missing":"omit object/query values; required path and array entries fail","queryArrays":"comma-separated","paths":"whole-segment {name}, percent-encoded, same origin"},
            "response":{"type":["json","text","image","base64Image"],"pointer":"optional JSON Pointer for json/base64Image","mimeType":"optional expected image/png,image/jpeg,image/webp","maxBytes":8388608,"success":{"pointer":"JSON Pointer in original response","equals":"literal scalar; missing/mismatched values are tool failures"},"sensitivePaths":"optional original-response JSON Pointers, filtered before output","credentialFiltering":"managed/custom request-header values, including encoded and token-only echoes; public metadata headers can be added via httpApi.sensitiveHeaders"},
            "probe":{"tool":"explicit operation name","arguments":"validated JSON object","semantics":"Only connections probe executes this sample. tools/list is local; successful discovery alone does not verify the upstream."}},
        "stdin":{"limitBytes":INPUT_LIMIT,"encoding":"UTF-8 JSON object; close stdin after one request",
            "http-api import":{"required":["source"],"optional":["serverUrl","operations","all","toolNames"],"semantics":"Offline bounded JSON/YAML preview. Local and intranet candidates need an explicit serverUrl. Operations are METHOD /path keys. Explicit all selects supported operations only. No requests, credentials or configuration writes."},
            "connections save":{"required":["name","definition"],"optional":["id","title","accountLabel","credentialMappings"],
                "definition":{"command":"string (stdio)","args":"string[]","env":"object<string,string>","cwd":"string","url":"string (HTTP MCP or API base URL)","privateNetworkOrigin":"optional exact HTTPS origin authorized to use private DNS addresses or IP literals","httpApi":"object or null; see top-level httpApi contract","headers":"object<string,string>","enabled":"boolean (default true)","oauth":"boolean","clientId":"string or null","clientSecret":"string or null; masked on output","oauthScopes":"string[] (empty uses server suggestions)","oauthCallbackPort":"integer 1–65535 or null (automatic)","includeTools":"string[]","excludeTools":"string[]","includeSpecified":"boolean (true to restrict even when includeTools is empty)","timeout":"integer seconds","startupTimeout":"integer seconds","resourcesDisabled":"boolean","promptsDisabled":"boolean"},
                "credentialMappings":{"from":{"field":"env or headers","name":"existing protected name"},"to":{"field":"env or headers","name":"new protected name"},"semantics":"array; existing id + definition.editVersion required; values stay in backend memory and protected storage"},"semantics":"Edit the normalized definition from connections show. Masked credentials stay with their origin. Changing origin suspends access. Metadata edits preserve connection state."},
            "credentials update":{"required":["value"],"optional":["header (default Authorization)"],"semantics":"Value stored verbatim, no Bearer prefix added"},
            "gateway save":{"required":["connectionIds"],"optional":["id","editVersion","title","toolSelections","dynamicTools"],"semantics":"Create an aggregate entry or replace its service selection. dynamicTools (boolean) presents four discovery and invocation tools over MCP, keeping management and CLI contracts intact. Omission preserves the current mode, default false. Updates require editVersion. toolSelections maps selected connection IDs to original tool names: null inherits the service policy, [] exposes no tools; omission retains the saved range. Entry ranges can only narrow service-wide policy. Empty service selection exposes nothing; authentication stays with member connections."},
            "credentials oauth-config":{"optional":{"clientId":"string or null","clientSecret":"string, retained mask or null","scopes":"string[]; empty uses server suggestions","callbackPort":"integer 1–65535 or null"},"semantics":"Partial update. Omitted fields retain values; null clears optional fields. Does not start login or switch Token mode; changes invalidate an existing OAuth grant. Secrets use stdin and the system credential store; direct native export is unavailable for managed OAuth parameters."},
            "mcp request":{"required":["method"],"optional":["params"]},
            "call":{"encoding":"tool arguments JSON object, preserved without string coercion","schema":"upstream inputSchema; drafts 4/6/7/2019-09/2020-12, default 2020-12; external retrieval disabled; format is annotation","invalidArgumentsExitCode":2},
            "rpc --stdin":{"required":["method"],"optional":["params"],"semantics":"Legacy RPC envelope preserved; inspect nested results/status as well as process exit"}},
        "command":command_schema(&command)})
}

async fn stdin_json() -> Result<Value> {
    if std::io::stdin().is_terminal() {
        bail!("请通过标准输入管道传入 JSON，并在一条请求后关闭管道");
    }
    let mut input = Vec::new();
    tokio::io::stdin()
        .take(INPUT_LIMIT + 1)
        .read_to_end(&mut input)
        .await
        .context("无法读取标准输入")?;
    if input.len() as u64 > INPUT_LIMIT {
        bail!("标准输入超过 8 MiB");
    }
    let value: Value = serde_json::from_slice(&input)
        .map_err(|_| anyhow::anyhow!("标准输入必须是一个有效 JSON 对象"))?;
    if !value.is_object() {
        bail!("标准输入必须是一个 JSON 对象");
    }
    Ok(value)
}

fn install_skill(agent: &str) -> Result<Value> {
    let agent_label = if agent == "claude" {
        "Claude Code"
    } else {
        agent
    };
    let root = if agent == "claude" {
        config::claude_home()?.join("skills")
    } else if agent == "opencode" {
        config::opencode_home()?.join("skills")
    } else {
        let source = config::default_sources()?
            .into_iter()
            .find(|s| s.agent.label().eq_ignore_ascii_case(agent_label))
            .context("不支持该 Agent")?;
        source
            .path
            .parent()
            .context("Skill 目录无效")?
            .join("skills")
    };
    let destination = root.join("mcplink");
    for path in [&root, &destination, &destination.join("SKILL.md")] {
        if fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
            bail!("Skill 目标为符号链接，请先核对原有安装");
        }
    }
    let file = destination.join("SKILL.md");
    if file.exists() {
        if fs::read(&file).context("无法读取已有 Skill")? == SKILL.as_bytes() {
            return Ok(json!({"agent":agent,"path":destination,"status":"unchanged"}));
        }
        bail!("目标已有不同的 mcplink Skill，请核对后通过原有 Git/资产流程更新");
    }
    fs::create_dir_all(&destination).context("无法建立 Skill 目录")?;
    let mut output = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&file)
        .context("无法创建 Skill；请核对目标是否发生变化")?;
    output
        .write_all(SKILL.as_bytes())
        .context("无法写入 Skill")?;
    output.sync_all().context("无法保存 Skill")?;
    Ok(
        json!({"agent":agent,"path":destination,"status":"installed","reload":"请重新发现 Skill 或开启新的 Agent 会话"}),
    )
}

struct Failure {
    code: &'static str,
    message: String,
    result: Option<Value>,
}
impl Failure {
    fn input(error: anyhow::Error) -> Self {
        Self {
            code: "invalid_input",
            message: error.to_string(),
            result: None,
        }
    }
    fn operation(error: anyhow::Error) -> Self {
        if let Some(failure) = error.downcast_ref::<mcplink_core::invocation::ToolFailure>() {
            return Self {
                code: failure.code.as_str(),
                message: failure.to_string(),
                result: (!failure.details.is_null()).then(|| failure.details.clone()),
            };
        }
        Self {
            code: "operation_failed",
            message: error.to_string(),
            result: None,
        }
    }
}

async fn execute(command: Command, data: PathBuf) -> Result<Value, Failure> {
    let (method, params, projection, check) = match command {
        Command::Schema => return Ok(schema()),
        Command::Keychain { command } => {
            #[cfg(target_os = "macos")]
            return match command {
                KeychainCommand::Preview { helper, operation } => {
                    mcplink_core::keychain_helper::preview(&data, &helper, &operation)
                }
                KeychainCommand::Authorize {
                    helper,
                    preview_hash,
                    confirm: _,
                    operation,
                } => mcplink_core::keychain_helper::authorize(
                    &data,
                    &helper,
                    &preview_hash,
                    &operation,
                ),
                KeychainCommand::MigratePreview { helper, operation } => {
                    mcplink_core::keychain_helper::migration_preview(&data, &helper, &operation)
                }
                KeychainCommand::Migrate {
                    helper,
                    preview_hash,
                    confirm: _,
                    operation,
                } => mcplink_core::keychain_helper::migrate(
                    &data,
                    &helper,
                    &preview_hash,
                    &operation,
                ),
                KeychainCommand::RecoverPreview => {
                    mcplink_core::keychain_helper::recovery_preview(&data)
                }
                KeychainCommand::Recover {
                    preview_hash,
                    confirm: _,
                } => mcplink_core::keychain_helper::recover(&data, &preview_hash),
            }
            .map_err(Failure::operation);
            #[cfg(not(target_os = "macos"))]
            {
                let _ = command;
                return Err(Failure::operation(anyhow::anyhow!(
                    "固定钥匙串助手仅支持 macOS"
                )));
            }
        }
        Command::HttpApi {
            command:
                HttpApiCommand::Import {
                    file,
                    stdin,
                    server,
                    operation,
                    all,
                },
        } => {
            let request = if stdin {
                serde_json::from_value(stdin_json().await.map_err(Failure::input)?)
                    .map_err(|_| Failure::input(anyhow::anyhow!("导入参数格式有误")))?
            } else {
                let file = file.ok_or_else(|| Failure::input(anyhow::anyhow!("请选择本地文档")))?;
                let metadata = fs::metadata(&file)
                    .map_err(|_| Failure::input(anyhow::anyhow!("无法读取导入文件")))?;
                if !metadata.is_file()
                    || metadata.len() > mcplink_core::http_api::import::MAX_DOCUMENT_BYTES as u64
                {
                    return Err(Failure::input(anyhow::anyhow!(
                        "导入需要不超过 4 MiB 的本地文件"
                    )));
                }
                let file = fs::File::open(file)
                    .map_err(|_| Failure::input(anyhow::anyhow!("无法读取导入文件")))?;
                let mut source = String::new();
                let mut bounded = std::io::Read::take(
                    file,
                    mcplink_core::http_api::import::MAX_DOCUMENT_BYTES as u64 + 1,
                );
                std::io::Read::read_to_string(&mut bounded, &mut source)
                    .map_err(|_| Failure::input(anyhow::anyhow!("导入文件需要 UTF-8 JSON/YAML")))?;
                mcplink_core::http_api::import::ImportRequest {
                    source,
                    server_url: server,
                    operations: operation,
                    all,
                    ..Default::default()
                }
            };
            return mcplink_core::http_api::import::preview(request).map_err(Failure::input);
        }
        Command::Skill {
            command: SkillCommand::Show,
        } => return Ok(json!({"name":"mcplink","content":SKILL})),
        Command::Skill {
            command: SkillCommand::Install { agent },
        } => return install_skill(&agent).map_err(Failure::operation),
        Command::Cli { command } => {
            return match command {
                CliCommand::Check { manifest } => {
                    generated::Manifest::read(&manifest).map_err(Failure::operation)?;
                    let manifest = std::path::absolute(manifest)
                        .map_err(|error| Failure::operation(error.into()))?;
                    let client = Client::connect(data).await.map_err(Failure::operation)?;
                    client
                        .call("cli.check", json!({"manifest":manifest}))
                        .await
                        .map_err(Failure::operation)
                }
                CliCommand::Inspect { manifest } => generated::Manifest::read(&manifest)
                    .and_then(|manifest| Ok(serde_json::to_value(manifest)?))
                    .map_err(Failure::operation),
                CliCommand::Generate {
                    id,
                    name,
                    output,
                    tool,
                } => {
                    generated::validate_selection(&name, &tool).map_err(Failure::input)?;
                    let client = Client::connect(data).await.map_err(Failure::operation)?;
                    generated::generate(&client, &id, name, &output, &tool)
                        .await
                        .map_err(Failure::operation)
                }
                CliCommand::Rebind {
                    manifest,
                    connection,
                } => {
                    // Validate locally before starting a backend or reading credentials.
                    generated::Manifest::read(&manifest).map_err(Failure::operation)?;
                    let client = Client::connect(data).await.map_err(Failure::operation)?;
                    generated::rebind(&client, &manifest, &connection)
                        .await
                        .map_err(Failure::operation)
                }
                CliCommand::Run { .. } => unreachable!(),
            };
        }
        Command::Status => ("snapshot", json!({}), None, false),
        Command::Call {
            id,
            tool,
            schema_hash,
            ..
        } => (
            "tools.call",
            json!({"id":id,"tool":tool,"arguments":stdin_json().await.map_err(Failure::input)?,"schemaHash":schema_hash}),
            None,
            true,
        ),
        Command::Sources { command } => match command {
            SourceCommand::List => ("snapshot", json!({}), Some("sources"), false),
            SourceCommand::Add {
                agent,
                path,
                label,
                scope,
                project,
            } => (
                "sources.add",
                json!({"agent":agent,"path":path,"label":label,"scope":scope,"project":project}),
                None,
                false,
            ),
        },
        Command::Connections { command } => match command {
            ConnectionCommand::List => ("snapshot", json!({}), Some("connections"), false),
            ConnectionCommand::ExportConfig {
                agent,
                connection,
                mode,
            } => (
                "connections.export_config",
                json!({"targetAgent":agent,"connectionIds":connection,"mode":mode}),
                None,
                false,
            ),
            ConnectionCommand::Show { id } => ("connections.detail", json!({"id":id}), None, false),
            ConnectionCommand::Import { source, name } => (
                "connections.import",
                json!({"sourceId":source,"name":name}),
                None,
                false,
            ),
            ConnectionCommand::Detach { id, source, name } => (
                "connections.detach",
                json!({"id":id,"sourceId":source,"name":name}),
                None,
                false,
            ),
            ConnectionCommand::Reconnect { id } => {
                ("connections.reconnect", json!({"id":id}), None, false)
            }
            ConnectionCommand::Adopt { source, name } => (
                "connections.adopt_source",
                json!({"sourceId":source,"name":name}),
                None,
                false,
            ),
            ConnectionCommand::Save { .. } => (
                "connections.save",
                stdin_json().await.map_err(Failure::input)?,
                None,
                false,
            ),
            ConnectionCommand::Delete { id, keep_native } => (
                "connections.delete",
                json!({"id":id,"keepNative":keep_native}),
                None,
                false,
            ),
            ConnectionCommand::Probe { id } => ("connections.probe", json!({"id":id}), None, true),
            ConnectionCommand::Tools { id, tool: None } => {
                ("connections.tools", json!({"id":id}), None, true)
            }
            ConnectionCommand::Tools {
                id,
                tool: Some(tool),
            } => ("tools.describe", json!({"id":id,"tool":tool}), None, false),
        },
        Command::Credentials { command } => match command {
            CredentialCommand::OauthConfig { id, .. } => (
                "oauth.configure",
                json!({"id":id,"settings":stdin_json().await.map_err(Failure::input)?}),
                None,
                false,
            ),
            CredentialCommand::Update { id, .. } => {
                let mut value = stdin_json().await.map_err(Failure::input)?;
                value["id"] = json!(id);
                ("credentials.update", value, None, false)
            }
            CredentialCommand::Disconnect { id } => {
                ("credentials.disconnect", json!({"id":id}), None, false)
            }
            CredentialCommand::Login { id } => ("oauth.start", json!({"id":id}), None, false),
        },
        Command::Changes { command } => match command {
            ChangeCommand::Preview {
                connection,
                target,
                mode,
                action,
                replace_shared,
            } => (
                "changes.preview",
                json!({"connectionIds":connection,"targetSourceIds":target,"mode":mode,"action":action,"replaceShared":replace_shared}),
                None,
                false,
            ),
            ChangeCommand::Apply { plan_id } => {
                ("changes.apply", json!({"planId":plan_id}), None, true)
            }
            ChangeCommand::Restore { operation_id } => (
                "changes.restore",
                json!({"operationId":operation_id}),
                None,
                false,
            ),
            ChangeCommand::Reconcile => ("changes.reconcile", json!({}), None, false),
            ChangeCommand::History { before } => {
                ("changes.history", json!({"before":before}), None, false)
            }
        },
        Command::Gateway { command } => match command {
            GatewayCommand::Refresh { connection } => {
                ("gateway.refresh", json!({"id":connection}), None, false)
            }
            GatewayCommand::List => ("gateway.list", json!({}), None, false),
            GatewayCommand::Save { .. } => (
                "gateway.save",
                stdin_json().await.map_err(Failure::input)?,
                None,
                false,
            ),
            GatewayCommand::Status => ("gateway.status", json!({}), None, false),
            GatewayCommand::Pause => ("gateway.pause", json!({}), None, false),
            GatewayCommand::Resume => ("gateway.resume", json!({}), None, false),
            GatewayCommand::Stop => ("gateway.stop", json!({}), None, false),
        },
        Command::Mcp { command } => match command {
            McpCommand::Describe { id } => ("mcp.describe", json!({"id":id}), None, false),
            McpCommand::Request { id, .. } => (
                "mcp.request",
                json!({"id":id,"request":stdin_json().await.map_err(Failure::input)?}),
                None,
                true,
            ),
        },
        Command::Rpc {
            stdin,
            method,
            params,
        } => {
            let (method, params) = if stdin {
                let value = stdin_json().await.map_err(Failure::input)?;
                (
                    value["method"]
                        .as_str()
                        .context("缺少操作名称")
                        .map_err(Failure::input)?
                        .to_owned(),
                    value.get("params").cloned().unwrap_or_else(|| json!({})),
                )
            } else {
                (
                    method.context("缺少操作名称").map_err(Failure::input)?,
                    serde_json::from_str(&params)
                        .map_err(|_| Failure::input(anyhow::anyhow!("请求参数必须是有效 JSON")))?,
                )
            };
            return call(&data, &method, params)
                .await
                .map_err(Failure::operation);
        }
        Command::Daemon { .. } | Command::Bridge { .. } => unreachable!(),
    };
    if method == "credentials.update" && params["value"].as_str().is_none_or(str::is_empty) {
        return Err(Failure::input(anyhow::anyhow!(
            "凭据 value 必须是非空字符串"
        )));
    }
    let value = call(&data, method, params)
        .await
        .map_err(Failure::operation)?;
    if check {
        let failure = match method {
            "changes.apply"
                if value["results"]
                    .as_array()
                    .is_none_or(|r| r.iter().any(|r| r["status"] != "applied")) =>
            {
                Some((
                    "partial_failure",
                    "部分或全部目标未应用，请核对逐目标结果；不要自动重放",
                ))
            }
            "connections.probe" | "connections.tools"
                if value["connection"]["status"] != "ready"
                    && !(method == "connections.tools"
                        && value["connection"]["transport"] == "http-api"
                        && value["verification"]["configuration"] == "valid") =>
            {
                Some(("connection_unready", "连接尚未就绪，请核对认证及连接状态"))
            }
            "mcp.request" if value.get("rpcError").is_some() || value["isError"] == true => Some((
                "upstream_failed",
                "上游请求失败，执行结果需核对；不要自动重试",
            )),
            "tools.call"
                if value["output"].get("rpcError").is_some()
                    || value["output"]["isError"] == true =>
            {
                Some((
                    "upstream_failed",
                    "上游工具返回失败，执行结果需核对；不要自动重试",
                ))
            }
            _ => None,
        };
        if let Some((code, message)) = failure {
            return Err(Failure {
                code,
                message: message.into(),
                result: Some(value),
            });
        }
    }
    Ok(projection.map(|key| value[key].clone()).unwrap_or(value))
}

async fn call(data: &std::path::Path, method: &str, params: Value) -> Result<Value> {
    if !params.is_object() {
        bail!("请求参数必须是 JSON 对象");
    }
    if method == "gateway.stop" {
        return Client::stop_existing(data).await;
    }
    Client::connect(data.to_owned())
        .await?
        .call(method, params)
        .await
}

async fn generated_run(
    data: PathBuf,
    path: PathBuf,
    args: Vec<OsString>,
) -> Result<Option<Value>, Failure> {
    let manifest = generated::Manifest::read(&path).map_err(Failure::operation)?;
    let (tool, arguments) = match manifest.parse(args).map_err(Failure::input)? {
        generated::Parsed::Help(help) => {
            println!("{help}");
            return Ok(None);
        }
        generated::Parsed::Call { tool, arguments } => (tool, arguments),
    };
    let arguments = match arguments {
        Some(value) => value,
        None => stdin_json().await.map_err(Failure::input)?,
    };
    if serde_json::to_vec(&arguments)
        .map_err(|_| Failure::input(anyhow::anyhow!("参数无法编码")))?
        .len() as u64
        > INPUT_LIMIT
    {
        return Err(Failure::input(anyhow::anyhow!("参数超过 8 MiB")));
    }
    let client = Client::connect(data).await.map_err(Failure::operation)?;
    let value = generated::invoke(&client, &manifest, &tool, arguments)
        .await
        .map_err(Failure::operation)?;
    if value["output"].get("rpcError").is_some() || value["output"]["isError"] == true {
        return Err(Failure {
            code: "upstream_failed",
            message: "上游工具返回失败，执行结果需核对；不要自动重试".into(),
            result: Some(value),
        });
    }
    Ok(Some(value))
}

fn print_result(result: Result<Option<Value>, Failure>) -> i32 {
    match result {
        Ok(Some(value)) => {
            println!("{}", json!({"ok":value}));
            0
        }
        Ok(None) => 0,
        Err(failure) => {
            let mut response = json!({"error":{"code":failure.code,"message":failure.message}});
            if let Some(result) = failure.result {
                response["result"] = result;
            }
            println!("{response}");
            if matches!(failure.code, "invalid_input" | "invalid_tool_arguments") {
                2
            } else {
                1
            }
        }
    }
}

fn bridge_invocation(arguments: &[OsString]) -> bool {
    let mut words = arguments.iter().skip(1);
    while let Some(word) = words.next() {
        if word == "--data-dir" {
            words.next();
        } else if !word.to_string_lossy().starts_with('-') {
            return word == "bridge";
        }
    }
    false
}

fn early_error(bridge: bool, code: &str, message: &str) {
    if bridge {
        eprintln!("{message}");
    } else {
        println!("{}", json!({"error":{"code":code,"message":message}}));
    }
}

pub async fn run() -> i32 {
    let arguments: Vec<_> = std::env::args_os().collect();
    let bridge = bridge_invocation(&arguments);
    let args = match Args::try_parse_from(arguments) {
        Ok(args) => args,
        Err(error)
            if matches!(
                error.kind(),
                clap::error::ErrorKind::DisplayHelp | clap::error::ErrorKind::DisplayVersion
            ) =>
        {
            if bridge {
                eprint!("{error}");
            } else {
                print!("{error}");
            }
            return 0;
        }
        Err(_) => {
            early_error(
                bridge,
                "invalid_arguments",
                "命令参数无效，请运行 mcplink --help 或 mcplink schema",
            );
            return 2;
        }
    };
    let bridge = matches!(args.command, Command::Bridge { .. });
    if (args.no_auth_ui
        || matches!(
            args.command,
            Command::Bridge { .. } | Command::Daemon { .. }
        ))
        && let Err(error) = mcplink_core::vault::disable_interaction()
    {
        early_error(bridge, "operation_failed", &error.to_string());
        return 1;
    }
    // Offline discovery and Skill installation must work without Keychain or a daemon.
    let data = match args.data_dir.map(Ok).unwrap_or_else(runtime::data_dir) {
        Ok(path) => path,
        Err(error) => {
            early_error(bridge, "operation_failed", &error.to_string());
            return 1;
        }
    };
    let result = match args.command {
        Command::Daemon { port } => runtime::daemon(data, port).await,
        Command::Bridge { connection } => crate::bridge(data, connection).await,
        Command::Cli {
            command:
                CliCommand::Run {
                    manifest,
                    arguments,
                },
        } => {
            return print_result(generated_run(data, manifest, arguments).await);
        }
        command => {
            return print_result(execute(command, data).await.map(Some));
        }
    };
    match result {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("{error}");
            1
        }
    }
}

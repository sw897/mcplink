//! Native MCP serializers. Mutations use the shared preview/apply/restore transaction.
use crate::{
    config, json_config,
    model::{Agent, Definition, Source, digest},
};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

pub fn directory(agent: &Agent) -> Result<PathBuf> {
    let home = config::user_home()?;
    if *agent == Agent::Antigravity {
        return Ok(home.join(".gemini/config"));
    }
    if *agent == Agent::Pi {
        let root = std::env::var("PI_CODING_AGENT_DIR")
            .ok()
            .filter(|value| !value.is_empty());
        return Ok(match root {
            Some(value) if value == "~" => home,
            Some(value) if value.starts_with("~/") || value.starts_with("~\\") => {
                home.join(&value[2..])
            }
            Some(value) => {
                let path = PathBuf::from(value);
                if !path.is_absolute() {
                    bail!("PI_CODING_AGENT_DIR 需要完整目录路径或 ~/ 路径");
                }
                path
            }
            None => home.join(".pi/agent"),
        });
    }
    if matches!(agent, Agent::Workbuddy | Agent::Qwenwork) {
        return Ok(home.join(if *agent == Agent::Qwenwork {
            ".qwenworkcn"
        } else {
            ".workbuddy"
        }));
    }
    let (variable, folder) = match agent {
        Agent::Zcode => ("ZCODE_HOME", ".zcode"),
        Agent::Deepseek => ("DSH_HOME", ".dsh"),
        Agent::Openclaw => ("OPENCLAW_STATE_DIR", ".openclaw"),
        Agent::Kimicode => ("KIMI_CODE_HOME", ".kimi-code"),
        _ => bail!("客户端未适配"),
    };
    Ok(config::absolute_env(variable).unwrap_or_else(|| home.join(folder)))
}

fn source(
    agent: Agent,
    path: PathBuf,
    label: &str,
    project: Option<PathBuf>,
    read_only: bool,
) -> Source {
    #[cfg(windows)]
    let path = PathBuf::from(path.to_string_lossy().replace('/', "\\"));
    let identity = |path: &Path| {
        format!(
            "native:{}:{}",
            serde_json::to_value(&agent).unwrap().as_str().unwrap(),
            digest(path.to_string_lossy().as_bytes())
        )
    };
    let legacy = identity(&path);
    let path = config::source_path(&path).unwrap_or(path);
    let read_only = read_only
        || (agent == Agent::Deepseek
            && path
                .file_name()
                .is_some_and(|name| config::same_path(Path::new(name), Path::new("cordis.yml"))));
    let id = identity(&path);
    let legacy_ids = if id == legacy {
        Vec::new()
    } else {
        vec![legacy]
    };
    Source {
        id,
        agent,
        label: label.into(),
        path,
        scope: Some(if project.is_some() { "project" } else { "user" }.into()),
        project,
        read_only,
        plugin_root: None,
        discovery_error: None,
        legacy_ids,
    }
}

pub fn default_path(agent: &Agent) -> Result<PathBuf> {
    let root = directory(agent)?;
    Ok(match agent {
        Agent::Antigravity => root.join("mcp_config.json"),
        Agent::Zcode => root.join("cli").join("config.json"),
        Agent::Deepseek => root.join("profiles/desktop/cordis.patch.yml"),
        Agent::Openclaw => config::absolute_env("OPENCLAW_CONFIG_PATH")
            .unwrap_or_else(|| root.join("openclaw.json")),
        Agent::Kimicode | Agent::Workbuddy | Agent::Qwenwork | Agent::Pi => root.join("mcp.json"),
        _ => unreachable!(),
    })
}

pub fn qwen_user_data_directory() -> Result<PathBuf> {
    let home = config::user_home()?;
    let isolated = config::absolute_env("MCPLINK_HOME").is_some();
    let root = if cfg!(target_os = "macos") {
        home.join("Library/Application Support")
    } else if cfg!(windows) {
        if isolated {
            home.join("AppData/Roaming")
        } else {
            config::absolute_env("APPDATA").unwrap_or_else(|| home.join("AppData/Roaming"))
        }
    } else {
        config::absolute_env("XDG_CONFIG_HOME")
            .filter(|path| !isolated || path.starts_with(&home))
            .unwrap_or_else(|| home.join(".config"))
    };
    Ok(root.join("QwenWorkCN"))
}

pub fn qwen_storage_error() -> Result<Option<String>> {
    let unsupported = || {
        Some("千问办公检测到身份隔离或迁移存储，请使用客户端导入（connections export-config），不能写旧 JSON".into())
    };
    let profile = qwen_user_data_directory()?;
    for root in [profile.clone(), directory(&Agent::Qwenwork)?] {
        for marker in [
            "data/.local-identity-format.json",
            "data/agents.identity-v2.db",
            "identity-transition",
            "identity-claim",
            "identities",
        ] {
            match std::fs::symlink_metadata(root.join(marker)) {
                Ok(_) => return Ok(unsupported()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Ok(Some("无法核对千问办公存储模式，请使用客户端导入".into())),
            }
        }
    }
    // The shared database already has identity tables in 2.0.0. Only inspect
    // whether they contain records; never read definitions, credentials or IDs.
    let database = profile.join("data/agents.db");
    match std::fs::symlink_metadata(&database) {
        Ok(metadata) if !metadata.is_file() || metadata.is_symlink() => {
            return Ok(unsupported());
        }
        Ok(_) => {
            let check = || -> Result<bool> {
                let db = rusqlite::Connection::open_with_flags(
                    &database,
                    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
                )?;
                db.busy_timeout(std::time::Duration::from_millis(100))?;
                for table in [
                    "identity_connector_heads",
                    "identity_connector_records",
                    "identity_connector_preferences",
                ] {
                    let exists: bool = db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                        [table],
                        |row| row.get(0),
                    )?;
                    if exists
                        && db.query_row(
                            &format!("SELECT EXISTS(SELECT 1 FROM {table} LIMIT 1)"),
                            [],
                            |row| row.get::<_, bool>(0),
                        )?
                    {
                        return Ok(true);
                    }
                }
                Ok(false)
            };
            match check() {
                Ok(true) => return Ok(unsupported()),
                Ok(false) => {}
                Err(_) => return Ok(Some("无法核对千问办公存储模式，请使用客户端导入".into())),
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Ok(Some("无法核对千问办公存储模式，请使用客户端导入".into())),
    }
    Ok(None)
}

pub fn assert_qwen_storage() -> Result<()> {
    if let Some(error) = qwen_storage_error()? {
        bail!("{error}");
    }
    Ok(())
}

pub fn assert_qwen_source(source: &Source) -> Result<()> {
    assert_qwen_storage()?;
    let expected = default_path(&Agent::Qwenwork)?;
    if source.project.is_some()
        || !config::same_path(
            &config::source_path(&source.path)?,
            &config::source_path(&expected)?,
        )
    {
        bail!("千问办公仅适配当前用户 .qwenworkcn/mcp.json，请勿选择 SDK、身份存储或其他配置路径")
    }
    Ok(())
}

pub fn default_sources() -> Result<Vec<Source>> {
    let mut result = Vec::new();
    for agent in [
        Agent::Zcode,
        Agent::Openclaw,
        Agent::Kimicode,
        Agent::Workbuddy,
        Agent::Qwenwork,
        Agent::Antigravity,
        Agent::Pi,
    ] {
        result.push(source(
            agent.clone(),
            default_path(&agent)?,
            if agent == Agent::Antigravity {
                "用户 MCP · Desktop / CLI"
            } else {
                "用户 MCP"
            },
            None,
            false,
        ));
    }
    let root = directory(&Agent::Deepseek)?;
    for profile in ["desktop", "web", "headless", "acp"] {
        let path = root.join("profiles").join(profile).join("cordis.patch.yml");
        if matches!(profile, "desktop" | "web") || path.is_file() {
            result.push(source(
                Agent::Deepseek,
                path,
                &format!("{profile} profile MCP"),
                None,
                false,
            ));
        }
        let base = root.join("profiles").join(profile).join("cordis.yml");
        if base.is_file() {
            result.push(source(
                Agent::Deepseek,
                base,
                &format!("{profile} 基础组合（只读）"),
                None,
                true,
            ));
        }
    }
    let fallback = config::user_home()?.join(".agents/mcp.json");
    if fallback.is_file() && !native_has_servers(&default_path(&Agent::Zcode)?)? {
        result.push(source(
            Agent::Zcode,
            fallback,
            ".agents 回退 MCP（只读）",
            None,
            true,
        ));
    }
    Ok(result)
}

fn native_has_servers(path: &Path) -> Result<bool> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Ok(true),
    };
    if text.len() > 4 * 1024 * 1024 {
        return Ok(true);
    }
    Ok(json_config::parse(&text, true)
        .and_then(|v| json_config::table(&v, &["mcp".into(), "servers".into()]))
        .map(|v| !v.as_object().unwrap().is_empty())
        .unwrap_or(true))
}

pub fn source_from_params(agent: Agent, params: &Value, sources: &[Source]) -> Result<Source> {
    if agent == Agent::Qwenwork {
        assert_qwen_storage()?;
    }
    let scope = params["scope"].as_str().unwrap_or("user");
    if !matches!(scope, "user" | "project") {
        bail!("此客户端支持 user 或 project 来源")
    }
    let project = params["project"]
        .as_str()
        .map(PathBuf::from)
        .map(|path| {
            if !path.is_absolute() || !path.is_dir() {
                bail!("请选择已存在的完整项目目录")
            }
            config::canonical_path(&path)
        })
        .transpose()?;
    if (scope == "project") != project.is_some()
        || (project.is_some()
            && !matches!(
                agent,
                Agent::Zcode | Agent::Kimicode | Agent::Workbuddy | Agent::Pi
            ))
    {
        bail!("仅 ZCode、Kimi Code、WorkBuddy 和 Pi Agent 支持显式项目来源，且需要项目目录")
    }
    let default = if let Some(root) = &project {
        root.join(match agent {
            Agent::Zcode => ".zcode/config.json",
            Agent::Workbuddy => ".workbuddy/mcp.json",
            Agent::Pi => ".pi/mcp.json",
            _ => ".kimi-code/mcp.json",
        })
    } else {
        default_path(&agent)?
    };
    let expected = default.clone();
    let path = params["path"]
        .as_str()
        .map(PathBuf::from)
        .unwrap_or(default);
    if !path.is_absolute() {
        bail!("请选择完整的原生配置文件路径")
    }
    let path = config::source_path(&path)?;
    if agent == Agent::Antigravity && path != config::source_path(&expected)? {
        bail!("Antigravity 仅管理 Desktop 和 CLI 共享的用户 mcp_config.json")
    }
    if agent == Agent::Qwenwork && path != config::source_path(&expected)? {
        bail!("千问办公仅适配当前用户 .qwenworkcn/mcp.json，请勿选择 SDK、身份存储或其他配置路径")
    }
    if project.is_some() && path != config::source_path(&expected)? {
        bail!("项目配置路径与所选项目不符")
    }
    if let Some(existing) = sources.iter().find(|s| s.path == path)
        && (existing.agent != agent || existing.read_only || existing.project == project)
    {
        return Ok(existing.clone());
    }
    let value = source(
        agent,
        path,
        params["label"].as_str().unwrap_or("显式 MCP 来源"),
        project,
        false,
    );
    config::read(&value)?;
    Ok(value)
}

fn table_path(source: &Source) -> Vec<String> {
    if source.agent == Agent::Openclaw
        || (source.agent == Agent::Zcode
            && source
                .path
                .file_name()
                .is_none_or(|name| name != "mcp.json"))
    {
        vec!["mcp".into(), "servers".into()]
    } else {
        vec!["mcpServers".into()]
    }
}

pub fn parse(source: &Source, text: &str) -> Result<Value> {
    if source.agent == Agent::Pi {
        return crate::pi_config::parse(text);
    }
    if source.agent == Agent::Qwenwork {
        assert_qwen_source(source)?;
    }
    if source.agent == Agent::Deepseek {
        return crate::dsh_config::parse(text);
    }
    let value = if source.agent == Agent::Openclaw {
        json_config::parse_json5(text)?
    } else {
        json_config::parse(
            text,
            !matches!(
                source.agent,
                Agent::Qwenwork | Agent::Workbuddy | Agent::Antigravity
            ),
        )?
    };
    if value.get("$include").is_some() || value.pointer("/mcp/$include").is_some() {
        bail!("MCP 来源使用外部包含，请显式登记实际配置文件")
    }
    if source.agent == Agent::Qwenwork {
        let servers = json_config::table(&value, &table_path(source))?;
        if let Some(cli) = value.get("cliConnectors") {
            let cli = cli.as_object().context("千问办公 cliConnectors 需要映射")?;
            if cli.keys().any(|name| servers.get(name).is_some()) {
                bail!("千问办公 MCP 与 CLI 连接器存在同名条目，请先在客户端处理冲突")
            }
        }
    }
    Ok(json!({"mcp_servers":json_config::table(&value,&table_path(source))?}))
}

pub fn render(source: &Source, text: &str, name: &str, value: Option<&Value>) -> Result<String> {
    if source.agent == Agent::Pi {
        return crate::pi_config::render(text, name, value);
    }
    if source.agent == Agent::Qwenwork {
        assert_qwen_source(source)?;
        if value.is_some()
            && !text.trim().is_empty()
            && json_config::parse(text, false)?
                .get("cliConnectors")
                .is_some_and(|cli| cli.get(name).is_some())
        {
            bail!("千问办公已有同名 CLI 连接器，请使用其他服务名称")
        }
    }
    if source.agent == Agent::Openclaw && name == "__proto__" {
        bail!("OpenClaw 保留此服务名称")
    }
    if source.agent == Agent::Deepseek {
        return crate::dsh_config::render(text, name, value);
    }
    parse(source, text)?;
    if source.agent == Agent::Zcode
        && source.path == default_path(&Agent::Zcode)?
        && value.is_some()
        && !native_has_servers(&source.path)?
    {
        let fallback = config::user_home()?.join(".agents/mcp.json");
        if fallback.is_file() {
            let raw = json_config::parse(
                &std::fs::read_to_string(fallback).context("ZCode 回退配置无法读取")?,
                true,
            )?;
            if !json_config::table(&raw, &["mcpServers".into()])?
                .as_object()
                .unwrap()
                .is_empty()
            {
                bail!("请先在 ZCode 将非空 .agents 回退配置合并到原生配置，避免新入口遮蔽现有服务")
            }
        }
    }
    if source.agent == Agent::Openclaw {
        json_config::render_json5(text, &table_path(source), name, value)
    } else {
        json_config::render(
            text,
            !matches!(
                source.agent,
                Agent::Qwenwork | Agent::Workbuddy | Agent::Antigravity
            ),
            &table_path(source),
            name,
            value,
        )
    }
}

// Native servers (including credential-bearing remote entries) stay client-owned.
pub fn antigravity_target(raw: &Value) -> Option<&str> {
    let executable = Path::new(raw["command"].as_str()?).file_name()?.to_str()?;
    let args = raw["args"].as_array()?;
    if !matches!(executable, "mcplink" | "mcplink.exe") || !args.iter().any(|arg| arg == "bridge") {
        return None;
    }
    let index = args.iter().position(|arg| arg == "--connection")?;
    args.get(index + 1)?.as_str()
}

pub fn normalize(raw: &Value, agent: &Agent, project: Option<&Path>) -> Result<Definition> {
    if *agent == Agent::Pi {
        return crate::pi_config::normalize(raw, project);
    }
    let fields = raw.as_object().context("MCP 服务需要映射")?;
    if *agent == Agent::Antigravity {
        if antigravity_target(raw).is_none()
            || fields
                .keys()
                .any(|key| !matches!(key.as_str(), "command" | "args" | "env" | "disabled"))
        {
            bail!("仅可关联标准 mcplink Bridge，其他服务及工具策略请在 Antigravity 中维护")
        }
        let mut def: Definition = serde_json::from_value(raw.clone())
            .map_err(|_| anyhow::anyhow!("Antigravity Bridge 参数无效"))?;
        def.enabled = match raw.get("disabled") {
            Some(value) => !value.as_bool().context("Antigravity disabled 需要布尔值")?,
            None => true,
        };
        def.original = raw.clone();
        def.original_agent = Some(agent.clone());
        return Ok(def);
    }
    let allowed = match agent {
        Agent::Qwenwork => vec![
            "type", "command", "args", "env", "url", "headers", "enabled",
        ],
        Agent::Workbuddy => vec![
            "type", "command", "args", "env", "cwd", "url", "headers", "timeout",
        ],
        Agent::Zcode => vec![
            "type", "command", "args", "env", "cwd", "url", "headers", "enable",
        ],
        Agent::Openclaw => vec![
            "command",
            "args",
            "env",
            "cwd",
            "url",
            "headers",
            "transport",
            "enabled",
            "connectionTimeoutMs",
            "requestTimeoutMs",
            "toolFilter",
        ],
        Agent::Kimicode => vec![
            "command",
            "args",
            "env",
            "cwd",
            "url",
            "headers",
            "transport",
            "enabled",
            "bearerTokenEnvVar",
            "startupTimeoutMs",
            "toolTimeoutMs",
            "enabledTools",
            "disabledTools",
            "environment_id",
        ],
        Agent::Deepseek => vec![
            "command",
            "args",
            "env",
            "cwd",
            "url",
            "headers",
            "transport",
            "enabled",
            "startupTimeoutMs",
            "toolCallTimeoutMs",
        ],
        _ => bail!("客户端未适配"),
    };
    if fields.keys().any(|key| !allowed.contains(&key.as_str())) {
        bail!("原生执行选项尚不能等价托管，请保留原生配置或显式建立共享连接")
    }
    for key in [
        "command",
        "url",
        "type",
        "transport",
        "cwd",
        "environment_id",
        "bearerTokenEnvVar",
    ] {
        if raw.get(key).is_some_and(|value| !value.is_string()) {
            bail!("原生 MCP 字符串字段类型无效")
        }
    }
    for key in ["enabledTools", "disabledTools"] {
        if raw.get(key).is_some_and(|value| {
            !value
                .as_array()
                .is_some_and(|items| items.iter().all(Value::is_string))
        }) {
            bail!("原生工具过滤需要字符串数组")
        }
    }
    if let Some(variable) = raw["bearerTokenEnvVar"].as_str()
        && !config::valid_env_name(variable)
    {
        bail!("凭据环境变量名称无效")
    }
    if raw["environment_id"].as_str().is_some_and(|v| v != "local") {
        bail!("远程运行环境不能作为本机 MCP 执行")
    }
    let mut value = raw.clone();
    let map = value.as_object_mut().unwrap();
    let transport = raw["transport"].as_str().or_else(|| raw["type"].as_str());
    let transport = transport.map(|v| {
        if *agent == Agent::Workbuddy && v == "streamableHttp" {
            "streamable-http"
        } else {
            v
        }
    });
    if transport.is_some_and(|v| !matches!(v, "stdio" | "http" | "streamable-http"))
        || (transport == Some("stdio") && raw.get("url").is_some())
        || (transport.is_some_and(|v| v != "stdio") && raw.get("command").is_some())
    {
        bail!("此 MCP 传输不能等价托管，请使用 stdio 或 Streamable HTTP")
    }
    map.remove("type");
    map.remove("transport");
    map.remove("environment_id");
    let enabled = raw.get(if *agent == Agent::Zcode {
        "enable"
    } else {
        "enabled"
    });
    if enabled.is_some_and(|v| !v.is_boolean()) {
        bail!("MCP 启用状态需要布尔值")
    }
    map.remove("enable");
    map.insert(
        "enabled".into(),
        json!(enabled.and_then(Value::as_bool).unwrap_or(true)),
    );
    if *agent == Agent::Workbuddy
        && let Some(value) = map.remove("timeout")
    {
        let millis = value.as_u64().context("WorkBuddy 超时需要正整数")?;
        let seconds = if millis > 0 && millis < 1000 {
            millis
        } else if millis > 0 && millis % 1000 == 0 {
            millis / 1000
        } else {
            bail!("毫秒连接超时不能等价转换为托管秒数，请显式建立共享连接")
        };
        map.insert("startup_timeout_sec".into(), json!(seconds));
        map.insert("tool_timeout_sec".into(), json!(seconds));
    }
    for (native, canonical) in [
        ("connectionTimeoutMs", "startup_timeout_sec"),
        ("startupTimeoutMs", "startup_timeout_sec"),
        ("requestTimeoutMs", "tool_timeout_sec"),
        ("toolTimeoutMs", "tool_timeout_sec"),
        ("toolCallTimeoutMs", "tool_timeout_sec"),
    ] {
        if let Some(value) = map.remove(native) {
            let millis = value.as_u64().context("原生超时需要正整数毫秒")?;
            if millis == 0
                || millis % 1000 != 0
                || (*agent == Agent::Kimicode && millis > 2_147_483_647)
            {
                bail!("毫秒超时不能等价转换为托管秒数，请显式建立共享连接")
            }
            map.insert(canonical.into(), json!(millis / 1000));
        }
    }
    if let Some(v) = map.remove("enabledTools") {
        map.insert("enabled_tools".into(), v);
    }
    if let Some(v) = map.remove("disabledTools") {
        map.insert("disabled_tools".into(), v);
    }
    if let Some(v) = map.remove("toolFilter") {
        let filter = v.as_object().context("toolFilter 需要映射")?;
        if filter
            .keys()
            .any(|key| !matches!(key.as_str(), "include" | "exclude"))
        {
            bail!("未知的原生工具过滤选项")
        }
        if filter.values().any(|value| {
            !value
                .as_array()
                .is_some_and(|items| items.iter().all(Value::is_string))
        }) {
            bail!("原生工具过滤需要字符串数组")
        }
        if let Some(v) = filter.get("include") {
            map.insert("enabled_tools".into(), v.clone());
        }
        if let Some(v) = filter.get("exclude") {
            map.insert("disabled_tools".into(), v.clone());
        }
    }
    if let Some(v) = map.remove("bearerTokenEnvVar") {
        map.insert("bearer_token_env_var".into(), v);
    }
    if value.to_string().contains("${") || value.to_string().contains("{env:") {
        bail!("原生变量或凭据模板请在原客户端维护，或配置托管凭据后使用共享接入")
    }
    let mut def = config::normalize(&value, Agent::Codex)?;
    if def
        .cwd
        .as_deref()
        .is_some_and(|cwd| !Path::new(cwd).is_absolute())
        && project.is_none()
    {
        bail!("相对工作目录需要显式项目来源")
    }
    def.original = raw.clone();
    def.original_agent = Some(agent.clone());
    def.origin_project = project.map(Path::to_path_buf);
    Ok(def)
}

pub fn native(def: &Definition, source: &Source) -> Result<Value> {
    if source.agent == Agent::Pi {
        return crate::pi_config::native(def, source);
    }
    if source.agent == Agent::Qwenwork {
        assert_qwen_source(source)?;
        let mut portable = def.clone();
        portable.enabled = true;
        let mut value = crate::client_import::entry(&portable, &Agent::Qwenwork)?;
        value["enabled"] = json!(def.enabled);
        return Ok(value);
    }
    if def.command.is_some()
        && def
            .origin_project
            .as_ref()
            .is_some_and(|project| source.project.as_ref() != Some(project))
    {
        bail!("项目命令不能直接迁移到其他运行目录，请使用共享代理")
    }
    let mut value = json!({});
    if let Some(command) = &def.command {
        value["command"] = json!(command);
        value["args"] = json!(def.args);
        if !def.env.is_empty() {
            value["env"] = json!(def.env);
        }
        if let Some(cwd) = &def.cwd {
            value["cwd"] = json!(cwd);
        }
    } else {
        value["url"] = json!(def.url);
        let mut headers = BTreeMap::new();
        for (name, header) in &def.headers {
            if source.agent == Agent::Kimicode
                && let Some(variable) = config::bearer_reference(name, header)
            {
                value["bearerTokenEnvVar"] = json!(variable);
            } else {
                headers.insert(name, header);
            }
        }
        if !headers.is_empty() {
            value["headers"] = json!(headers);
        }
    }
    if value.to_string().contains("${") {
        bail!("托管变量不能直接写入此客户端，请使用共享代理")
    }
    if source.agent == Agent::Antigravity {
        if antigravity_target(&value).is_none() {
            bail!("Antigravity 仅支持共享接入")
        }
        value["disabled"] = json!(!def.enabled);
        return Ok(value);
    }
    if source.agent == Agent::Workbuddy {
        value["type"] = json!(if def.url.is_some() {
            "streamableHttp"
        } else {
            "stdio"
        });
        if let Some(seconds) = def.startup_timeout {
            let millis = seconds
                .checked_mul(1000)
                .filter(|v| *v > 0)
                .context("连接超时超出范围")?;
            value["timeout"] = json!(millis);
        }
        return Ok(value);
    }
    if source.agent == Agent::Zcode {
        value["type"] = json!(if def.url.is_some() { "http" } else { "stdio" });
        value["enable"] = json!(def.enabled);
    } else {
        value["enabled"] = json!(def.enabled);
        if source.agent != Agent::Kimicode {
            value["transport"] = json!(if def.url.is_some() {
                "streamable-http"
            } else {
                "stdio"
            });
        }
    }
    for (timeout, key) in [
        (
            def.startup_timeout,
            if source.agent == Agent::Openclaw {
                "connectionTimeoutMs"
            } else {
                "startupTimeoutMs"
            },
        ),
        (
            def.timeout,
            if source.agent == Agent::Openclaw {
                "requestTimeoutMs"
            } else if source.agent == Agent::Kimicode {
                "toolTimeoutMs"
            } else {
                "toolCallTimeoutMs"
            },
        ),
    ] {
        if let Some(seconds) = timeout {
            let millis = seconds.checked_mul(1000).context("超时过大")?;
            if millis == 0 || (source.agent == Agent::Kimicode && millis > 2_147_483_647) {
                bail!("超时超出客户端范围")
            }
            value[key] = json!(millis);
        }
    }
    if source.agent == Agent::Kimicode {
        if def.include_specified || !def.include_tools.is_empty() {
            value["enabledTools"] = json!(def.include_tools);
        }
        if !def.exclude_tools.is_empty() {
            value["disabledTools"] = json!(def.exclude_tools);
        }
    } else if source.agent == Agent::Openclaw {
        if def.include_specified || !def.include_tools.is_empty() {
            value["toolFilter"]["include"] = json!(def.include_tools);
        }
        if !def.exclude_tools.is_empty() {
            value["toolFilter"]["exclude"] = json!(def.exclude_tools);
        }
    }
    Ok(value)
}

pub fn set_enabled(value: &mut Value, agent: &Agent, enabled: bool) -> Result<()> {
    if *agent == Agent::Antigravity {
        value["disabled"] = json!(!enabled);
        return Ok(());
    }
    if *agent == Agent::Workbuddy {
        bail!("WorkBuddy 启停请在原客户端维护；此处可预览移除配置")
    }
    value.as_object_mut().context("MCP 服务需要映射")?.insert(
        if *agent == Agent::Zcode {
            "enable"
        } else {
            "enabled"
        }
        .into(),
        json!(enabled),
    );
    Ok(())
}

pub fn check_import(source: &Source, _raw: &Value) -> Result<()> {
    if source.agent == Agent::Kimicode
        && let Ok(text) = std::fs::read_to_string(directory(&Agent::Kimicode)?.join("config.toml"))
    {
        let value: toml::Value =
            toml::from_str(&text).map_err(|_| anyhow::anyhow!("Kimi Code 配置无法解析"))?;
        if value.get("mcp").is_some() {
            bail!("Kimi Code 全局 MCP 选项请在原客户端维护；可显式建立托管连接避免改变语义")
        }
    }
    Ok(())
}

/// Only fill the add-service form. Do not resolve variables, launch a command,
/// inherit client permissions, or persist anything from a pasted configuration.
pub fn parse_input(text: &str) -> Result<Value> {
    let text = text.trim();
    if text.len() > 64 * 1024 {
        bail!("请只粘贴一个服务的配置，最多 64 KiB");
    }
    let document: Value = if text.starts_with('{') {
        json_config::parse(text, false)?
    } else if text.starts_with("https://") || text.starts_with("http://") {
        json!({"url":text})
    } else {
        toml::from_str(text)
            .map_err(|_| anyhow::anyhow!("请粘贴服务地址或有效的 JSON、TOML 配置"))?
    };
    let root = document.as_object().context("需要服务配置对象")?;
    let (title, entry) =
        if let Some(table) = root.get("mcp_servers").or_else(|| root.get("mcpServers")) {
            let items = table.as_object().context("需要服务配置表")?;
            if root.len() != 1 || items.len() != 1 {
                bail!("请只粘贴一个服务，不要包含其他配置");
            }
            let (key, value) = items.iter().next().context("缺少服务")?;
            (key.as_str(), value.as_object().context("需要服务配置对象")?)
        } else {
            ("", root)
        };
    let local = entry.contains_key("command");
    let kind = entry.get("type").map(|value| value.as_str().unwrap_or(""));
    if entry.keys().any(|key| match key.as_str() {
        "type" => false,
        "command" | "args" => !local,
        "url" | "serverUrl" => local,
        _ => true,
    }) || (entry.contains_key("url") && entry.contains_key("serverUrl"))
        || !matches!(
            (local, kind),
            (_, None) | (true, Some("stdio")) | (false, Some("http" | "streamable-http"))
        )
    {
        bail!(
            "仅支持基本地址或命令配置。含认证、环境变量或工具策略的条目请在原客户端管理或手动核对。"
        );
    }
    if local {
        let command = entry["command"].as_str().context("启动命令应为字符串")?;
        let args: Vec<String> =
            serde_json::from_value(entry.get("args").cloned().unwrap_or_else(|| json!([])))
                .map_err(|_| anyhow::anyhow!("启动参数应为字符串列表"))?;
        if command.trim().is_empty()
            || command.contains(['\n', '\r'])
            || args.iter().any(|v| v.contains(['\n', '\r']))
            || (args.len() == 1 && args[0].is_empty())
        {
            bail!("请检查启动命令及参数");
        }
        if matches!(
            Path::new(command).file_name().and_then(|s| s.to_str()),
            Some("mcplink" | "mcplink.exe")
        ) && args.iter().any(|v| v == "bridge")
        {
            bail!("这是已有的 mcplink 入口，请从助手页关联，不能作为上游服务添加");
        }
        return Ok(json!({"title":title,"command":command,"url":"","args":args.join("\n")}));
    }
    let url = entry
        .get("url")
        .or_else(|| entry.get("serverUrl"))
        .and_then(Value::as_str)
        .context("缺少服务地址")?;
    let parsed = url::Url::parse(url).context("请提供完整的 HTTP 或 HTTPS 服务地址")?;
    if !(url.starts_with("http://") || url.starts_with("https://"))
        || url.chars().any(char::is_whitespace)
        || parsed.host_str().is_none()
    {
        bail!("请提供完整的 HTTP 或 HTTPS 服务地址");
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        bail!("请移除地址中的账号和密码，单独填写认证信息");
    }
    Ok(json!({"title":title,"url":url,"command":"","args":""}))
}

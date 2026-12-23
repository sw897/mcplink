use anyhow::{Context, Result};
use mcplink_core::runtime::Session;
use rmcp::{
    ErrorData as McpError, RoleServer, ServerHandler, ServiceExt, model::*, service::RequestContext,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::json;
use std::path::PathBuf;
mod cli;

#[derive(Clone)]
struct Bridge {
    client: Session,
    id: String,
    info: ServerConfig,
}

#[derive(Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct CatalogVersion {
    tools: String,
    resources: String,
    prompts: String,
}

impl CatalogVersion {
    fn parse(value: serde_json::Value) -> Result<Self> {
        let version: Self = serde_json::from_value(value).context("清单摘要格式无效")?;
        anyhow::ensure!(
            [&version.tools, &version.resources, &version.prompts]
                .iter()
                .all(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())),
            "清单摘要格式无效"
        );
        Ok(version)
    }
}

impl Bridge {
    async fn forward<P: Serialize, R: DeserializeOwned>(
        &self,
        method: &str,
        params: P,
        mut meta: RequestMetaObject,
    ) -> Result<R, McpError> {
        let mut params = serde_json::to_value(params)
            .map_err(|_| McpError::internal_error("无法编码 MCP 请求参数", None))?;
        // The upstream client negotiates its own protocol and progress tokens.
        for key in [
            "io.modelcontextprotocol/protocolVersion",
            "io.modelcontextprotocol/clientInfo",
            "io.modelcontextprotocol/clientCapabilities",
            "io.modelcontextprotocol/logLevel",
            "progressToken",
        ] {
            meta.remove(key);
        }
        if !meta.is_empty() {
            params["_meta"] = serde_json::to_value(meta)
                .map_err(|_| McpError::internal_error("无法编码 MCP 请求元数据", None))?;
        }
        let mut value = self
            .client
            .call(
                "mcp.request",
                json!({"id":self.id,"request":{"method":method,"params":params}}),
            )
            .await
            .map_err(|error| McpError::internal_error(error.to_string(), None))?;
        if let Some(error) = value.get("rpcError") {
            return Err(serde_json::from_value(error.clone())
                .unwrap_or_else(|_| McpError::internal_error("上游请求失败", None)));
        }
        // Deserializing legacy results bypasses rmcp's constructor default.
        // rmcp strips resultType again when sending to a legacy peer.
        if let Some(result) = value.as_object_mut()
            && result
                .get("resultType")
                .is_none_or(serde_json::Value::is_null)
        {
            result.insert("resultType".into(), json!(ResultType::COMPLETE));
        }
        serde_json::from_value(value)
            .map_err(|_| McpError::internal_error("上游响应与能力声明不一致", None))
    }
}

impl ServerHandler for Bridge {
    fn get_info(&self) -> ServerConfig {
        self.info.clone()
    }
    async fn list_tools(
        &self,
        p: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, McpError> {
        self.forward("tools/list", p.unwrap_or_default(), context.meta)
            .await
    }
    async fn call_tool(
        &self,
        p: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, McpError> {
        self.forward::<_, CallToolResult>("tools/call", p, context.meta)
            .await
            .map(Into::into)
    }
    async fn list_resources(
        &self,
        p: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, McpError> {
        self.forward("resources/list", p.unwrap_or_default(), context.meta)
            .await
    }
    async fn list_resource_templates(
        &self,
        p: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListResourceTemplatesResult, McpError> {
        self.forward(
            "resources/templates/list",
            p.unwrap_or_default(),
            context.meta,
        )
        .await
    }
    async fn read_resource(
        &self,
        p: ReadResourceRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResponse, McpError> {
        self.forward::<_, ReadResourceResult>("resources/read", p, context.meta)
            .await
            .map(Into::into)
    }
    async fn list_prompts(
        &self,
        p: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListPromptsResult, McpError> {
        self.forward("prompts/list", p.unwrap_or_default(), context.meta)
            .await
    }
    async fn get_prompt(
        &self,
        p: GetPromptRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<GetPromptResponse, McpError> {
        self.forward::<_, GetPromptResult>("prompts/get", p, context.meta)
            .await
            .map(Into::into)
    }
}

#[tokio::main]
async fn main() {
    std::process::exit(cli::run().await);
}

async fn bridge(data: PathBuf, connection: String) -> Result<()> {
    let client = Session::new(data, std::env::current_exe()?);
    let raw = client
        .call("mcp.describe", json!({"id":connection}))
        .await?;
    let mut info: ServerConfig = serde_json::from_value(raw).context("上游服务信息无效")?;
    let mut capabilities = json!({});
    if info.capabilities.tools.is_some() {
        capabilities["tools"] = json!({"listChanged":true});
    }
    if info.capabilities.resources.is_some() {
        capabilities["resources"] = json!({"listChanged":true});
    }
    if info.capabilities.prompts.is_some() {
        capabilities["prompts"] = json!({"listChanged":true});
    }
    info.capabilities = serde_json::from_value(capabilities)?;
    info.protocol_version = ProtocolVersion::V_2025_11_25;
    let mut version =
        CatalogVersion::parse(client.call("mcp.catalog", json!({"id":connection})).await?)?;
    let bridge = Bridge {
        client: client.clone(),
        id: connection.clone(),
        info: info.clone(),
    };
    let service = bridge
        .serve(rmcp::transport::stdio())
        .await
        .context("MCP 客户端初始化未完成")?;
    let peer = service.peer().clone();
    let watcher = tokio::spawn(async move {
        let client = client;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            let current = tokio::time::timeout(
                std::time::Duration::from_secs(3),
                client.call_running("mcp.catalog", json!({"id":connection})),
            )
            .await
            .ok()
            .and_then(Result::ok)
            .and_then(|value| CatalogVersion::parse(value).ok());
            let Some(current) = current else {
                continue;
            };
            if current != version {
                if info.capabilities.tools.is_some()
                    && current.tools != version.tools
                    && peer.notify_tool_list_changed().await.is_err()
                {
                    break;
                }
                if info.capabilities.resources.is_some()
                    && current.resources != version.resources
                    && peer.notify_resource_list_changed().await.is_err()
                {
                    break;
                }
                if info.capabilities.prompts.is_some()
                    && current.prompts != version.prompts
                    && peer.notify_prompt_list_changed().await.is_err()
                {
                    break;
                }
                version = current;
            }
        }
    });
    let outcome = service.waiting().await;
    watcher.abort();
    let _ = watcher.await;
    outcome.context("MCP 会话已结束")?;
    Ok(())
}

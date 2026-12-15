# Configuration

## Environment Variables

Environment variables define Instance AI defaults and fallbacks. On direct self-hosted
deployments, admins can override the model credential and model name in Instance AI settings.
The sandbox provider is also overridable there (via the sandbox connection); a provider
persisted in settings takes precedence over `N8N_INSTANCE_AI_SANDBOX_PROVIDER`.

The on/off switches `N8N_INSTANCE_AI_ENABLED`, `N8N_INSTANCE_AI_SANDBOX_ENABLED`,
`N8N_INSTANCE_AI_SANDBOX_EGRESS_ENABLED`, `N8N_INSTANCE_AI_BROWSER_USE_ENABLED`,
`N8N_INSTANCE_AI_CLOUD_BROWSER_ENABLED`, `N8N_INSTANCE_AI_MCP_ACCESS_ENABLED`, and
`N8N_AI_ALLOW_MODEL_TRAINING` work the other way. When one of them is set, it wins over the
saved value, and the settings page locks the switch. `N8N_INSTANCE_AI_PERMISSIONS` does the
same for each approval setting that it lists. A save stores only the values that an admin
changed. Older versions saved every value, including values copied from env vars. When the env
var is unset, such a saved value still applies.

### Core

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `N8N_INSTANCE_AI_ENABLED` | boolean | unset | Whether the n8n Assistant is on. When set, it overrides the choice in Settings > Assistant, and admins can't change it there. When unset, the choice in Settings > Assistant applies, and without one, it's off on the Enterprise plan and on for all other plans. |
| `N8N_INSTANCE_AI_MODEL` | string | `anthropic/claude-opus-5-5` | LLM model in `provider/model` format for built-in providers, or a bare model name when `N8N_INSTANCE_AI_MODEL_URL` is set. The effective model must be non-empty for the agent to run successfully. To keep Opus 4.8: `anthropic/claude-opus-4-8`. Vertex models: `google-vertex/gemini-4-neon`, `google-vertex/claude-opus-5-5`, or `google-vertex-anthropic/claude-opus-5-5`. Amazon Bedrock models: `aws-bedrock/<model ID, inference profile ID, or ARN>`. Microsoft Foundry models: `azure-openai/<deployment name>`, or `azure-openai/anthropic/<deployment name>` for a Claude deployment with a name that does not start with `claude-`. |
| `N8N_INSTANCE_AI_MODEL_URL` | string | `''` | Base URL for an OpenAI-compatible endpoint (e.g. `http://localhost:1234/v1` for LM Studio). When set, model requests go to this URL instead of the built-in provider. An `openai/<model>` on a URL that is not OpenAI's own API gets no default reasoning effort, because the gateway behind the URL can serve any model. The model's own default applies. For an `azure-openai/*` model, this is the Microsoft Foundry endpoint, `https://<resource>.services.ai.azure.com/openai/v1`. |
| `N8N_INSTANCE_AI_MODEL_API_KEY` | string | `''` | Explicit API key for the environment-selected model. It works with built-in providers and custom endpoints. When it is empty, built-in providers can use their standard API-key environment variable. Some local endpoints do not require a key. |
| `N8N_INSTANCE_AI_MODEL_HEADERS` | string | `''` | JSON object of extra HTTP headers for the environment-selected model, for example `{"x-team":"platform"}`. n8n sends them on every model request, the Settings check included. Google Vertex, Amazon Bedrock, Microsoft Foundry, and OpenRouter models do not use them. An `openai/` model still sends a bearer key; to send a key in a named header with no bearer key, use a bare model name or a Custom Model Endpoint credential. A value that is not a JSON object is ignored, and so is an entry that is not a valid HTTP header. |
| `N8N_INSTANCE_AI_UTILITY_MODEL` | string | `''` | Smaller model for background and helper calls: observational memory, thread titles, and the verification helpers (destructiveness classifier and simulation fixtures). Same format as `N8N_INSTANCE_AI_MODEL`. It runs on the main model's provider and credentials. When unset, an Anthropic main model uses `claude-haiku-5-5` and an OpenAI main model uses `gpt-6-luna`, but only when the main model calls the provider's own API. Other providers, custom base URLs, and pre-built clients use the main model. |
| `N8N_INSTANCE_AI_VERTEX_PROJECT_ID` | string | `''` | Google Cloud project for `google-vertex/*` and `google-vertex-anthropic/*`. Falls back to `GOOGLE_VERTEX_PROJECT`, then `project_id` in the service-account JSON. |
| `N8N_INSTANCE_AI_VERTEX_LOCATION` | string | `''` | Vertex location for `google-vertex/*` and `google-vertex-anthropic/*` (e.g. `global`, `us-east5`). Empty falls back to `GOOGLE_VERTEX_LOCATION`, then `global`. |
| `N8N_INSTANCE_AI_VERTEX_SERVICE_ACCOUNT_JSON` | string | `''` | Service-account JSON for Vertex models. Required for `google-vertex/*`; omit for `google-vertex-anthropic/*` to use ADC (`gcloud auth application-default login`). |
| `N8N_INSTANCE_AI_BEDROCK_REGION` | string | `''` | AWS region for `aws-bedrock/*` models, for example `us-east-1`. This variable turns on the Bedrock connection from the environment. When the `N8N_INSTANCE_AI_BEDROCK_*` variables are complete, they win over the model connection in Settings. When they are incomplete, n8n logs one warning and uses a model connection that was saved before: the one from Settings > Assistant, or else the user's own model credential. Without a saved connection, the model does not start. |
| `N8N_INSTANCE_AI_BEDROCK_ACCESS_KEY_ID` / `N8N_INSTANCE_AI_BEDROCK_SECRET_ACCESS_KEY` | string | `''` | AWS access keys for Bedrock. Set both or neither. When both are empty, n8n uses the AWS identity of the host: AWS environment variables, an IAM role for a service account, EKS Pod Identity, an ECS task role, or an EC2 instance role. The host identity needs `N8N_AWS_SYSTEM_CREDENTIALS_ACCESS_ENABLED=true`. |
| `N8N_INSTANCE_AI_BEDROCK_SESSION_TOKEN` | string | `''` | Session token for temporary access keys. |
| `N8N_INSTANCE_AI_BEDROCK_ROLE_ARN` | string | `''` | IAM role that n8n assumes through STS before it calls Bedrock. The STS call uses the access keys, or the host identity when the keys are empty. A role needs `N8N_INSTANCE_AI_BEDROCK_EXTERNAL_ID`. n8n keeps the temporary credentials of the role until shortly before they expire. |
| `N8N_INSTANCE_AI_BEDROCK_EXTERNAL_ID` | string | `''` | External ID for the STS call. Required with `N8N_INSTANCE_AI_BEDROCK_ROLE_ARN`. |
| `N8N_INSTANCE_AI_BEDROCK_ROLE_SESSION_NAME` | string | `n8n-session` | Session name for the STS call. |
| `N8N_INSTANCE_AI_BEDROCK_ENDPOINT` | string | `''` | Bedrock runtime endpoint that replaces the default endpoint, for example a VPC endpoint (PrivateLink). n8n replaces `{region}` with the region. The URL must use `http` or `https` and must not contain a user name or a password. |
| `N8N_INSTANCE_AI_FOUNDRY_TENANT_ID` / `N8N_INSTANCE_AI_FOUNDRY_CLIENT_ID` / `N8N_INSTANCE_AI_FOUNDRY_CLIENT_SECRET` | string | `''` | Microsoft Entra ID app registration for an `azure-openai/*` model. n8n gets a token for the app (client credentials grant) and calls the endpoint in `N8N_INSTANCE_AI_MODEL_URL`. With an API key instead, set only `N8N_INSTANCE_AI_MODEL_URL` and `N8N_INSTANCE_AI_MODEL_API_KEY`. A complete Foundry sign-in wins over the model connection in Settings. When the variables are incomplete, or when the API key and these variables are both set, n8n logs one warning and uses the saved settings. |
| `N8N_INSTANCE_AI_REASONING_EFFORT` | string | unset | Optional reasoning effort override (`none`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`). For `custom/*`, unset uses the known-model map in `src/utils/custom-model-defaults.ts`, and unresolved values omit reasoning. For OpenRouter, an explicit effort takes precedence; otherwise n8n sends `low`, `medium`, `high`, `xhigh`, or `max`, and omits `reasoning` when unset or unrecognized. For Gemini (`google/*` and `google-vertex/gemini-*`), an explicit effort takes precedence; otherwise n8n sends the configured value through AI SDK `reasoning`, and omits it when unset or unrecognized. A Microsoft Foundry deployment that is not Claude gets only this configured value, and no effort from a helper call. |
| `N8N_INSTANCE_AI_REPLAY_REASONING` | string | unset | Set to `conversation` to send a `custom/*` model the reasoning of earlier turns as well. Unset = reasoning is sent back within the current tool chain only. Use it when the model's chat template keeps earlier reasoning. |
| `N8N_INSTANCE_AI_SUPPORTS_STRUCTURED_OUTPUTS` | string | unset | Optional `true`/`false` for `custom/*` structured-output support. Unset = known-model map; still unresolved = omit. |
| `N8N_INSTANCE_AI_MCP_SERVERS` | string | `''` | Comma-separated MCP server configs. Format: `name=url,name=url` |
| `N8N_INSTANCE_AI_MCP_ACCESS_ENABLED` | boolean | `true` | Whether users can connect the n8n Assistant to servers from the MCP registry. When set, it overrides the choice in Settings > Assistant, and admins can't change it there. It does not affect `N8N_MCP_ACCESS_ENABLED`, which controls the instance-level MCP server. |
| `N8N_INSTANCE_AI_PERMISSIONS` | string | `''` | Approval settings as comma-separated `action=mode` pairs, for example `fetchUrl=blocked,webSearch=blocked`. The mode is `require_approval`, `always_allow`, or `blocked`. `createPreference` accepts only `always_allow` and `blocked`. Each listed action overrides its choice in Settings > Assistant, and admins can't change it there. Actions that are not listed keep the saved value or the default. A blocked `runWorkflow` also blocks `executeNode` when the list does not set `executeNode`. n8n logs a warning that lists the known actions, and ignores a pair with an unknown action or mode. When the list sets an action twice, the first pair applies and n8n logs the second. The actions are `createWorkflow`, `updateWorkflow`, `runWorkflow`, `publishWorkflow`, `deleteWorkflow`, `restoreWorkflowVersion`, `tagWorkflow`, `moveWorkflowToFolder`, `executeNode`, `createFolder`, `deleteFolder`, `createDataTable`, `mutateDataTableSchema`, `mutateDataTableRows`, `deleteDataTable`, `createCredential`, `deleteCredential`, `cleanupTestExecutions`, `fetchUrl`, `webSearch`, `mcpRead`, `mcpWrite`, `createPreference`, `createSkill`, `updateSkill`, `deleteSkill`, and `deleteMcpServer`. On a protected (read-only) source control branch, n8n blocks every action except `fetchUrl`, `webSearch`, `mcpRead`, `mcpWrite`, `publishWorkflow`, `createCredential`, `deleteCredential`, `restoreWorkflowVersion`, `mutateDataTableRows`, and `deleteMcpServer`, whatever this variable sets. The actions in this list keep the mode from this variable or Settings > Assistant. |
| `N8N_AI_ALLOW_MODEL_TRAINING` | boolean | unset | Whether n8n can use this instance's Assistant traces to train models. When set, it overrides the choice in Settings > Assistant, and admins can't change it there. When unset, the saved choice applies, and without one, the Enterprise plan is opted out and all other plans are opted in. This is a global n8n AI setting. |
| `N8N_AI_ALLOW_SENDING_PARAMETER_VALUES` | boolean | `true` | Deprecated; removal is planned for v4. Allow Instance AI to receive workflow and node parameter values. The effective value is `true` only when this variable and the "Send actual data values" setting in Settings > AI usage are both on. Instance AI reads it at the start of each run. When it is `false`, the adapter hides parameter values and execution data, and the Assistant runs in a limited mode: it cannot create or edit workflows. After it is turned on, the Assistant must read a workflow again before it can rebuild or save it. This is a global n8n AI setting. |

For built-in providers, the setup service recognizes `ANTHROPIC_API_KEY`,
`COHERE_API_KEY`, `DEEPSEEK_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`,
`GROQ_API_KEY`, `MISTRAL_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, and
`XAI_API_KEY`. `N8N_INSTANCE_AI_MODEL_API_KEY` supplies an explicit key instead.

### Tracing

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `N8N_DIAGNOSTICS_ENABLED` | boolean | `true` | When set to `false`, Instance AI tracing is disabled. |
| `LANGSMITH_API_KEY` / `LANGCHAIN_API_KEY` | string | unset | Enables direct LangSmith export for local and self-hosted setups. |
| `LANGSMITH_ENDPOINT` / `LANGCHAIN_ENDPOINT` | string | unset | Optional direct LangSmith endpoint override. |
| `LANGSMITH_TRACING` / `LANGCHAIN_TRACING_V2` | boolean | unset | LangSmith SDK tracing flags. `false` disables tracing; `true` enables direct tracing when direct LangSmith credentials or endpoints are configured. |
| `LANGSMITH_PROJECT` / `LANGCHAIN_PROJECT` | string | `instance-ai` | LangSmith project for product traces. `LANGSMITH_PROJECT` takes precedence. |

### Feature gates

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `N8N_INSTANCE_AI_THINKING_ENABLED` | boolean | `true` | Extended thinking / reasoning. When `false`, reasoning is not enabled on the model. |
| `N8N_INSTANCE_AI_WORKFLOW_SUGGESTIONS_ENABLED` | boolean | `true` | Enable workflow suggestions, self-healing investigations, and result review routes. Restart n8n after changing this setting. |
| `N8N_INSTANCE_AI_BROWSER_USE_ENABLED` | boolean | `true` | Browser Use tooling, used for credential setup. |
| `N8N_INSTANCE_AI_APPROVAL_JUDGE_MODEL` | string | `''` | Judge model of Auto approval mode, in `provider/model` format, for example `anthropic/claude-haiku-5-5`. It runs on the main model's provider and credentials. Empty, or a name that can't be resolved, uses the utility model (`N8N_INSTANCE_AI_UTILITY_MODEL`). See [tools](./tools.md#approval-modes). |
| `N8N_INSTANCE_AI_PROMPT_VERSION` | string | `''` | Pin every run on this instance to one published prompt profile, e.g. `concise@1`. Empty keeps the backend experiment assignment. An unknown version fails the Instance AI run, not the instance. See [prompt profiles](./prompt-profiles.md). |

The PostHog flag `118_instance_ai_setup_overhaul` selects the setup flow.
`variant` enables the async panel. `control` or an unavailable assignment uses
the wizard. For local testing, set
`N8N_FEATURE_FLAG_OVERRIDES='{"118_instance_ai_setup_overhaul":"variant"}'`
on the n8n server, then restart it and reload the editor. Use `control` to test
the wizard.

### Debugging

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `N8N_INSTANCE_AI_RUN_DEBUG_ENABLED` | boolean | `false` | Capture orchestrator LLM steps and workflow code snapshots for the dev debug panel and eval LLM debug reports. |
| `N8N_INSTANCE_AI_TRACE_INTERNAL` / `N8N_INSTANCE_AI_TRACE_INCLUDE_INTERNAL` | boolean | `false` | Include internal orchestration data in trace inputs. Either variable enables it. |
| `N8N_INSTANCE_AI_EVAL_TIMING` | boolean | `false` | When `true`, logs a per-execution `[EvalMock][timing]` phase breakdown (hints / bypass-pin / http-mock / ai-turn) for the eval mock-execution path, to attribute mocked-execution latency. A no-op otherwise. |
| `N8N_INSTANCE_AI_EVAL_MODEL` | string | unset | Optional model override for evaluation helper agents. Falls back to `N8N_INSTANCE_AI_MODEL`. |
| `N8N_INSTANCE_AI_EVAL_MODEL_URL` | string | unset | Base URL for `N8N_INSTANCE_AI_EVAL_MODEL` when it differs from the builder model, for example a `custom/*` OpenAI-compatible endpoint. A judge or helper with a fixed model id uses this URL only when its id equals `N8N_INSTANCE_AI_EVAL_MODEL`. |
| `N8N_INSTANCE_AI_EVAL_MODEL_API_KEY` | string | unset | API key for `N8N_INSTANCE_AI_EVAL_MODEL_URL`. A `custom/*` eval model may omit it. Other keys are never sent to that URL. |
| `EVAL_MODAL_LLM_HEADERS` | string | `''` | Eval-only JSON object of extra HTTP headers for Modal (or other custom) LLM endpoints. Used by eval helpers (`createEvalAgent`, mock generation) with `N8N_INSTANCE_AI_MODEL_URL`. |

### Web Research

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `INSTANCE_AI_BRAVE_SEARCH_API_KEY` | string | `''` | Brave Search API key. Takes priority over SearXNG when set. |
| `N8N_INSTANCE_AI_SEARXNG_URL` | string | `''` | SearXNG instance URL (e.g. `http://searxng:8080`). Empty = disabled. No API key needed. |

**Provider priority**: Brave (if key set) > SearXNG (if URL set) > disabled.
When no search provider is available, `research(action="web-search")` returns
without search results. `research(action="fetch-url")` still works.

### Sandbox (Code Execution)

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `N8N_INSTANCE_AI_SANDBOX_ENABLED` | boolean | `false` | Enable sandbox-backed workflow building. When false, workflow builder capability is unavailable. |
| `N8N_INSTANCE_AI_SANDBOX_EGRESS_ENABLED` | boolean | `true` | Outbound network access from Assistant sandboxes, on both runtimes. See [Outbound network access](./sandboxing.md#outbound-network-access). |
| `N8N_INSTANCE_AI_SANDBOX_PROVIDER` | string | `n8n-sandbox` | Sandbox provider: `n8n-sandbox` for the n8n sandbox service, or `daytona` for the Daytona provider. On self-hosted, a provider selected in Instance AI settings takes precedence. |
| `DAYTONA_API_URL` | string | `''` | Daytona API URL (e.g. `https://app.daytona.io/api`). Required when provider is `daytona`. |
| `DAYTONA_API_KEY` | string | `''` | Daytona API key for authentication. Required when provider is `daytona`. |
| `N8N_SANDBOX_SERVICE_URL` | string | `''` | n8n sandbox service URL. Required when provider is `n8n-sandbox`. |
| `N8N_SANDBOX_SERVICE_API_KEY` | string | `''` | API key for the n8n sandbox service. Optional when an `httpHeaderAuth` credential is selected in admin settings. |
| `N8N_INSTANCE_AI_SANDBOX_IMAGE` | string | `daytonaio/sandbox:0.5.0` | Docker image for the Daytona sandbox. |
| `N8N_INSTANCE_AI_SANDBOX_SNAPSHOT` | string | `''` | Overrides the full Daytona snapshot name (e.g. `n8n/instance-ai:2.27.3`) used to create sandboxes. Defaults to the versioned snapshot derived from the running n8n version. It applies only in proxy mode. A missing or unusable snapshot fails sandbox creation because proxy mode cannot upload an image-build context. |
| `N8N_INSTANCE_AI_SANDBOX_TIMEOUT` | number | `300000` | Default command timeout in the sandbox (milliseconds). |
| `N8N_INSTANCE_AI_SANDBOX_CREATE_TIMEOUT_SECONDS` | number | `900` | Eval-harness-only Daytona cold-provisioning timeout in seconds. It must be a positive integer. |
| `N8N_INSTANCE_AI_SANDBOX_NAME_PREFIX` | string | `''` | Prefix prepended to every Daytona sandbox name (e.g. `eval-baseline-daily`). Also surfaced as a `name_prefix` label. Empty in production. With sandbox egress off, it can have at most 7 characters, or 5 on the v1 runtime. |
| `N8N_INSTANCE_AI_SANDBOX_EPHEMERAL` | boolean | `false` | When true, sandboxes are created ephemeral: the provider deletes them once idle instead of leaving them stopped. Applies to both `n8n-sandbox` and `daytona`. Intended for throwaway eval instances so sandboxes don't accumulate. |
| `N8N_INSTANCE_AI_SANDBOX_AUTO_STOP_MINUTES` | number | `15` | Minutes an idle Daytona sandbox waits before being stopped. `0` disables auto-stop. |
| `N8N_INSTANCE_AI_SANDBOX_AUTO_ARCHIVE_MINUTES` | number | `60` (1 hour) | Minutes a stopped Daytona sandbox waits before being archived to cold storage. `0` uses Daytona's maximum interval. |
| `N8N_INSTANCE_AI_SANDBOX_AUTO_DELETE_MINUTES` | number | `10080` (7 days) | Minutes a stopped Daytona sandbox waits before being deleted. Negative disables auto-delete; `0` deletes on stop. Ignored when `N8N_INSTANCE_AI_SANDBOX_EPHEMERAL` is true. |
| `N8N_INSTANCE_AI_BUILDER_SANDBOX_TTL_MS` | number | `900000` | Idle TTL for the in-process thread-workspace cache. Expiry removes the cache entry but does not delete the remote sandbox. `0` disables cache eviction. |
| `N8N_INSTANCE_AI_DAYTONA_TOKEN_REFRESH_SKEW_MS` | number | `300000` | How early a Daytona token is refreshed before expiry (5 minutes). |
| `N8N_INSTANCE_AI_SANDBOX_LINK_SDK` | boolean | `false` | Local-dev only. When `1` or `true`, pack `@n8n/utils`, `@n8n/errors`, `n8n-workflow`, and `@n8n/workflow-sdk` from the host monorepo into each sandbox after `npm install`. Build all four packages first. Start a new AI thread after changing this because existing sandboxes keep their initialized `node_modules`. |

When sandbox is enabled, Instance AI writes workflow source files in the runtime
workspace and `workflow_builder_build_workflow` runs TypeScript sources through the sandbox
`tsx` build runner before saving. The model still calls only `workflow_builder_build_workflow`;
there is no no-sandbox TypeScript build fallback.

Sandbox workspaces persist per thread. The same remote sandbox is reused across
messages, runs, and background tasks in a conversation. Service shutdown stops
local expiry timers but leaves remote sandboxes available for reattachment.
Explicit thread cleanup destroys a cached workspace. Provider lifecycle settings
reclaim idle remote sandboxes.

### Observational Memory

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `N8N_INSTANCE_AI_OBSERVATION_MAX_WINDOW_TOKENS` | number | `200000` | Largest window used for memory thresholds. Thresholds are shares of the model window or this value, whichever is smaller. `0` uses the full model window |
| `N8N_INSTANCE_AI_OBSERVER_MESSAGE_TOKENS` | number | `30000` | Fixed Observer threshold. Applies only when the max window is `0` and the model window is unknown |
| `N8N_INSTANCE_AI_REFLECTOR_OBSERVATION_TOKENS` | number | unset | Fixed Reflector threshold. When unset, the threshold is a share of the memory window. When set, it replaces that share. If no window is known, the SDK default applies |
| `N8N_INSTANCE_AI_MID_RUN_OBSERVATION` | boolean | `true` | Summarize into memory during a long turn, between tool calls |
| `N8N_INSTANCE_AI_OBSERVATION_LOG_PLACEMENT` | `system` \| `message` | `message` | Where the memory summary goes. `message` keeps the system prompt stable for prompt-cache reuse |
| `N8N_INSTANCE_AI_OBSERVATION_FAILURE_POLICY` | `disableForRun` \| `retry` | `retry` | What to do when an Observer call fails during a turn |
| `N8N_INSTANCE_AI_OBSERVER_MAX_BATCHES` | number | `5` | Maximum Observer calls after one turn. `0` means no limit |
| `N8N_INSTANCE_AI_REFLECTION_MODE` | `background` \| `afterObserve` | `background` | When the Reflector condenses the summary |
| `N8N_INSTANCE_AI_HISTORY_RECALL` | boolean | `true` | Let the agent read earlier messages that the summary replaced (`read_history` tool) |

Observer and Reflector run on the utility model (`N8N_INSTANCE_AI_UTILITY_MODEL`, see Core). Without a utility model they use the orchestrator agent's model.

### Lifecycle & Housekeeping

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `N8N_INSTANCE_AI_THREAD_TTL_DAYS` | number | `30` | Conversation thread TTL in days. Threads older than this are auto-expired. 0 = no expiration. |
| `N8N_INSTANCE_AI_PRUNE_INTERVAL` | number | `3600000` | Interval in ms between scheduled pruning runs on the leader. Prunes stale checkpoints, expired pending confirmations, and expired conversation threads. 0 = disabled. |
| `N8N_INSTANCE_AI_SNAPSHOT_RETENTION` | number | `86400000` | Retention period in ms for stale native persistence checkpoints before they are marked expired. |
| `N8N_INSTANCE_AI_CONFIRMATION_TIMEOUT` | number | `86400000` | Timeout in ms for HITL confirmation requests. 0 = no timeout. |
| `N8N_INSTANCE_AI_CHECKPOINT_GC_RETENTION` | number | `604800000` | Retention period in ms for expired checkpoint tombstones before hard deletion. `0` keeps tombstones. |

### Output filtering

Instance AI does not scan or redact agent output on the streaming path.
Agent output is stored raw, consistent with workflow execution data, and
redaction applies at egress boundaries instead — the LangSmith telemetry
redactor is a separate layer and is unaffected. There are no
`N8N_INSTANCE_AI_OUTPUT_REDACTION_*` settings.

## Provider connections

On self-hosted deployments, owners and admins can configure the model, sandbox, and
web-search connections from the n8n Assistant settings page. These connections are
managed centrally and are not offered as workflow-canvas credentials.

For a gateway that needs more than a bearer key, the model connection accepts a
Custom Model Endpoint credential. It signs in with a bearer token, a key in a named
header, basic auth, OAuth2 client credentials, or no sign-in, and it holds any number
of encrypted gateway headers. The Settings check and every model request of a run
(main, utility and judge model) send the same sign-in and headers. The endpoint must
be OpenAI-compatible.

For Amazon Bedrock, the model connection accepts an AWS credential (`aws`, access keys)
or an AWS (Assume Role) credential (`awsAssumeRole`). The sign-in rules and the endpoint
rules are the same as for the `N8N_INSTANCE_AI_BEDROCK_*` variables above. For Google
Vertex AI, it accepts a Google Vertex AI credential (`googleVertexAiApi`): the email and
the private key of a service account, a project ID, and a region. The
`N8N_INSTANCE_AI_VERTEX_*` variables win over it: for a `google-vertex/*` model when they
hold a service account and a project ID, and for a `google-vertex-anthropic/*` model
when they hold a project ID. For
Microsoft Foundry, it accepts a Microsoft Foundry credential with an API key
(`azureOpenAiApi`) or with an Entra ID app registration
(`azureEntraCognitiveServicesOAuth2Api`). The endpoint type must be Microsoft Foundry.
The model name is the deployment name. n8n does not look up the model of a deployment.
It reads a name that starts with `claude-`, for example `claude-opus-5-5`, as the Claude
model ID: the deployment runs on the Anthropic API with thinking. A Claude deployment
with any other name needs the `anthropic/` prefix, for example `anthropic/opus-prod`,
and runs without thinking. Any other deployment uses Chat Completions, which every
Foundry model has. A name that starts like an OpenAI model (`gpt-`, `o1`, `o3`, `o4`,
`codex`, but not `gpt-oss`) uses the Responses API. The case of the name does not
count. The API format setting, or
`N8N_INSTANCE_AI_MODEL_API_FORMAT`, replaces this choice for the main model and for
its check in Settings. A utility or judge model on another deployment follows its own name. A
complete Foundry sign-in from the
environment wins over it. For all three providers, the Settings check and every model
request of a run (main, utility and judge model) use the same connection. None of them
has a default utility model, so the main model does that work unless
`N8N_INSTANCE_AI_UTILITY_MODEL` is set.

The environment variables above remain the fallback when no provider connection is
selected. The effective model name resolves as the instance setting, then the per-user
preference, then `N8N_INSTANCE_AI_MODEL`. Cloud and proxy-managed deployments receive
these values from the managed service instead.

## Enabling / Disabling

The `instance-ai` module is in the default module set. It does not need to be
listed in `N8N_ENABLED_MODULES`. `N8N_AI_ENABLED` controls older global AI
features and does not gate Instance AI.

The `agents` module is also in the default module set. When it is active and
the Settings > Agents switch is on, the Assistant gets the `build-agent` and
`agent-context` tools, the `agent-builder` and `intent-recognition` skills, and
Agent preview handoff. When an admin turns the switch off, the Assistant loses
all of these at once. A run that is building an Agent fails at its next step.
To remove the module, add `agents` to `N8N_DISABLED_MODULES`.

Chat and the main UI are gated by `InstanceAiSettingsService.isInstanceAiEnabled()`.
Member-facing entry points are additionally gated by `isSetupCompleted()`, which
resolves the admin model selection, the assigned sandbox and search credentials,
and whether the deployment is cloud or proxy-managed. On cloud and proxy-managed
deployments setup is treated as complete.

The module can be **disabled** explicitly by adding it to `N8N_DISABLED_MODULES`:

```bash
N8N_DISABLED_MODULES=instance-ai
```

## MCP Server Configuration

MCP servers are configured as comma-separated `name=url` pairs:

```bash
# Single server
N8N_INSTANCE_AI_MCP_SERVERS="github=https://mcp.github.com/sse"

# Multiple servers
N8N_INSTANCE_AI_MCP_SERVERS="github=https://mcp.github.com/sse,database=https://mcp-db.example.com/sse"
```

Each MCP server's tools are merged with the native tools and made available to
the orchestrator agent. The embedded Agent Builder receives the same validated,
approval-wrapped MCP tools; specialized background agents do not.

## Storage

Instance AI memory persists in the main n8n database via TypeORM — the same
PostgreSQL or SQLite instance n8n already uses. No separate memory database or
LibSQL file is required.

The same storage backend is used for:
- Message history
- Observational memory (observation log, cursors, and task locks)
- Plan storage (thread-scoped in thread metadata)
- Checkpoints (separate table)

## Event Bus

The event bus transport is selected automatically:

- **Single instance**: In-process `EventEmitter` — zero infrastructure
- **Queue mode**: Redis Pub/Sub — uses n8n's existing Redis connection

Events are persisted to the durable event log, which is the only storage
path — there is no setting to turn it off. Coalesced step-level facts
(completed text/reasoning blocks, tool calls and results, run lifecycle) are
appended to the `instance_ai_events` table and replay reads the database;
token deltas are never persisted. Rows cascade-delete with their thread
(`N8N_INSTANCE_AI_THREAD_TTL_DAYS`). Nothing is retained in the process, so
cursors stay valid across restarts and across mains sharing one database.

Runtime behavior:
- One active run per thread. Additional `POST /instance-ai/chat/:threadId`
  requests while a run is active are rejected (`409 Conflict`).
- Runs can be cancelled via `POST /instance-ai/chat/:threadId/cancel`
  (idempotent).

## Minimal Model Connection

These variables configure the minimum model connection. On direct self-hosted deployments,
the model connection alone does not complete setup for member-facing entry points. You must
also configure a sandbox and either configure web search or explicitly continue without it
in Instance AI settings.

```bash
# Configure the model. The instance-ai module is enabled by default.
N8N_INSTANCE_AI_MODEL=anthropic/claude-opus-5-5
N8N_INSTANCE_AI_MODEL_API_KEY="$ANTHROPIC_API_KEY"

# With MCP servers
N8N_INSTANCE_AI_MCP_SERVERS="my-tools=https://mcp.example.com/sse"

# With SearXNG (free, self-hosted search)
N8N_INSTANCE_AI_SEARXNG_URL=http://searxng:8080

# With Brave Search (paid API, takes priority over SearXNG)
INSTANCE_AI_BRAVE_SEARCH_API_KEY=BSA-xxx

# With sandbox (n8n sandbox service)
# For local development, start it with:
# pnpm --filter n8n-containers services --services sandbox --network n8n-eval-net
N8N_INSTANCE_AI_SANDBOX_ENABLED=true
N8N_INSTANCE_AI_SANDBOX_PROVIDER=n8n-sandbox
N8N_SANDBOX_SERVICE_URL=https://sandbox.example.com
N8N_SANDBOX_SERVICE_API_KEY=sandbox-key

# With sandbox (Daytona — explicit provider)
N8N_INSTANCE_AI_SANDBOX_ENABLED=true
N8N_INSTANCE_AI_SANDBOX_PROVIDER=daytona
DAYTONA_API_URL=https://app.daytona.io/api
DAYTONA_API_KEY=dtn_xxx

# With custom OpenAI-compatible endpoint (e.g. LM Studio, Ollama)
N8N_INSTANCE_AI_MODEL=your-tool-capable-model
N8N_INSTANCE_AI_MODEL_URL=http://localhost:1234/v1

# Direct Google Vertex (no AI assistant proxy)
# Keep N8N_AI_ASSISTANT_BASE_URL unset/empty.
N8N_INSTANCE_AI_MODEL=google-vertex/gemini-4-neon
N8N_INSTANCE_AI_VERTEX_PROJECT_ID=my-gcp-project
N8N_INSTANCE_AI_VERTEX_LOCATION=global
N8N_INSTANCE_AI_VERTEX_SERVICE_ACCOUNT_JSON='{"type":"service_account",...}'

# Direct Amazon Bedrock with access keys
N8N_INSTANCE_AI_MODEL=aws-bedrock/<inference-profile-id>
N8N_INSTANCE_AI_BEDROCK_REGION=us-east-1
N8N_INSTANCE_AI_BEDROCK_ACCESS_KEY_ID=AKIA...
N8N_INSTANCE_AI_BEDROCK_SECRET_ACCESS_KEY=...

# Amazon Bedrock through an IAM role, assumed with the identity of the host
N8N_AWS_SYSTEM_CREDENTIALS_ACCESS_ENABLED=true
N8N_INSTANCE_AI_MODEL=aws-bedrock/<inference-profile-id>
N8N_INSTANCE_AI_BEDROCK_REGION=us-east-1
N8N_INSTANCE_AI_BEDROCK_ROLE_ARN=arn:aws:iam::123456789012:role/n8n-bedrock
N8N_INSTANCE_AI_BEDROCK_EXTERNAL_ID=...

# Observational memory tuning
N8N_INSTANCE_AI_OBSERVER_MESSAGE_TOKENS=30000
N8N_INSTANCE_AI_REFLECTOR_OBSERVATION_TOKENS=40000
```

## SearXNG Setup (Docker Compose)

SearXNG is a self-hosted metasearch engine that aggregates results from Google,
Bing, DuckDuckGo, and others. No API key needed.

Add `N8N_INSTANCE_AI_SEARXNG_URL` pointing to your SearXNG service:

```yaml
services:
  searxng:
    image: searxng/searxng:latest
    environment:
      SEARXNG_SECRET: replace-with-a-random-string
    volumes:
      - ./searxng-settings.yml:/etc/searxng/settings.yml:ro
    ports:
      - "8888:8080"  # optional: expose to host
  n8n:
    environment:
      N8N_INSTANCE_AI_MODEL: anthropic/claude-opus-5-5
      N8N_INSTANCE_AI_SEARXNG_URL: http://searxng:8080
```

The stock `searxng/searxng` image serves HTML only — `format=json` requests
return `403 Forbidden` — so Instance AI's web search needs a mounted
`settings.yml` that enables the JSON API:

```yaml
# searxng-settings.yml
use_default_settings: true
search:
  formats:
    - html
    - json   # required for Instance AI
```

## Verification helper and provider request traces

When product tracing is enabled, the workflow destructiveness classifier and
simulation-fixture generator reuse the current product trace and provider.
Their spans carry `evalRole=helper` and the helper name in `agent_role`. Their
prompt and output recording is disabled. Calls outside an active product trace
keep their existing behavior.

Product model calls also emit `model.provider.request` spans per HTTP attempt.
These report provider/model identity, HTTP status and time to response headers.
They preserve the configured transport and parent span. They contain no request
URL, headers, body, response body, token usage, or exception text. HTTP success
does not mean a stream completed: the parent generation span reports stream
errors, tokens and timing. Generation spans own usage, so request spans must not
be summed into generation/token totals. Prebuilt external LanguageModel objects
bypass the SDK transport and must supply their own request tracing.

The agents SDK option `BuiltTelemetry.traceModelRequests` is opt-in. Instance AI
enables it for product calls; external harnesses with their own fetch tracing
leave it unset to avoid duplicate attempt spans. The existing trace enablement,
redaction and provider lifetime rules still apply.

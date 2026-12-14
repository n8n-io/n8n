import { Time } from '@n8n/constants';
import { z } from 'zod/v4';

import { CommaSeparatedStringArray } from '../custom-types';
import { Config, Env } from '../decorators';
import { concurrencyLimitSchema, nonnegativeIntSchema } from '../schemas';

const observationLogPlacementSchema = z.enum(['system', 'message']);
const observationFailurePolicySchema = z.enum(['disableForRun', 'retry']);
const observationReflectionModeSchema = z.enum(['background', 'afterObserve']);
const modelApiFormatSchema = z.enum(['auto', 'responses', 'chat']);

@Config
export class InstanceAiConfig {
	/**
	 * Whether the n8n Assistant is on. When set, it overrides the choice in Settings > Assistant,
	 * and admins can't change it there. When unset, the choice in Settings > Assistant applies,
	 * and without one, it's off on the Enterprise plan and on for all other plans.
	 */
	@Env('N8N_INSTANCE_AI_ENABLED')
	enabled?: boolean;

	/**
	 * Whether workflow suggestions, self-healing investigations, and result review are enabled. Set to `false` to turn them off. Restart n8n after changing this variable.
	 */
	@Env('N8N_INSTANCE_AI_WORKFLOW_SUGGESTIONS_ENABLED')
	workflowSuggestionsEnabled: boolean = true;

	/**
	 * Whether n8n runs the n8n Assistant on the agents runtime as well.
	 */
	@Env('N8N_INSTANCE_AI_ASSISTANT_AGENT_ENABLED')
	assistantAgentEnabled: boolean = true;

	/** LLM model in provider/model format, or a bare model name for a custom endpoint. */
	@Env('N8N_INSTANCE_AI_MODEL')
	model: string = 'anthropic/claude-opus-5-5';

	/**
	 * Base URL for an OpenAI-compatible endpoint, for example `http://localhost:1234/v1` for LM Studio. An `openai/` model on a custom endpoint gets no default reasoning effort from n8n, so the model's default applies; explicitly configured effort is still sent.
	 * For an `azure-openai/*` model, set it to the Microsoft Foundry endpoint, for example `https://my-resource.services.ai.azure.com/openai/v1`.
	 */
	@Env('N8N_INSTANCE_AI_MODEL_URL')
	modelUrl: string = '';

	/**
	 * Add `x-n8n-*` request labels to the Assistant's model calls. When on, a directly
	 * configured model provider gets `x-n8n-feature`, `x-n8n-version`, `x-n8n-run-id`,
	 * `x-n8n-thread-id` and `x-n8n-function-id` (which part of the Assistant made the call),
	 * and n8n's AI service also gets `x-n8n-function-id`. When off, a direct provider gets
	 * no `x-n8n-*` headers, and n8n's AI service gets only the feature, version, run and
	 * thread headers it always gets.
	 */
	@Env('N8N_INSTANCE_AI_MODEL_REQUEST_LABELS')
	modelRequestLabels: boolean = false;

	/** API key for the custom model endpoint or the Microsoft Foundry endpoint. It's optional because some local servers don't need one. */
	@Env('N8N_INSTANCE_AI_MODEL_API_KEY')
	modelApiKey: string = '';

	/**
	 * Extra HTTP headers that n8n sends with every request to the Assistant's model when you set the model with environment variables, as a JSON object of header names and values, for example `{"x-team":"platform","x-env":"prod"}`. Use it when a gateway in front of the model needs headers to accept or route a request. n8n doesn't send them for Google Vertex, Amazon Bedrock, Microsoft Foundry, or OpenRouter models, or for a model connection saved in Settings, and it ignores a value that isn't a JSON object and an entry that isn't a valid HTTP header.
	 */
	@Env('N8N_INSTANCE_AI_MODEL_HEADERS')
	modelHeaders: string = '';

	/**
	 * API format that the n8n Assistant uses for an OpenAI-format model on a custom base URL, such as a model gateway.
	 * One of `auto`, which uses the format from Settings > Assistant and by default tries the Responses API before Chat Completions, `responses`, which uses the Responses API with no fallback, or `chat`, which uses Chat Completions.
	 * Models that n8n always sends to Chat Completions, such as a model name with no provider prefix, stay there with every value.
	 * For an `azure-openai/*` model on Microsoft Foundry, `auto` uses the Responses API when the deployment name starts like an OpenAI model name, such as `gpt-` or `o4`, and Chat Completions for any other name. Claude deployments ignore this variable.
	 */
	@Env('N8N_INSTANCE_AI_MODEL_API_FORMAT', modelApiFormatSchema)
	modelApiFormat: z.infer<typeof modelApiFormatSchema> = 'auto';

	/**
	 * Google Cloud project ID for `google-vertex/*` and `google-vertex-anthropic/*` models.
	 * When unset, n8n uses `GOOGLE_VERTEX_PROJECT`, then `project_id` from `N8N_INSTANCE_AI_VERTEX_SERVICE_ACCOUNT_JSON`.
	 */
	@Env('N8N_INSTANCE_AI_VERTEX_PROJECT_ID')
	vertexProjectId: string = '';

	/**
	 * Google Cloud location for `google-vertex/*` and `google-vertex-anthropic/*` models, for example `global` or `us-east5`.
	 * When unset, n8n uses `GOOGLE_VERTEX_LOCATION`, then `global`.
	 */
	@Env('N8N_INSTANCE_AI_VERTEX_LOCATION')
	vertexLocation: string = '';

	/**
	 * Service-account JSON object for `google-vertex/*` and `google-vertex-anthropic/*` models.
	 * Required for `google-vertex/*`.
	 * Optional for `google-vertex-anthropic/*` when using Application Default Credentials.
	 */
	@Env('N8N_INSTANCE_AI_VERTEX_SERVICE_ACCOUNT_JSON')
	vertexServiceAccountJson: string = '';

	/**
	 * AWS region of Amazon Bedrock for an `aws-bedrock/*` model, for example `us-east-1`.
	 * When you set it and the other `N8N_INSTANCE_AI_BEDROCK_*` variables are complete, n8n connects to Bedrock with them instead of the model connection in Settings > Assistant.
	 * When they're incomplete, n8n logs a warning and uses a model connection that was saved before. Without a saved connection, the model doesn't start.
	 */
	@Env('N8N_INSTANCE_AI_BEDROCK_REGION')
	bedrockRegion: string = '';

	/**
	 * AWS access key ID for an `aws-bedrock/*` model. Set it together with `N8N_INSTANCE_AI_BEDROCK_SECRET_ACCESS_KEY`.
	 * When both are unset, n8n uses the AWS identity of the host, which needs `N8N_AWS_SYSTEM_CREDENTIALS_ACCESS_ENABLED` set to `true`.
	 */
	@Env('N8N_INSTANCE_AI_BEDROCK_ACCESS_KEY_ID')
	bedrockAccessKeyId: string = '';

	/** AWS secret access key that goes with `N8N_INSTANCE_AI_BEDROCK_ACCESS_KEY_ID`. */
	@Env('N8N_INSTANCE_AI_BEDROCK_SECRET_ACCESS_KEY')
	bedrockSecretAccessKey: string = '';

	/** AWS session token for temporary access keys in `N8N_INSTANCE_AI_BEDROCK_ACCESS_KEY_ID`. */
	@Env('N8N_INSTANCE_AI_BEDROCK_SESSION_TOKEN')
	bedrockSessionToken: string = '';

	/**
	 * ARN of an IAM role that n8n assumes to call Amazon Bedrock, for example `arn:aws:iam::123456789012:role/n8n-bedrock`.
	 * n8n assumes it with the access keys, or with the AWS identity of the host when the keys are unset. A role also needs `N8N_INSTANCE_AI_BEDROCK_EXTERNAL_ID`.
	 */
	@Env('N8N_INSTANCE_AI_BEDROCK_ROLE_ARN')
	bedrockRoleArn: string = '';

	/** External ID that n8n sends when it assumes the role in `N8N_INSTANCE_AI_BEDROCK_ROLE_ARN`. */
	@Env('N8N_INSTANCE_AI_BEDROCK_EXTERNAL_ID')
	bedrockExternalId: string = '';

	/** Session name that n8n uses when it assumes the role in `N8N_INSTANCE_AI_BEDROCK_ROLE_ARN`. */
	@Env('N8N_INSTANCE_AI_BEDROCK_ROLE_SESSION_NAME')
	bedrockRoleSessionName: string = 'n8n-session';

	/**
	 * Bedrock runtime endpoint that n8n uses instead of the default one, for example a VPC endpoint (PrivateLink).
	 * n8n replaces `{region}` with the region. The URL must use `http` or `https` and can't contain a user name or password.
	 */
	@Env('N8N_INSTANCE_AI_BEDROCK_ENDPOINT')
	bedrockEndpoint: string = '';

	/**
	 * Directory (tenant) ID of the Microsoft Entra app registration that signs in to Microsoft Foundry for an `azure-openai/*` model.
	 * Set it with `N8N_INSTANCE_AI_FOUNDRY_CLIENT_ID`, `N8N_INSTANCE_AI_FOUNDRY_CLIENT_SECRET`, and `N8N_INSTANCE_AI_MODEL_URL`, instead of `N8N_INSTANCE_AI_MODEL_API_KEY`.
	 * When the values are incomplete or the API key is also set, n8n logs a warning and uses Settings > Assistant.
	 */
	@Env('N8N_INSTANCE_AI_FOUNDRY_TENANT_ID')
	foundryTenantId: string = '';

	/** Application (client) ID of the Entra app registration in `N8N_INSTANCE_AI_FOUNDRY_TENANT_ID`. */
	@Env('N8N_INSTANCE_AI_FOUNDRY_CLIENT_ID')
	foundryClientId: string = '';

	/** Client secret of the Entra app registration in `N8N_INSTANCE_AI_FOUNDRY_CLIENT_ID`. */
	@Env('N8N_INSTANCE_AI_FOUNDRY_CLIENT_SECRET')
	foundryClientSecret: string = '';

	/** Comma-separated name=url pairs for MCP servers (e.g. "github=https://mcp.github.com/sse"). */
	@Env('N8N_INSTANCE_AI_MCP_SERVERS')
	mcpServers: string = '';

	/**
	 * Whether users can connect the n8n Assistant to servers from the MCP registry. When set, it
	 * overrides the choice in Settings > Assistant, and admins can't change it there. This is
	 * separate from `N8N_MCP_ACCESS_ENABLED`, which controls the instance-level MCP server.
	 */
	@Env('N8N_INSTANCE_AI_MCP_ACCESS_ENABLED')
	mcpAccessEnabled: boolean = true;

	/**
	 * Approval settings for n8n Assistant actions, as a comma-separated list of `action=mode`
	 * pairs, for example `fetchUrl=blocked,webSearch=blocked`. The mode is one of
	 * `require_approval`, `always_allow`, or `blocked`. Each action you list overrides its choice in
	 * Settings > Assistant, and admins can't change it there. Blocking `runWorkflow` also blocks
	 * `executeNode` unless you list it. n8n ignores a pair it doesn't recognize, or a second pair for
	 * the same action, and logs a warning that lists the known actions.
	 */
	@Env('N8N_INSTANCE_AI_PERMISSIONS')
	permissions: string = '';

	/**
	 * Token threshold for Observer to trigger compression of message history.
	 * Applies only when `N8N_INSTANCE_AI_OBSERVATION_MAX_WINDOW_TOKENS` is `0` and n8n can't find the model's context window.
	 * Otherwise, thresholds are shares of the model's window or of the max window, whichever is smaller.
	 */
	@Env('N8N_INSTANCE_AI_OBSERVER_MESSAGE_TOKENS')
	observerMessageTokens: number = 30_000;

	/**
	 * Smaller model for n8n Assistant background tasks, such as conversation memory, thread titles, and the test data for workflow verification. Use the same `provider/model` format as `N8N_INSTANCE_AI_MODEL`, for example `anthropic/claude-haiku-5-5`.
	 * It uses the same provider and credentials as the main model, so set a model that provider offers.
	 * When unset, n8n uses `claude-haiku-5-5` for Anthropic and `gpt-6-luna` for OpenAI. With other providers, or with a custom base URL, it uses the main model.
	 */
	@Env('N8N_INSTANCE_AI_UTILITY_MODEL')
	utilityModel: string = '';

	/**
	 * Model that checks actions in the n8n Assistant's Auto approval mode, in the same `provider/model` format as `N8N_INSTANCE_AI_MODEL`, for example `anthropic/claude-haiku-5-5`.
	 * It uses the same provider and credentials as the main model, so set a fast model that provider offers.
	 * When unset, or when n8n can't use this model, Auto mode uses the same model as `N8N_INSTANCE_AI_UTILITY_MODEL`.
	 */
	@Env('N8N_INSTANCE_AI_APPROVAL_JUDGE_MODEL')
	approvalJudgeModel: string = '';

	/**
	 * Token threshold for the Reflector to condense observations.
	 * When unset, the threshold is 15% of the model's window or of the max window, whichever is smaller.
	 * When set, this fixed value replaces that share.
	 */
	@Env('N8N_INSTANCE_AI_REFLECTOR_OBSERVATION_TOKENS')
	reflectorObservationTokens?: number;

	/**
	 * Whether n8n Assistant summarizes the conversation into memory during a long turn, between tool calls.
	 * When false, it summarizes only after the turn ends. This keeps the prompt stable within a turn and can improve prompt-cache reuse, but a long turn can then fill the model's context window.
	 */
	@Env('N8N_INSTANCE_AI_MID_RUN_OBSERVATION')
	midRunObservation: boolean = true;

	/**
	 * Largest context window, in tokens, that n8n Assistant uses to set its memory thresholds.
	 * When the model's window is larger, n8n uses this value, so memory starts summarizing earlier on models with very large windows.
	 * Set to 0 to use the model's full window.
	 */
	@Env('N8N_INSTANCE_AI_OBSERVATION_MAX_WINDOW_TOKENS')
	observationMaxWindowTokens: number = 200_000;

	/**
	 * Where n8n Assistant puts its memory summary. One of `system` or `message`.
	 * With `message`, summary updates don't change the system prompt, which improves prompt-cache reuse.
	 */
	@Env('N8N_INSTANCE_AI_OBSERVATION_LOG_PLACEMENT', observationLogPlacementSchema)
	observationLogPlacement: z.infer<typeof observationLogPlacementSchema> = 'message';

	/**
	 * What n8n Assistant does when a memory summary call fails during a turn. One of `disableForRun` or `retry`.
	 * With `retry`, it tries again at the next step.
	 */
	@Env('N8N_INSTANCE_AI_OBSERVATION_FAILURE_POLICY', observationFailurePolicySchema)
	observationFailurePolicy: z.infer<typeof observationFailurePolicySchema> = 'retry';

	/** Maximum memory summary calls after one turn. Each call reads one batch. Set to 0 for no limit. */
	@Env('N8N_INSTANCE_AI_OBSERVER_MAX_BATCHES')
	observerMaxBatches: number = 5;

	/**
	 * When n8n Assistant condenses its memory summary. One of `background` or `afterObserve`.
	 * With `afterObserve`, it condenses only after a turn that added to the summary.
	 */
	@Env('N8N_INSTANCE_AI_REFLECTION_MODE', observationReflectionModeSchema)
	reflectionMode: z.infer<typeof observationReflectionModeSchema> = 'background';

	/**
	 * Whether n8n Assistant can read earlier messages of a conversation that its memory summary replaced.
	 */
	@Env('N8N_INSTANCE_AI_HISTORY_RECALL')
	historyRecall: boolean = true;

	/**
	 * Whether users can connect the n8n Assistant to their browser to view pages and automate
	 * tasks. When set, it overrides the choice in Settings > Assistant, and admins can't change it
	 * there.
	 */
	@Env('N8N_INSTANCE_AI_BROWSER_USE_ENABLED')
	browserUseEnabled: boolean = true;

	/**
	 * Whether the n8n Assistant can run browser tasks in a cloud browser. When set, it overrides
	 * the choice in Settings > Assistant, and admins can't change it there.
	 */
	@Env('N8N_INSTANCE_AI_CLOUD_BROWSER_ENABLED')
	cloudBrowserEnabled: boolean = true;

	/**
	 * Whether the n8n Assistant can run shell commands and code in a sandbox. When set, it
	 * overrides the choice in Settings > Assistant, and admins can't change it there.
	 */
	@Env('N8N_INSTANCE_AI_SANDBOX_ENABLED')
	sandboxEnabled: boolean = false;

	/**
	 * Whether n8n Assistant sandboxes can reach the internet. Set to false to block outbound network access from them. When set, it overrides the choice in Settings > Assistant, and admins can't change it there.
	 * With the shared volume or the prebuilt Daytona snapshot for your n8n version, sandbox setup works without network access.
	 */
	@Env('N8N_INSTANCE_AI_SANDBOX_EGRESS_ENABLED')
	sandboxEgressEnabled: boolean = true;

	/** Sandbox provider: 'n8n-sandbox' for n8n sandbox service, 'daytona' for Daytona-backed containers. */
	@Env('N8N_INSTANCE_AI_SANDBOX_PROVIDER')
	sandboxProvider: string = 'n8n-sandbox';

	/** Daytona API URL (e.g. "http://localhost:3000/api"). */
	@Env('DAYTONA_API_URL')
	daytonaApiUrl: string = '';

	/** Daytona API key for authentication. */
	@Env('DAYTONA_API_KEY')
	daytonaApiKey: string = '';

	/** n8n sandbox service base URL. */
	@Env('N8N_SANDBOX_SERVICE_URL')
	n8nSandboxServiceUrl: string = '';

	/** n8n sandbox service API key. */
	@Env('N8N_SANDBOX_SERVICE_API_KEY')
	n8nSandboxServiceApiKey: string = '';

	/** Docker image for the Daytona sandbox (default: daytonaio/sandbox:0.5.0). */
	@Env('N8N_INSTANCE_AI_SANDBOX_IMAGE')
	sandboxImage: string = 'daytonaio/sandbox:0.5.0';

	/**
	 * Overrides the full Daytona snapshot name used to create sandboxes (e.g.
	 * `n8n/instance-ai:2.27.3`). Defaults to the versioned snapshot derived from the running
	 * n8n version. Only applies in proxy mode; the snapshot must exist or Daytona falls back
	 * to building from the base image.
	 */
	@Env('N8N_INSTANCE_AI_SANDBOX_SNAPSHOT')
	sandboxSnapshot: string = '';

	/** Default command timeout in the sandbox (milliseconds). */
	@Env('N8N_INSTANCE_AI_SANDBOX_TIMEOUT')
	sandboxTimeout: number = 5 * Time.minutes.toMilliseconds;

	/**
	 * Prefix that n8n adds to every Daytona sandbox name and to the `name_prefix` label, for example `eval-ci`.
	 * When sandbox outbound network access is off, the prefix can have at most seven characters, or five for the n8n Assistant v1 runtime, and n8n rejects a longer one.
	 */
	@Env('N8N_INSTANCE_AI_SANDBOX_NAME_PREFIX')
	sandboxNamePrefix: string = '';

	/**
	 * When true, sandboxes are created ephemeral: the provider deletes them once idle instead
	 * of leaving them stopped. Intended for throwaway eval instances so sandboxes don't accumulate.
	 */
	@Env('N8N_INSTANCE_AI_SANDBOX_EPHEMERAL')
	sandboxEphemeral: boolean = false;

	/**
	 * Whether n8n attaches a versioned shared volume to `n8n-sandbox` sandboxes to reuse preinstalled dependencies.
	 * Turn this on only when your sandbox service supports shared volumes.
	 */
	@Env('N8N_INSTANCE_AI_SANDBOX_SHARED_VOLUME_ENABLED')
	sandboxSharedVolumeEnabled: boolean = false;

	/**
	 * Whether n8n automatically downloads, verifies, and publishes the versioned shared volume to your `n8n-sandbox` service.
	 * n8n checks every 15 minutes and publishes the volume when your service doesn't have it yet.
	 * Takes effect only when `N8N_INSTANCE_AI_SANDBOX_SHARED_VOLUME_ENABLED` is `true` and your sandbox API key has permission to publish shared volumes.
	 */
	@Env('N8N_INSTANCE_AI_SANDBOX_SHARED_VOLUME_AUTO_PROVISIONING')
	sandboxSharedVolumeAutoProvisioning: boolean = false;

	/**
	 * Location of the shared volume archive that n8n publishes, as an `https:` or `file:` URL, for example `file:///data/n8n-assistant-3.6.0.tar.gz`.
	 * n8n reads the signature from the same location with `.sigstore.json` added to the path, and publishes the archive only when the signature matches this n8n version, so update it when you upgrade n8n.
	 * When unset, n8n downloads the archive for its own CPU architecture from the GitHub release of its version.
	 */
	@Env('N8N_INSTANCE_AI_SANDBOX_SHARED_VOLUME_AUTO_PROVISIONING_LOCATION')
	sandboxSharedVolumeAutoProvisioningLocation: string = '';

	/**
	 * Set to true only on a throwaway instance that runs n8n Assistant evaluations. It turns on
	 * the evaluation API routes and lets an evaluation reset Remove Duplicates history between
	 * scenarios. Feature flags then come only from their defaults and environment overrides.
	 */
	@Env('N8N_INSTANCE_AI_EVAL_INSTANCE')
	evalInstance: boolean = false;

	/**
	 * Minutes an idle Daytona sandbox waits before it is stopped. Default 15 minutes.
	 * `0` disables auto-stop (the sandbox stays running).
	 */
	@Env('N8N_INSTANCE_AI_SANDBOX_AUTO_STOP_MINUTES')
	sandboxAutoStopMinutes: number = 15;

	/**
	 * Minutes a stopped Daytona sandbox waits before it is archived to cold storage.
	 * Default 1 hour. `0` uses Daytona's maximum interval.
	 */
	@Env('N8N_INSTANCE_AI_SANDBOX_AUTO_ARCHIVE_MINUTES')
	sandboxAutoArchiveMinutes: number = 60;

	/**
	 * Minutes a stopped Daytona sandbox waits before it is deleted. Default 7 days. A negative
	 * value disables auto-delete; `0` deletes on stop. Ignored when {@link sandboxEphemeral} is true.
	 */
	@Env('N8N_INSTANCE_AI_SANDBOX_AUTO_DELETE_MINUTES')
	sandboxAutoDeleteMinutes: number = 7 * 24 * 60;

	/**
	 * Skew (milliseconds) used to proactively refresh the Daytona proxy JWT before it expires.
	 * Refresh fires when the cached token's remaining lifetime falls below this threshold.
	 * Only used in proxy mode (when a `getAuthToken` callback is configured); ignored for static API keys.
	 */
	@Env('N8N_INSTANCE_AI_DAYTONA_TOKEN_REFRESH_SKEW_MS')
	daytonaTokenRefreshSkewMs: number = 5 * Time.minutes.toMilliseconds;

	/** How long to keep completed workflow-builder sandboxes warm for follow-up fixes. 0 = disabled. */
	@Env('N8N_INSTANCE_AI_BUILDER_SANDBOX_TTL_MS')
	builderSandboxTtlMs: number = 15 * Time.minutes.toMilliseconds;

	/** Brave Search API key for web search. No key = search + research agent disabled. */
	@Env('INSTANCE_AI_BRAVE_SEARCH_API_KEY')
	braveSearchApiKey: string = '';

	/** SearXNG instance URL for web search (e.g. "http://searxng:8080"). Empty = disabled. No API key needed. */
	@Env('N8N_INSTANCE_AI_SEARXNG_URL')
	searxngUrl: string = '';

	/**
	 * Whether the n8n Assistant can fetch pages from n8n's built-in list of about 140 documentation sites without asking the user first.
	 * Set to false to make these sites follow the Fetch URLs permission in Settings > Assistant, like any other site.
	 */
	@Env('N8N_INSTANCE_AI_DEFAULT_TRUSTED_DOMAINS_ENABLED')
	defaultTrustedDomainsEnabled: boolean = true;

	/**
	 * Comma-separated list of extra domains that the n8n Assistant can fetch pages from without asking the user first, for example `docs.example.com,wiki.example.com`.
	 * Each domain includes its subdomains. To use only your own list, also set `N8N_INSTANCE_AI_DEFAULT_TRUSTED_DOMAINS_ENABLED` to false.
	 */
	@Env('N8N_INSTANCE_AI_TRUSTED_DOMAINS')
	trustedDomains: CommaSeparatedStringArray<string> = [];

	/** Conversation thread TTL in days. Threads older than this are auto-expired. 0 = no expiration. */
	@Env('N8N_INSTANCE_AI_THREAD_TTL_DAYS')
	threadTtlDays: number = 30;

	/**
	 * How many days n8n keeps the usage records of the n8n Assistant, such as
	 * message counts and token counts. The records don't contain message text.
	 * n8n deletes older records once a day. Set to 0 to keep them forever.
	 */
	@Env('N8N_INSTANCE_AI_USAGE_MAX_AGE_DAYS')
	usageMaxAgeDays: number = 365;

	/** Interval in milliseconds between scheduled pruning runs. 0 = disabled. */
	@Env('N8N_INSTANCE_AI_PRUNE_INTERVAL')
	pruneInterval: number = 1 * Time.hours.toMilliseconds;

	/** Retention period in milliseconds for stale native persistence checkpoints before pruning. */
	@Env('N8N_INSTANCE_AI_SNAPSHOT_RETENTION')
	snapshotRetention: number = 24 * Time.hours.toMilliseconds;

	/** Retention period in milliseconds for expired checkpoint tombstones before they are hard-deleted. Must exceed snapshotRetention. 0 = never hard-delete. */
	@Env('N8N_INSTANCE_AI_CHECKPOINT_GC_RETENTION')
	checkpointGcRetention: number = 7 * Time.days.toMilliseconds;

	/** Timeout in milliseconds for HITL confirmation requests. 0 = no timeout. */
	@Env('N8N_INSTANCE_AI_CONFIRMATION_TIMEOUT')
	confirmationTimeout: number = 24 * Time.hours.toMilliseconds;

	/** Capture orchestrator LLM steps and workflow code snapshots for the dev debug panel. */
	@Env('N8N_INSTANCE_AI_RUN_DEBUG_ENABLED')
	runDebugEnabled: boolean = false;

	/** Enable extended thinking / reasoning for the orchestrator agent. */
	@Env('N8N_INSTANCE_AI_THINKING_ENABLED')
	thinkingEnabled: boolean = true;

	/**
	 * Maximum number of output tokens, thinking tokens included, for each request the n8n Assistant sends to its main model. Set to 0 to let n8n choose the limit automatically.
	 * When the value is above the model's limit, n8n lowers it for a Claude model that it recognizes by name, and other endpoints can reject the request.
	 */
	@Env('N8N_INSTANCE_AI_MAX_OUTPUT_TOKENS', nonnegativeIntSchema)
	maxOutputTokens: number = 0;

	/**
	 * Pin every Instance AI run on this instance to one published prompt profile
	 * (e.g. `concise@1`). Empty keeps the backend experiment assignment.
	 *
	 * Instance-wide on purpose, so the two system prompts never fragment the
	 * prompt cache within one instance. A request-level `promptVersion` and a
	 * value already selected for the thread both still win, so an eval keeps the
	 * profile it pinned. Checkpoints do not store this pin, so a suspended run
	 * that resumes after you change it uses the new value. An unknown version
	 * fails the run, and n8n keeps serving everything else.
	 */
	@Env('N8N_INSTANCE_AI_PROMPT_VERSION')
	promptVersion: string = '';

	/**
	 * Force-enable the node-usage context surface for Instance AI — the `node-usage` action and
	 * the `nodeTypes` filter on `list_workflows`.
	 *
	 * Operator-level override of the PostHog rollout flag (`109_instance_ai_node_usage`). Cannot
	 * force-disable: setting this to `false` falls back to PostHog. Gated on its own rather than
	 * with any other context surface, so a measurement can tell which one moved a result.
	 */
	@Env('N8N_INSTANCE_AI_NODE_USAGE_ENABLED')
	nodeUsageEnabled: boolean = false;

	/**
	 * Max orchestrator runs executing concurrently on this process. A new user turn over
	 * the cap is refused with HTTP 429; resumes and internal follow-up runs are always
	 * admitted so an in-flight conversation is never stranded.
	 *
	 * `-1` (the default) means unlimited
	 *
	 * Size it against memory rather than throughput: measured peak is ~600MB
	 * base plus ~20MB per concurrent run. The unit is the user turn, so sub-agents are
	 * capped separately rather than counted here.
	 *
	 * Counts executing runs only. A suspended run keeps its agent in memory but releases
	 * its slot, so leave headroom for threads that wait on an approval card.
	 */
	@Env('N8N_INSTANCE_AI_MAX_CONCURRENT_RUNS', concurrencyLimitSchema)
	maxConcurrentRuns: number = -1;

	/**
	 * Max orchestrator runs one user may have executing at once, across all their threads.
	 * Bounds credit overshoot: usage is only claimed when a run segment ends, so every run
	 * a user can start in parallel is one more run's worth of spend that can land after
	 * they cross quota.
	 *
	 * `-1` (the default) means unlimited.
	 *
	 * Counts executing runs only, a HITL-suspended run spends nothing while it waits,
	 * and counting those would lock a user out for the whole confirmation timeout.
	 */
	@Env('N8N_INSTANCE_AI_MAX_CONCURRENT_RUNS_PER_USER', concurrencyLimitSchema)
	maxConcurrentRunsPerUser: number = -1;

	/**
	 * Max background sub-agent tasks running concurrently on this process, across all
	 * threads. Guards the fan-out case the per-thread limit misses: a handful of runs each
	 * spawning their full complement of sub-agents. A spawn over the cap fails as a tool
	 * error, which the orchestrator handles by doing the work inline or retrying later.
	 *
	 * `-1` (the default) means unlimited.
	 *
	 * The per-thread constant limit of MAX_CONCURRENT_BACKGROUND_TASKS_PER_THREAD (5) applies regardless.
	 */
	@Env('N8N_INSTANCE_AI_MAX_CONCURRENT_SUB_AGENTS', concurrencyLimitSchema)
	maxConcurrentSubAgents: number = -1;

	// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
	/**
	 * For testing only. Minutes before the unpublished workflows reminder can open again for
	 * the same user. Set a few minutes on a test instance to see the reminder again without
	 * waiting days.
	 */
	@Env('N8N_UNPUBLISHED_WORKFLOWS_REMINDER_INTERVAL_MINUTES', z.coerce.number().int().min(1))
	unpublishedWorkflowsReminderIntervalMinutes: number = 3 * 24 * 60;
	// EOF Experiment cleanup
}

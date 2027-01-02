import { INSTANCE_AI_THREAD_SOURCES, type InstanceAiThreadSource } from '@n8n/api-types';

export const INSTANCE_AI_VIEW = 'InstanceAi';
export const INSTANCE_AI_THREAD_VIEW = 'InstanceAiThread';
/** The session timeline of an Assistant agent thread. */
export const INSTANCE_AI_THREAD_SESSION_VIEW = 'InstanceAiThreadSession';
export const INSTANCE_AI_THREADS_VIEW = 'InstanceAiThreads';
export { INSTANCE_AI_SETTINGS_VIEW } from '@n8n/frontend-constants/instance-ai';
export const INSTANCE_AI_PROJECT_ID_QUERY = 'projectId';
export const INSTANCE_AI_APP_ID_QUERY = 'appId';
export const INSTANCE_AI_PENDING_APP_ID_QUERY = 'pendingAppId';
/** Entry-point source carried into the empty view when a hand-off can't create a thread yet. */
export const INSTANCE_AI_SOURCE_QUERY = 'source';

/** Brand names, deliberately not translated; single source for dialogs and settings rows. */
export const SANDBOX_PROVIDER_LABELS = {
	daytona: 'Daytona',
	'n8n-sandbox': 'n8n Sandbox Service',
} as const;

/** The env var behind each admin switch. When set, it wins over the saved value. */
export const INSTANCE_AI_SWITCH_ENV_VARS = {
	enabled: 'N8N_INSTANCE_AI_ENABLED',
	sandboxEnabled: 'N8N_INSTANCE_AI_SANDBOX_ENABLED',
	sandboxEgressEnabled: 'N8N_INSTANCE_AI_SANDBOX_EGRESS_ENABLED',
	browserUseEnabled: 'N8N_INSTANCE_AI_BROWSER_USE_ENABLED',
	cloudBrowserEnabled: 'N8N_INSTANCE_AI_CLOUD_BROWSER_ENABLED',
	mcpAccessEnabled: 'N8N_INSTANCE_AI_MCP_ACCESS_ENABLED',
} as const;

/** The env var that sets approval settings. A setting it lists wins over the saved value. */
export const INSTANCE_AI_PERMISSIONS_ENV_VAR = 'N8N_INSTANCE_AI_PERMISSIONS';

/** The env var that sets whether n8n can train models on Assistant traces. */
export const MODEL_TRAINING_ENV_VAR = 'N8N_AI_ALLOW_MODEL_TRAINING';

export type InstanceAiEnvManagedSwitch = keyof typeof INSTANCE_AI_SWITCH_ENV_VARS;

export function isInstanceAiEnvManagedSwitch(key: string): key is InstanceAiEnvManagedSwitch {
	return key in INSTANCE_AI_SWITCH_ENV_VARS;
}

export type InstanceAiConnectionKind = 'model' | 'sandbox' | 'search';
export const INSTANCE_AI_NEW_VIEW = 'InstanceAiNew';
/** Offers "Set up automatically" (Browser Use) on the credential setup card. Off until the option ships again. */
export const INSTANCE_AI_BROWSER_CREDENTIAL_SETUP_ENABLED = false;
export const INSTANCE_AI_AGENT_BUILDER_TARGET_METADATA_KEY = 'instanceAiAgentBuilderTarget';
export const INSTANCE_AI_AGENT_PREVIEW_VIEW_METADATA_KEY = 'instanceAiAgentPreviewView';
/** Mirrors `AGENT_PREVIEW_SESSION_METADATA_KEY` in `@n8n/instance-ai`. */
export const INSTANCE_AI_AGENT_PREVIEW_SESSION_METADATA_KEY = 'instanceAiAgentPreviewSession';
/**
 * A new-agent artifact the user opened but has not configured yet, so no agent
 * row exists. Carries the id minted for it, which whichever path persists the
 * agent first creates it under. Mirrors `PENDING_AGENT_METADATA_KEY` in
 * `@n8n/instance-ai`.
 */
export const INSTANCE_AI_PENDING_AGENT_METADATA_KEY = 'instanceAiPendingAgentTarget';
/** Every agent the model has addressed in this conversation. Mirrors `REGISTRY_METADATA_KEY` in `agent-target-binding.ts` (backend-only). */
export const INSTANCE_AI_AGENT_BUILDER_TARGETS_METADATA_KEY = 'instanceAiAgentBuilderTargets';
export const NEW_CONVERSATION_TITLE = 'New conversation';
/** Opening message of a hand-off that asks the Assistant to fix a failed execution. */
export const EXECUTION_FAILED_HANDOFF_MESSAGE =
	'The execution failed. Look into what went wrong and help me fix it.';
export {
	AI_GATEWAY_MANAGED_TAG,
	INSTANCE_AI_APP_TARGETS_METADATA_KEY,
	INSTANCE_AI_MCP_SERVER_TARGET_METADATA_KEY,
	INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY,
} from '@n8n/api-types';
export const BROWSER_USE_CONNECTION_TYPE = 'browser-use';

export const BROWSER_USE_EXTENSION_ID = 'cegmdpndekdfpnafgacidejijecomlhh';
export const CHROME_EXTENSION_URL = `https://chromewebstore.google.com/detail/n8n-browser-use/${BROWSER_USE_EXTENSION_ID}`;

const INSTANCE_AI_THREAD_SOURCE_SET: ReadonlySet<string> = new Set(INSTANCE_AI_THREAD_SOURCES);

export function isInstanceAiThreadSource(value: unknown): value is InstanceAiThreadSource {
	return typeof value === 'string' && INSTANCE_AI_THREAD_SOURCE_SET.has(value);
}

const INSTANCE_AI_CHAT_ROUTE_NAMES: ReadonlySet<string> = new Set([
	INSTANCE_AI_VIEW,
	INSTANCE_AI_THREAD_VIEW,
	INSTANCE_AI_THREAD_SESSION_VIEW,
	INSTANCE_AI_THREADS_VIEW,
	INSTANCE_AI_NEW_VIEW,
]);

/**
 * True while the route stays inside the chat module. Teardown hooks check this
 * because entering the module can transiently remount its layout, and a remount
 * must not be mistaken for a real route exit.
 */
export function isInstanceAiChatRoute(name: unknown): boolean {
	return typeof name === 'string' && INSTANCE_AI_CHAT_ROUTE_NAMES.has(name);
}

const NODE_CHIP_REMOVAL_KEYS: ReadonlySet<string> = new Set(['Delete', 'Backspace', 'x']);

export function isNodeChipRemovalKey(key: string): boolean {
	return NODE_CHIP_REMOVAL_KEYS.has(key);
}

export const INSTANCE_AI_BROWSER_USE_SETUP_MODAL_KEY = 'instanceAiBrowserUseSetup';
export const INSTANCE_AI_TOOLS_CONNECTION_MODAL_KEY = 'instanceAiToolsConnection';

/** The personal settings query parameter that opens the list of saved browser logins. */
export const SAVED_LOGINS_QUERY = 'savedLogins';

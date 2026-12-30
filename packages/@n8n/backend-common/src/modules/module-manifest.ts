/**
 * A requirement from before the manifest. An instance can already run without the required module,
 * so n8n starts and logs a warning. Do not add new ones.
 */
export interface LegacyRequirement<Name extends string = string> {
	module: Name;
	/**
	 * What happens when `N8N_DISABLED_MODULES` names the required module:
	 * - `warn`: it is off, and the dependent module runs without it.
	 * - `keep`: it stays on.
	 */
	legacy: 'warn' | 'keep';
}

/** What a backend module needs from the module system. */
export interface ModuleSpec<Name extends string = string> {
	/** Runs unless `N8N_DISABLED_MODULES` names it. Other modules need `N8N_ENABLED_MODULES`. */
	default?: boolean;
	/**
	 * Modules that this module cannot work without. They start first. n8n does not start when this
	 * module is on and one of them is off.
	 */
	requires?: ReadonlyArray<Name | LegacyRequirement<Name>>;
	/**
	 * Modules that this module uses when they are on. They start first. This module must work
	 * without them, so check `ModuleRegistry.isActive` before use.
	 */
	optional?: readonly Name[];
}

/** Checks at compile time that each dependency names a module of the manifest. */
const defineModules = <const Name extends string>(
	specs: Record<Name, ModuleSpec<NoInfer<Name>>>,
): Readonly<Record<Name, ModuleSpec<Name>>> => specs;

/**
 * Every backend module and its dependencies. A dependency starts before its dependents. Between
 * modules without a dependency, the order of this list applies.
 */
export const MODULE_MANIFEST = defineModules({
	// Leads: it registers the enforcement implementation that runs the checks of every policy feature.
	'policy-infrastructure': { default: true },
	// Binds the inbound-auth contracts that later modules inject. An unbound abstract constructor
	// parameter resolves to `undefined` in the container, so this module starts before every consumer.
	'inbound-auth-core': { default: true },
	insights: { default: true },
	'external-secrets': { default: true },
	'community-packages': { default: true },
	'data-table': { default: true },
	'oauth-server': { default: true, requires: [{ module: 'inbound-auth-core', legacy: 'warn' }] },
	skills: { default: true },
	'mcp-registry': { default: true },
	'mcp-guard': { default: true },
	'type-availability-policies': {
		default: true,
		requires: [{ module: 'community-packages', legacy: 'warn' }],
	},
	otel: { default: true },
	knowledge: { default: true },
	// Agents keep their skills in the skills module. `settings()` reads `isActive('knowledge')`, and a
	// module counts as active only after its own init.
	agents: {
		default: true,
		requires: [
			{ module: 'skills', legacy: 'keep' },
			{ module: 'mcp-registry', legacy: 'warn' },
			{ module: 'mcp-guard', legacy: 'warn' },
			{ module: 'type-availability-policies', legacy: 'warn' },
			{ module: 'otel', legacy: 'warn' },
		],
		optional: ['knowledge'],
	},
	// The custom MCP servers runtime uses the registry of oauth-server too.
	'mcp-servers': {
		default: true,
		requires: [
			{ module: 'agents', legacy: 'warn' },
			{ module: 'knowledge', legacy: 'warn' },
			{ module: 'mcp-registry', legacy: 'warn' },
			{ module: 'skills', legacy: 'warn' },
		],
		optional: ['oauth-server'],
	},
	// Off by default. In this position, because a module below requires it.
	'engine-v2': { requires: [{ module: 'data-table', legacy: 'warn' }] },
	'dynamic-credentials': { default: true },
	// Off by default. In this position, because a module below requires it.
	apps: {
		requires: [
			{ module: 'agents', legacy: 'warn' },
			{ module: 'data-table', legacy: 'warn' },
			{ module: 'dynamic-credentials', legacy: 'warn' },
		],
	},
	inbox: { default: true },
	'breaking-changes': { default: true },
	'instance-ai': {
		default: true,
		requires: [
			{ module: 'agents', legacy: 'warn' },
			{ module: 'data-table', legacy: 'warn' },
			{ module: 'mcp-servers', legacy: 'warn' },
			{ module: 'mcp-registry', legacy: 'warn' },
			{ module: 'knowledge', legacy: 'warn' },
			{ module: 'engine-v2', legacy: 'warn' },
			{ module: 'apps', legacy: 'warn' },
			{ module: 'inbox', legacy: 'warn' },
			{ module: 'breaking-changes', legacy: 'warn' },
		],
		optional: ['skills'],
	},
	// Registers a protected resource with the registry of oauth-server on init.
	mcp: {
		default: true,
		requires: [
			{ module: 'skills', legacy: 'warn' },
			{ module: 'community-packages', legacy: 'warn' },
			{ module: 'mcp-servers', legacy: 'warn' },
			{ module: 'data-table', legacy: 'warn' },
			{ module: 'instance-ai', legacy: 'warn' },
			{ module: 'agents', legacy: 'warn' },
			{ module: 'mcp-registry', legacy: 'warn' },
			{ module: 'breaking-changes', legacy: 'warn' },
		],
		optional: ['oauth-server'],
	},
	// Registers the client of each account at the OAuth server and checks that the module is active.
	'service-accounts': { default: true, optional: ['oauth-server'] },
	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	'mcp-discovery': { default: true, requires: [{ module: 'oauth-server', legacy: 'warn' }] },
	provisioning: { default: true },
	redaction: { default: true },
	'source-control': {
		default: true,
		requires: [
			{ module: 'data-table', legacy: 'warn' },
			{ module: 'redaction', legacy: 'warn' },
		],
	},
	'sso-oidc': {
		default: true,
		requires: [
			{ module: 'inbound-auth-core', legacy: 'warn' },
			{ module: 'provisioning', legacy: 'warn' },
		],
	},
	'sso-saml': {
		default: true,
		requires: [
			{ module: 'inbound-auth-core', legacy: 'warn' },
			{ module: 'provisioning', legacy: 'warn' },
		],
	},
	'log-streaming': { default: true },
	ldap: { default: true },
	'quick-connect': { default: true },
	'workflow-builder': { default: true },
	favorites: { default: true },
	'instance-registry': { default: true },
	'token-exchange': { default: true },
	'instance-version-history': { default: true },
	'encryption-key-manager': { default: true },
	'oauth-jwe': { default: true },
	'n8n-packages': {
		default: true,
		requires: [
			{ module: 'agents', legacy: 'warn' },
			{ module: 'skills', legacy: 'warn' },
			{ module: 'data-table', legacy: 'warn' },
		],
	},
	'runtime-credentials': { default: true },
	'workflow-reviews': { default: true, requires: [{ module: 'inbox', legacy: 'warn' }] },
	promotions: {
		default: true,
		requires: [
			{ module: 'n8n-packages', legacy: 'warn' },
			{ module: 'data-table', legacy: 'warn' },
			{ module: 'source-control', legacy: 'warn' },
			{ module: 'inbox', legacy: 'warn' },
		],
	},
	// The startup scan reads agents when `isActive('agents')`.
	'hardening-rules': { default: true, optional: ['agents'] },
	'agent-evals': {
		default: true,
		requires: [
			{ module: 'agents', legacy: 'warn' },
			{ module: 'instance-ai', legacy: 'warn' },
			{ module: 'data-table', legacy: 'warn' },
			{ module: 'mcp-guard', legacy: 'warn' },
		],
	},
	scim: { default: true },
	'execution-ledger': { default: true },
	'execution-limits': { default: true, optional: ['execution-ledger'] },
	'custom-fields': { default: true },

	// Off by default
	// Deprecated. Opt in with N8N_ENABLED_MODULES=chat-hub.
	'chat-hub': {},
	'instance-reporting': { requires: [{ module: 'insights', legacy: 'warn' }] },
	'durable-leases': {},
	'model-usage': {},
	'model-catalog': {},
});

export type ModuleName = keyof typeof MODULE_MANIFEST;

export const MODULE_NAMES = Object.keys(MODULE_MANIFEST) as ModuleName[];

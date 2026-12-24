/** What a backend module needs from the module system. */
export interface ModuleSpec<Name extends string = string> {
	/** Runs unless `N8N_DISABLED_MODULES` names it. Other modules need `N8N_ENABLED_MODULES`. */
	default?: boolean;
	/**
	 * Modules that this module cannot work without. They start first, and they stay on while this
	 * module is on, also when `N8N_DISABLED_MODULES` names them.
	 */
	requires?: readonly Name[];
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
	'oauth-server': { default: true },
	// Registers a protected resource with the registry of oauth-server on init.
	mcp: { default: true, optional: ['oauth-server'] },
	// The custom MCP servers runtime uses the registry of oauth-server too.
	'mcp-servers': { default: true, optional: ['oauth-server'] },
	// Registers the client of each account at the OAuth server and checks that the module is active.
	'service-accounts': { default: true, optional: ['oauth-server'] },
	// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
	'mcp-discovery': { default: true },
	provisioning: { default: true },
	'breaking-changes': { default: true },
	'source-control': { default: true },
	'dynamic-credentials': { default: true },
	'sso-oidc': { default: true },
	'sso-saml': { default: true },
	'log-streaming': { default: true },
	ldap: { default: true },
	'quick-connect': { default: true },
	'workflow-builder': { default: true },
	favorites: { default: true },
	redaction: { default: true },
	'instance-registry': { default: true },
	otel: { default: true },
	'token-exchange': { default: true },
	'instance-version-history': { default: true },
	'encryption-key-manager': { default: true },
	'oauth-jwe': { default: true },
	'n8n-packages': { default: true },
	'runtime-credentials': { default: true },
	'mcp-registry': { default: true },
	'mcp-guard': { default: true },
	'workflow-reviews': { default: true },
	inbox: { default: true },
	promotions: { default: true },
	skills: { default: true },
	'instance-ai': { default: true, optional: ['skills'] },
	knowledge: { default: true },
	// Agents keep their skills in the skills module. `settings()` reads `isActive('knowledge')`, and a
	// module counts as active only after its own init.
	agents: { default: true, requires: ['skills'], optional: ['knowledge'] },
	// The startup scan reads agents when `isActive('agents')`.
	'hardening-rules': { default: true, optional: ['agents'] },
	'agent-evals': { default: true },
	scim: { default: true },
	'type-availability-policies': { default: true },
	'execution-ledger': { default: true },
	'execution-limits': { default: true, optional: ['execution-ledger'] },
	'custom-fields': { default: true },

	// Off by default
	// Deprecated. Opt in with N8N_ENABLED_MODULES=chat-hub.
	'chat-hub': {},
	'engine-v2': {},
	'instance-reporting': {},
	apps: {},
	'durable-leases': {},
	'model-usage': {},
	'model-catalog': {},
});

export type ModuleName = keyof typeof MODULE_MANIFEST;

export const MODULE_NAMES = Object.keys(MODULE_MANIFEST) as ModuleName[];

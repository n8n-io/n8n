import type { Scope } from './types.ee';

export const DEFAULT_OPERATIONS = ['create', 'read', 'update', 'delete', 'list'] as const;

export const RESOURCES = {
	agent: [
		...DEFAULT_OPERATIONS,
		'execute',
		'publish',
		'unpublish',
		'manage',
		'export',
		'import',
	] as const,
	aiAssistant: ['manage'] as const,
	// AI prompt preferences. `aiPreference`: instance-wide rows and other users' rows.
	// `projectAiPreference`: rows of a project. A user's own rows need no scope.
	aiPreference: [...DEFAULT_OPERATIONS, 'manage'] as const,
	projectAiPreference: [...DEFAULT_OPERATIONS] as const,
	// Skills. `skill`: instance skills. `projectSkill`: the skills of a project and of
	// its agents.
	skill: [...DEFAULT_OPERATIONS, 'manage'] as const,
	projectSkill: [...DEFAULT_OPERATIONS] as const,
	annotationTag: [...DEFAULT_OPERATIONS] as const,
	app: [...DEFAULT_OPERATIONS] as const,
	auditLogs: ['manage'] as const,
	banner: ['dismiss'] as const,
	community: ['register'] as const,
	communityPackage: ['install', 'uninstall', 'update', 'list', 'manage'] as const,
	// `use` is global-only by construction: it means "may use any credential on the
	// instance in a workflow, without being a member of its project". It is never a
	// per-credential or per-project right, so it stays out of every PROJECT_* scope
	// set and out of API_KEY_RESOURCES.
	credential: [
		'share',
		'unshare',
		'shareGlobally',
		'move',
		'connect',
		'createEndUser',
		'manageInstance',
		'use',
		...DEFAULT_OPERATIONS,
	] as const,
	credentialTypePolicy: ['manage'] as const,
	externalSecretsProvider: ['sync', ...DEFAULT_OPERATIONS] as const,
	externalSecret: ['list'] as const,
	eventBusDestination: ['test', ...DEFAULT_OPERATIONS] as const,
	ldap: ['sync', 'manage'] as const,
	license: ['manage'] as const,
	logStreaming: ['manage'] as const,
	nodeTypePolicy: ['manage'] as const,
	orchestration: ['read', 'list', 'manage'] as const,
	// `manageMembers` gates changes to a project's membership list: adding a member
	// with a role, changing a member's role, and removing a member. Kept separate
	// from `update` so a role can edit project details without being able to
	// hand out project roles.
	project: [...DEFAULT_OPERATIONS, 'export', 'manageMembers'] as const,
	saml: ['manage'] as const,
	securityAudit: ['generate'] as const,
	securitySettings: ['manage'] as const,
	sourceControl: ['pull', 'push', 'manage', 'read'] as const,
	promotions: [
		'manageProviders',
		'readProviders',
		'manageEnvironments',
		'readEnvironments',
		'promote',
		'apply',
		'readReviews',
		'approveReviews',
	] as const,
	customField: ['create', 'read', 'update', 'delete', 'list'] as const,
	tag: [...DEFAULT_OPERATIONS] as const,
	user: [
		'resetPassword',
		'changeRole',
		'changeLocale',
		'enforceMfa',
		'generateInviteLink',
		...DEFAULT_OPERATIONS,
	] as const,
	variable: [...DEFAULT_OPERATIONS] as const,
	projectVariable: [...DEFAULT_OPERATIONS] as const,
	workersView: ['manage'] as const,
	workflow: [
		'share',
		'unshare',
		'execute',
		'execute-chat',
		'export',
		'import',
		'move',
		'activate',
		'deactivate',
		'publish',
		'unpublish',
		'enableRedaction',
		'disableRedaction',
		...DEFAULT_OPERATIONS,
	] as const,
	folder: [...DEFAULT_OPERATIONS, 'move'] as const,
	insights: ['list', 'read'] as const,
	oidc: ['manage'] as const,
	provisioning: ['manage'] as const,
	scim: ['manage'] as const,
	dataTable: [
		...DEFAULT_OPERATIONS,
		'readRow',
		'writeRow',
		'readColumn',
		'writeColumn',
		'listProject',
	] as const,
	execution: ['delete', 'read', 'retry', 'list', 'get', 'reveal'] as const,
	executionLimit: ['read', 'update'] as const,
	projectExecutionLimit: ['read', 'update'] as const,
	modelUsage: ['read'] as const,
	testRun: ['read', 'list'] as const,
	workflowTags: ['update', 'list'] as const,
	role: ['manage', 'read', 'manageProject', 'list'] as const,
	mcp: ['manage', 'oauth'] as const,
	mcpApiKey: ['create', 'rotate'] as const,
	// Custom MCP servers of a project. `mcp` is the instance MCP. `connect` lets a person
	// connect an AI client to a server. `manage` lets an instance admin enable or disable the feature.
	mcpServer: [...DEFAULT_OPERATIONS, 'connect', 'manage', 'publish'] as const,
	chatHub: ['manage', 'message'] as const,
	chatHubAgent: [...DEFAULT_OPERATIONS] as const,
	breakingChanges: ['list', 'migrate'] as const,
	apiKey: ['manage', 'create', 'update'] as const,
	encryptionKey: ['manage'] as const,
	credentialResolver: [...DEFAULT_OPERATIONS] as const,
	instanceAi: ['message', 'manage', 'gateway', 'viewUsage'] as const,
	roleMappingRule: [...DEFAULT_OPERATIONS] as const,
	otel: ['manage'] as const,
	workflowSettings: ['manage'] as const,
	trustedSource: [...DEFAULT_OPERATIONS] as const,
	serviceAccount: ['create', 'read', 'update', 'delete', 'list'] as const,
} as const;

export const API_KEY_RESOURCES = {
	agent: [
		'export',
		'import',
		'read',
		'list',
		'create',
		'update',
		'publish',
		'unpublish',
		'delete',
		'execute',
	] as const,
	aiPreference: ['import', 'export', 'read', 'list', 'create', 'update', 'delete'] as const,
	skill: ['import', 'export', 'read', 'list', 'create', 'update', 'delete'] as const,
	tag: [...DEFAULT_OPERATIONS] as const,
	customField: ['create', 'read', 'update', 'delete', 'list'] as const,
	workflow: [
		...DEFAULT_OPERATIONS,
		'move',
		'activate',
		'deactivate',
		'export',
		'import',
		'execute',
	] as const,
	variable: ['create', 'update', 'delete', 'list'] as const,
	securityAudit: ['generate'] as const,
	securitySettings: ['manage'] as const,
	saml: ['manage'] as const,
	oidc: ['manage'] as const,
	otel: ['manage'] as const,
	instanceAi: ['manage', 'viewUsage'] as const,
	ldap: ['manage', 'sync'] as const,
	project: ['create', 'update', 'delete', 'list', 'export', 'manageMembers'] as const,
	user: ['read', 'list', 'create', 'changeRole', 'changeLocale', 'delete'] as const,
	execution: ['delete', 'read', 'retry', 'list', 'stop'] as const,
	executionLimit: ['read', 'update'] as const,
	testRun: ['read', 'list', 'create', 'cancel'] as const,
	credential: ['create', 'read', 'update', 'move', 'delete', 'list'] as const,
	eventBusDestination: ['test', 'create', 'read', 'update', 'delete', 'list'] as const,
	sourceControl: ['pull', 'push', 'read'] as const,
	promotions: [
		'manageProviders',
		'readProviders',
		'manageEnvironments',
		'readEnvironments',
		'promote',
		'apply',
		'readReviews',
	] as const,
	workflowTags: ['update', 'list'] as const,
	executionTags: ['update', 'list'] as const,
	communityPackage: ['install', 'uninstall', 'update', 'list'] as const,
	dataTable: ['create', 'read', 'update', 'delete', 'list'] as const,
	dataTableRow: ['create', 'read', 'update', 'delete', 'upsert'] as const,
	dataTableColumn: ['create', 'read', 'delete', 'update'] as const,
	folder: ['create', 'delete', 'read', 'update', 'list'] as const,
	insights: ['read'] as const,
	role: ['manage', 'manageProject', 'list', 'read'] as const,
	roleMappingRule: ['create', 'delete', 'list', 'update'] as const,
	nodeTypePolicy: ['manage'] as const,
	credentialTypePolicy: ['manage'] as const,
} as const;

export const GLOBAL_OWNER_ROLE_SLUG = 'global:owner';
export const GLOBAL_ADMIN_ROLE_SLUG = 'global:admin';
export const GLOBAL_MEMBER_ROLE_SLUG = 'global:member';
export const GLOBAL_CHAT_USER_ROLE_SLUG = 'global:chatUser';
export const GLOBAL_AGENT_ROLE_SLUG = 'global:agent';
/**
 * Global roles that only n8n sets. No invite, role change, SSO claim or
 * role-mapping rule can assign them.
 */
export const RESERVED_GLOBAL_ROLE_SLUGS = [GLOBAL_OWNER_ROLE_SLUG, GLOBAL_AGENT_ROLE_SLUG] as const;
/**
 * The only scopes that a custom global role may hold to be given to a service
 * account. A role with any other scope is refused. A scope that a later version
 * adds is refused until it is added here.
 *
 * Left out on purpose: managing people, roles and service accounts, API keys
 * (a service account never holds one), and the sign-in setup (SAML, LDAP).
 */
export const SERVICE_ACCOUNT_ALLOWED_SCOPES = [
	// Apps, MCP servers and AI
	'aiAssistant:manage',
	'aiPreference:create',
	'aiPreference:delete',
	'aiPreference:list',
	'aiPreference:manage',
	'aiPreference:read',
	'aiPreference:update',
	'app:create',
	'app:delete',
	'app:list',
	'app:read',
	'app:update',
	'chatHub:manage',
	'chatHub:message',
	'instanceAi:gateway',
	'instanceAi:manage',
	'instanceAi:message',
	'mcp:manage',
	'mcp:oauth',
	'mcpServer:create',
	'mcpServer:delete',
	'mcpServer:list',
	'mcpServer:manage',
	'mcpServer:publish',
	'mcpServer:read',
	'mcpServer:update',
	'skill:create',
	'skill:delete',
	'skill:list',
	'skill:manage',
	'skill:read',
	'skill:update',
	// Credentials and secrets
	'credential:create',
	'credential:delete',
	'credential:list',
	'credential:move',
	'credential:read',
	'credential:share',
	'credential:unshare',
	'credential:update',
	'credential:use',
	'credentialResolver:create',
	'credentialResolver:delete',
	'credentialResolver:list',
	'credentialResolver:read',
	'credentialResolver:update',
	'externalSecretsProvider:list',
	'externalSecretsProvider:update',
	// Work in projects
	'breakingChanges:list',
	'customField:create',
	'customField:delete',
	'customField:list',
	'customField:read',
	'customField:update',
	'dataTable:list',
	'insights:list',
	'insights:read',
	'project:create',
	'tag:create',
	'tag:delete',
	'tag:list',
	'tag:read',
	'tag:update',
	'variable:create',
	'variable:delete',
	'variable:list',
	'variable:read',
	'variable:update',
	// Instance settings that are not about identity
	'eventBusDestination:create',
	'eventBusDestination:delete',
	'eventBusDestination:list',
	'eventBusDestination:read',
	'eventBusDestination:test',
	'eventBusDestination:update',
	'executionLimit:read',
	'executionLimit:update',
	'logStreaming:manage',
	'otel:manage',
	'projectExecutionLimit:read',
	'projectExecutionLimit:update',
	'securitySettings:manage',
	'sourceControl:manage',
	'promotions:readProviders',
	'promotions:readEnvironments',
	'promotions:manageProviders',
	'promotions:manageEnvironments',
	'workflowSettings:manage',
	// Looking up people and roles, never managing them
	'role:read',
	'user:list',
	'user:read',
] as const satisfies readonly Scope[];
export const PROJECT_OWNER_ROLE_SLUG = 'project:personalOwner';
export const PROJECT_ADMIN_ROLE_SLUG = 'project:admin';
export const PROJECT_EDITOR_ROLE_SLUG = 'project:editor';
export const PROJECT_VIEWER_ROLE_SLUG = 'project:viewer';
export const PROJECT_CHAT_USER_ROLE_SLUG = 'project:chatUser';
/** Global roles that make a user an implicit member of every team project. */
export const IMPLICIT_TEAM_PROJECT_MEMBER_ROLE_SLUGS = [
	GLOBAL_OWNER_ROLE_SLUG,
	GLOBAL_ADMIN_ROLE_SLUG,
];
export const PERSONAL_SPACE_PUBLISHING_SETTING = {
	key: 'security.personalSpacePublishing',
	scopes: ['workflow:publish', 'agent:publish', 'mcpServer:publish'],
};
export const PERSONAL_SPACE_SHARING_SETTING = {
	key: 'security.personalSpaceSharing',
	scopes: ['workflow:share', 'credential:share'],
};

import { publicActions } from '..';
import { manifest } from '../manifest';

import { scopeAtoms } from '../../operation';
import { resolvePublicApiRoutes } from '@/public-api/public-api-route-resolver';

// A new controller method needs a decision here or in the manifest. This list is not a
// runtime filter: an unreviewed handler must never become an operation by default.
const excluded = [
	// Both JSON and SDK edits use the same draft revision checks.
	'updateWorkflow',
	// Workflow performance reports are not available through MCP.
	'getInsightsSummary',
	// Separate execution tools, hidden routes and deprecated aliases.
	'runAgent',
	'runWorkflow',
	'changeLocale',
	'activateWorkflow',
	'deactivateWorkflow',
	'getDeprecatedWorkflowVersion',
	// No API key grant.
	'getDiscover',
	'getCredentialSchema',
	// Multipart uploads, a binary download and a handler that sends its own HTTP response.
	'importPackage',
	'importPackageSelection',
	'exportPackage',
	'pullSourceControl',
	// Controller middleware checks feature availability.
	'listAiPreferences',
	'getAiPreference',
	'createAiPreference',
	'updateAiPreference',
	'deleteAiPreference',
	'listSkills',
	'getSkill',
	'createSkill',
	'updateSkill',
	'deleteSkill',
	// Invitations, identity providers and grants of instance or project access.
	'createUser',
	'changeRole',
	'addUsersToProject',
	'changeUserRoleInProject',
	'createRole',
	'updateRole',
	'deleteRole',
	'createRoleMappingRule',
	'updateRoleMappingRule',
	'moveRoleMappingRule',
	'deleteRoleMappingRule',
	'updateLdapConfiguration',
	'runLdapSync',
	'setOidcConfiguration',
	'updateSamlConfiguration',
	'updatePromotionSettings',
	// Keep secret input, connection diagnostics, ownership of credentials and keys in the UI.
	'createCredential',
	'updateCredential',
	'testCredential',
	'transferCredential',
	'createPromotionProvider',
	'updatePromotionProvider',
	// These settings can include raw headers, URLs or connection strings.
	'getOtelSettings',
	'updateOtelSettings',
	'testOtelTrace',
	'getLogStreamingDestinations',
	'getLogStreamingDestination',
	'createLogStreamingDestination',
	'updateLogStreamingDestination',
	'deleteLogStreamingDestination',
	// These operations load third-party code into the instance.
	'installPackage',
	'updatePackage',
];

describe('MCP public action manifest', () => {
	let actions: ReturnType<typeof publicActions>;

	beforeAll(() => {
		actions = publicActions();
	});

	it('accounts for each public handler exactly once, by name', () => {
		const handlers = resolvePublicApiRoutes().map(({ handlerName }) => handlerName);
		expect(new Set(handlers).size).toBe(handlers.length);
		expect([...Object.keys(manifest), ...excluded].sort()).toEqual(handlers.sort());
	});

	it('publishes every approved handler under a distinct name and with an API grant', () => {
		const names = new Set(actions.map(({ name }) => name));
		expect(names.size).toBe(actions.length);
		expect(actions).toHaveLength(Object.keys(manifest).length);
		for (const { name, scope } of actions) {
			expect(scope, name).not.toHaveProperty('editor');
			expect(scopeAtoms(scope).length, name).toBeGreaterThan(0);
		}
	});

	it('keeps destructive and administrative actions out of the direct tools', () => {
		const direct = actions.filter((action) => action.direct);
		expect(direct.length).toBeGreaterThanOrEqual(12);
		expect(direct.length).toBeLessThanOrEqual(20);
		for (const action of direct) {
			expect(['read', 'write'], action.name).toContain(action.risk);
		}
	});

	it('does not describe a mutation as a read or a deletion as an ordinary write', () => {
		for (const { handlerName, method } of resolvePublicApiRoutes()) {
			if (!Object.hasOwn(manifest, handlerName)) continue;
			const { risk } = manifest[handlerName];
			if (method === 'delete') expect(risk, handlerName).toBe('destructive');
			if (risk === 'read' && method !== 'get') {
				expect(['getInstanceApplyChangeDetails', 'getPromotionChangeDetails']).toContain(
					handlerName,
				);
			}
		}
	});

	it.each([
		['get_workflow', 'workflow:read', 'read', true],
		['publish_workflow', 'workflow:activate', 'write', true],
		['list_agents', 'agent:list', 'read', true],
		['get_execution', 'execution:read', 'read', true],
		['get_projects', 'project:list', 'read', true],
		['create_data_table_rows', 'dataTableRow:create', 'write', true],
		['clear_data_table_rows', 'dataTableRow:delete', 'destructive', false],
		['update_security_policy', 'securitySettings:manage', 'admin', false],
		['get_promotion_changes', { anyOf: ['promotions:promote', 'promotions:apply'] }, 'read', false],
	])('keeps the reviewed grant, risk and visibility of %s', (name, scope, risk, direct) => {
		const action = actions.find((item) => item.name === name);
		expect(action).toMatchObject({ scope, risk });
		expect(action?.direct ?? false).toBe(direct);
	});
});

import {
	PERSONAL_PROJECT_OWNER_ROLE_SLUGS,
	PROJECT_AGENT_OWNER_ROLE_SLUG,
	PROJECT_OWNER_ROLE_SLUG,
} from '../../constants.ee';
import { assignableProjectRoleSchema, systemProjectRoleSchema } from '../../schemas.ee';
import { isAssignableProjectRoleSlug } from '../../types.ee';
import { ALL_ROLES } from '../all-roles';
import { PROJECT_SCOPE_MAP } from '../role-maps.ee';

const READ_OPERATIONS = new Set(['read', 'list', 'listProject', 'readRow', 'readColumn']);

describe('project:agentOwner', () => {
	const scopes = PROJECT_SCOPE_MAP[PROJECT_AGENT_OWNER_ROLE_SLUG];

	it('holds read and list scopes only', () => {
		const writeScopes = scopes.filter((scope) => !READ_OPERATIONS.has(scope.split(':')[1]));

		expect(writeScopes).toEqual([]);
	});

	it.each([
		'workflow:create',
		'workflow:update',
		'workflow:delete',
		'workflow:execute',
		'workflow:share',
		'workflow:move',
		'credential:create',
		'credential:update',
		'credential:delete',
		'credential:share',
		'credential:move',
		'agent:create',
		'agent:execute',
		'agent:publish',
		'project:update',
		'dataTable:writeRow',
	] as const)('does not hold %s', (scope) => {
		expect(scopes).not.toContain(scope);
	});

	it('can read and list the main resources of its project', () => {
		expect(scopes).toEqual(
			expect.arrayContaining([
				'workflow:read',
				'workflow:list',
				'credential:read',
				'credential:list',
				'project:read',
				'project:list',
				'agent:read',
				'agent:list',
				'dataTable:read',
				'dataTable:listProject',
			]),
		);
	});

	it('is a system role, not an assignable role', () => {
		expect(systemProjectRoleSchema.safeParse(PROJECT_AGENT_OWNER_ROLE_SLUG).success).toBe(true);
		expect(assignableProjectRoleSchema.safeParse(PROJECT_AGENT_OWNER_ROLE_SLUG).success).toBe(
			false,
		);
		expect(isAssignableProjectRoleSlug(PROJECT_AGENT_OWNER_ROLE_SLUG)).toBe(false);
	});

	it('is a personal project owner role', () => {
		expect(PERSONAL_PROJECT_OWNER_ROLE_SLUGS).toEqual([
			PROJECT_OWNER_ROLE_SLUG,
			PROJECT_AGENT_OWNER_ROLE_SLUG,
		]);
	});

	it('is in the list of built-in project roles', () => {
		const role = ALL_ROLES.project.find((r) => r.slug === PROJECT_AGENT_OWNER_ROLE_SLUG);

		expect(role).toMatchObject({ systemRole: true, roleType: 'project', scopes });
	});
});

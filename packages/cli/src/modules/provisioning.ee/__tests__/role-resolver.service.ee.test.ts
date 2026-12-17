import type { Logger } from '@n8n/backend-common';
import type { ProjectRepository } from '@n8n/db';
import { Expression, ExpressionEngineError, IsolateError } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type {
	ProjectInfo,
	RoleMappingConfig,
	RoleMappingRule,
	RoleResolverContext,
} from '../role-resolver-types';
import { RoleResolverService } from '../role-resolver.service.ee';

const logger = mock<Logger>();
const projectRepository = mock<ProjectRepository>();

const service = new RoleResolverService(logger, projectRepository);

/** Helper that strips metadata to simplify assertions in existing tests */
async function resolveRolesSimple(config: RoleMappingConfig, context: RoleResolverContext) {
	const metadata = await service.resolveRoles(config, context);
	return {
		instanceRole: metadata.instanceRole.role,
		projectRoles: new Map([...metadata.projectRoles].map(([id, pr]) => [id, pr.role])),
	};
}

function makeRule(overrides: Partial<RoleMappingRule> = {}): RoleMappingRule {
	return {
		id: 'rule-1',
		expression: '{{ true }}',
		role: 'global:admin',
		enabled: true,
		...overrides,
	};
}

function makeConfig(overrides: Partial<RoleMappingConfig> = {}): RoleMappingConfig {
	return {
		instanceRoleRules: [],
		projectRoleRules: [],
		fallbackInstanceRole: 'global:member',
		...overrides,
	};
}

function makeContext(overrides: Partial<RoleResolverContext> = {}): RoleResolverContext {
	return {
		$claims: {},
		$provider: 'oidc',
		...overrides,
	};
}

function makeProject(overrides: Partial<ProjectInfo> = {}): ProjectInfo {
	return {
		id: 'proj-1',
		name: 'Engineering',
		type: 'team',
		description: null,
		...overrides,
	};
}

describe('RoleResolverService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		projectRepository.findTeamProjectInfoByIds.mockResolvedValue([]);
	});

	describe('resolveRoles - instance role rules', () => {
		it('should return the role of the first matching rule', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({ id: 'r1', expression: '{{ false }}', role: 'global:owner' }),
					makeRule({ id: 'r2', expression: '{{ true }}', role: 'global:admin' }),
					makeRule({ id: 'r3', expression: '{{ true }}', role: 'global:member' }),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.instanceRole).toBe('global:admin');
		});

		it('should fallback to fallbackInstanceRole when no rule matches', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({ id: 'r1', expression: '{{ false }}', role: 'global:admin' }),
				],
				fallbackInstanceRole: 'global:member',
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.instanceRole).toBe('global:member');
		});

		it('should fallback when there are no rules', async () => {
			const config = makeConfig({ instanceRoleRules: [] });

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.instanceRole).toBe('global:member');
		});

		it('should skip disabled rules', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({ id: 'r1', expression: '{{ true }}', role: 'global:admin', enabled: false }),
					makeRule({ id: 'r2', expression: '{{ true }}', role: 'global:member' }),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.instanceRole).toBe('global:member');
		});

		it('should evaluate expressions against $claims context', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ $claims.role === "admin" }}',
						role: 'global:admin',
					}),
				],
			});
			const context = makeContext({ $claims: { role: 'admin' } });

			const result = await resolveRolesSimple(config, context);

			expect(result.instanceRole).toBe('global:admin');
		});

		it('should evaluate expressions against $oidc context', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ $oidc.userInfo.groups.includes("admins") }}',
						role: 'global:admin',
					}),
				],
			});
			const context = makeContext({
				$claims: {},
				$oidc: {
					idToken: {},
					userInfo: { groups: ['admins', 'users'] },
				},
			});

			const result = await resolveRolesSimple(config, context);

			expect(result.instanceRole).toBe('global:admin');
		});

		it('should evaluate expressions against $saml context', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ $saml.attributes.role === "admin" }}',
						role: 'global:admin',
					}),
				],
			});
			const context = makeContext({
				$claims: {},
				$provider: 'saml',
				$saml: { attributes: { role: 'admin' } },
			});

			const result = await resolveRolesSimple(config, context);

			expect(result.instanceRole).toBe('global:admin');
		});

		it('should treat expressions that access non-existent paths as false', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ $claims.nonExistent.deep.path }}',
						role: 'global:admin',
					}),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.instanceRole).toBe('global:member');
		});

		it('should treat throwing expressions as false and log a warning', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ throw new Error("bad") }}',
						role: 'global:admin',
					}),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.instanceRole).toBe('global:member');
			expect(logger.warn).toHaveBeenCalledWith(
				'Role resolver expression evaluation failed, treating as false',
				expect.objectContaining({
					ruleId: 'r1',
					expression: '{{ throw new Error("bad") }}',
				}),
			);
		});

		it('should emit a debug log for each evaluated rule', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({ id: 'r1', expression: '{{ false }}', role: 'global:admin' }),
					makeRule({ id: 'r2', expression: '{{ true }}', role: 'global:member' }),
				],
			});

			await resolveRolesSimple(config, makeContext());

			expect(logger.debug).toHaveBeenCalledWith(
				'Role mapping rule evaluated',
				expect.objectContaining({ ruleId: 'r1', matched: false }),
			);
			expect(logger.debug).toHaveBeenCalledWith(
				'Role mapping rule evaluated',
				expect.objectContaining({ ruleId: 'r2', matched: true }),
			);
		});

		it('should not match truthy non-boolean values', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({ id: 'r1', expression: '{{ 1 }}', role: 'global:admin' }),
					makeRule({ id: 'r2', expression: '{{ "yes" }}', role: 'global:admin' }),
					makeRule({ id: 'r3', expression: '{{ [] }}', role: 'global:admin' }),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.instanceRole).toBe('global:member');
		});

		it('should match string "true"', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({ id: 'r1', expression: '{{ "true" }}', role: 'global:admin' }),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.instanceRole).toBe('global:admin');
		});
	});

	describe('resolveRoles - project role rules', () => {
		it('should assign roles per project with first-match-wins', async () => {
			const projects = [
				makeProject({ id: 'proj-1', name: 'Engineering' }),
				makeProject({ id: 'proj-2', name: 'Marketing' }),
			];
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue(projects as never);

			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ true }}',
						role: 'project:admin',
						projectId: 'proj-1',
					}),
					makeRule({
						id: 'r2',
						expression: '{{ true }}',
						role: 'project:viewer',
						projectId: 'proj-1',
					}),
					makeRule({
						id: 'r3',
						expression: '{{ true }}',
						role: 'project:editor',
						projectId: 'proj-2',
					}),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.projectRoles.get('proj-1')).toBe('project:admin');
			expect(result.projectRoles.get('proj-2')).toBe('project:editor');
		});

		it('should return empty map when no project rules match', async () => {
			const projects = [makeProject({ id: 'proj-1' })];
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue(projects as never);

			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ false }}',
						role: 'project:admin',
						projectId: 'proj-1',
					}),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.projectRoles.size).toBe(0);
		});

		it('should skip rules for non-existent projects with a warning', async () => {
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue([]);

			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ true }}',
						role: 'project:admin',
						projectId: 'proj-deleted',
					}),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.projectRoles.size).toBe(0);
			expect(logger.warn).toHaveBeenCalledWith(
				'Skipping role mapping rule "r1": project "proj-deleted" not found or not a team project',
			);
		});

		it('should make $project available in project role expressions', async () => {
			const projects = [makeProject({ id: 'proj-1', name: 'Engineering' })];
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue(projects as never);

			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ $project.name === "Engineering" }}',
						role: 'project:admin',
						projectId: 'proj-1',
					}),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.projectRoles.get('proj-1')).toBe('project:admin');
		});

		it('should allow expressions using both $claims and $project', async () => {
			const projects = [makeProject({ id: 'proj-1', name: 'engineering' })];
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue(projects as never);

			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ $claims.groups.includes($project.name) }}',
						role: 'project:editor',
						projectId: 'proj-1',
					}),
				],
			});
			const context = makeContext({
				$claims: { groups: ['engineering', 'devops'] },
			});

			const result = await resolveRolesSimple(config, context);

			expect(result.projectRoles.get('proj-1')).toBe('project:editor');
		});

		it('should allow expressions using $project.type', async () => {
			const projects = [makeProject({ id: 'proj-1', type: 'team' })];
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue(projects as never);

			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ $project.type === "team" }}',
						role: 'project:viewer',
						projectId: 'proj-1',
					}),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.projectRoles.get('proj-1')).toBe('project:viewer');
		});

		it('should skip disabled project rules', async () => {
			const projects = [makeProject({ id: 'proj-1' })];
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue(projects as never);

			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ true }}',
						role: 'project:admin',
						projectId: 'proj-1',
						enabled: false,
					}),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.projectRoles.size).toBe(0);
		});

		it('should skip project rules without projectId', async () => {
			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ true }}',
						role: 'project:admin',
						projectId: undefined,
					}),
				],
			});

			const result = await resolveRolesSimple(config, makeContext());

			expect(result.projectRoles.size).toBe(0);
		});
	});

	describe('collectProjectInfoForRules', () => {
		it('should not query DB when there are no project rules', async () => {
			const config = makeConfig({ projectRoleRules: [] });

			await resolveRolesSimple(config, makeContext());

			expect(projectRepository.findTeamProjectInfoByIds).not.toHaveBeenCalled();
		});

		it('should not query DB when all project rules are disabled', async () => {
			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ true }}',
						role: 'project:admin',
						projectId: 'proj-1',
						enabled: false,
					}),
				],
			});

			await resolveRolesSimple(config, makeContext());

			expect(projectRepository.findTeamProjectInfoByIds).not.toHaveBeenCalled();
		});

		it('should fetch only projects referenced by enabled rules', async () => {
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue([]);

			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ true }}',
						role: 'project:admin',
						projectId: 'proj-1',
					}),
					makeRule({
						id: 'r2',
						expression: '{{ true }}',
						role: 'project:editor',
						projectId: 'proj-2',
						enabled: false,
					}),
					makeRule({
						id: 'r3',
						expression: '{{ true }}',
						role: 'project:viewer',
						projectId: 'proj-3',
					}),
				],
			});

			await resolveRolesSimple(config, makeContext());

			expect(projectRepository.findTeamProjectInfoByIds).toHaveBeenCalledTimes(1);
			expect(projectRepository.findTeamProjectInfoByIds).toHaveBeenCalledWith(
				['proj-1', 'proj-3'],
				expect.anything(),
			);
		});

		it('threads the operation context into the project lookup', async () => {
			const ctx = {};
			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ true }}',
						role: 'project:admin',
						projectId: 'proj-1',
					}),
				],
			});

			await service.resolveRoles(config, makeContext(), ctx);

			expect(projectRepository.findTeamProjectInfoByIds).toHaveBeenCalledWith(['proj-1'], ctx);
		});

		it('should deduplicate project IDs', async () => {
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue([]);

			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ true }}',
						role: 'project:admin',
						projectId: 'proj-1',
					}),
					makeRule({
						id: 'r2',
						expression: '{{ false }}',
						role: 'project:viewer',
						projectId: 'proj-1',
					}),
				],
			});

			await resolveRolesSimple(config, makeContext());

			expect(projectRepository.findTeamProjectInfoByIds).toHaveBeenCalledTimes(1);
		});
	});

	describe('resolveRoles - combined instance and project rules', () => {
		it('should resolve both instance and project roles together', async () => {
			const projects = [makeProject({ id: 'proj-1' })];
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue(projects as never);

			const config = makeConfig({
				instanceRoleRules: [
					makeRule({
						id: 'ir1',
						expression: '{{ $claims.role === "admin" }}',
						role: 'global:admin',
					}),
				],
				projectRoleRules: [
					makeRule({
						id: 'pr1',
						expression: '{{ true }}',
						role: 'project:editor',
						projectId: 'proj-1',
					}),
				],
			});
			const context = makeContext({ $claims: { role: 'admin' } });

			const result = await resolveRolesSimple(config, context);

			expect(result.instanceRole).toBe('global:admin');
			expect(result.projectRoles.get('proj-1')).toBe('project:editor');
		});
	});

	describe('resolveRoles - custom global roles', () => {
		// The resolver treats the target role as an opaque slug, so custom global
		// roles resolve exactly like built-in ones. These lock that behavior.
		const customRole = 'global:auditor';

		it('should resolve a custom global role when its rule matches (SAML attribute)', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ $saml.attributes.department === "audit" }}',
						role: customRole,
					}),
				],
			});
			const context = makeContext({
				$provider: 'saml',
				$saml: { attributes: { department: 'audit' } },
			});

			const result = await resolveRolesSimple(config, context);

			expect(result.instanceRole).toBe(customRole);
		});

		it('should resolve a custom global role when its rule matches (OIDC claim)', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ $oidc.userInfo.groups.includes("auditors") }}',
						role: customRole,
					}),
				],
			});
			const context = makeContext({
				$provider: 'oidc',
				$oidc: { idToken: {}, userInfo: { groups: ['auditors'] } },
			});

			const result = await resolveRolesSimple(config, context);

			expect(result.instanceRole).toBe(customRole);
		});

		it('should fall back to the default role when no rule matches the attribute', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ $claims.department === "audit" }}',
						role: customRole,
					}),
				],
				fallbackInstanceRole: 'global:member',
			});
			const context = makeContext({ $claims: { department: 'sales' } });

			const result = await resolveRolesSimple(config, context);

			expect(result.instanceRole).toBe('global:member');
		});

		it('should re-resolve to a different role when the attributes change', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({
						id: 'r1',
						expression: '{{ $claims.department === "audit" }}',
						role: customRole,
					}),
					makeRule({
						id: 'r2',
						expression: '{{ $claims.department === "engineering" }}',
						role: 'global:admin',
					}),
				],
			});

			const first = await resolveRolesSimple(
				config,
				makeContext({ $claims: { department: 'audit' } }),
			);
			expect(first.instanceRole).toBe(customRole);

			// Same config, changed IdP attributes on a later login → re-resolved role.
			const second = await resolveRolesSimple(
				config,
				makeContext({ $claims: { department: 'engineering' } }),
			);
			expect(second.instanceRole).toBe('global:admin');
		});
	});

	describe('resolveRoles', () => {
		it('should return matched rule metadata for instance role', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({ id: 'r1', expression: '{{ false }}', role: 'global:owner' }),
					makeRule({ id: 'r2', expression: '{{ true }}', role: 'global:admin' }),
				],
			});

			const result = await service.resolveRoles(config, makeContext());

			expect(result.instanceRole).toEqual({
				role: 'global:admin',
				matchedRuleId: 'r2',
				expression: '{{ true }}',
				isFallback: false,
			});
		});

		it('should return fallback metadata when no instance rule matches', async () => {
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({ id: 'r1', expression: '{{ false }}', role: 'global:admin' }),
				],
			});

			const result = await service.resolveRoles(config, makeContext());

			expect(result.instanceRole).toEqual({
				role: 'global:member',
				matchedRuleId: null,
				expression: null,
				isFallback: true,
			});
		});

		it('should return matched rule metadata for project roles', async () => {
			const projects = [makeProject({ id: 'proj-1' })];
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue(projects as never);

			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'pr1',
						expression: '{{ $claims.team === "eng" }}',
						role: 'project:editor',
						projectId: 'proj-1',
					}),
				],
			});
			const context = makeContext({ $claims: { team: 'eng' } });

			const result = await service.resolveRoles(config, context);

			expect(result.projectRoles.get('proj-1')).toEqual({
				projectId: 'proj-1',
				role: 'project:editor',
				matchedRuleId: 'pr1',
				expression: '{{ $claims.team === "eng" }}',
			});
		});

		it('should return empty project roles when no rule matches', async () => {
			const projects = [makeProject({ id: 'proj-1' })];
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue(projects as never);

			const config = makeConfig({
				projectRoleRules: [
					makeRule({
						id: 'pr1',
						expression: '{{ false }}',
						role: 'project:editor',
						projectId: 'proj-1',
					}),
				],
			});

			const result = await service.resolveRoles(config, makeContext());

			expect(result.projectRoles.size).toBe(0);
		});
	});

	describe('resolveRoles - isolated expression engine', () => {
		beforeAll(async () => {
			await Expression.initExpressionEngine({
				engine: 'vm',
				poolSize: 1,
				maxCodeCacheSize: 16,
				bridgeTimeout: 5000,
				bridgeMemoryLimit: 128,
			});
		});

		afterAll(async () => {
			await Expression.disposeExpressionEngine();
			Expression.setExpressionEngine('legacy');
		});

		it('should match instance and project rules on the context', async () => {
			projectRepository.findTeamProjectInfoByIds.mockResolvedValue([
				makeProject({ id: 'proj-1', name: 'Engineering' }),
			] as never);
			const config = makeConfig({
				instanceRoleRules: [
					makeRule({ id: 'r1', expression: '{{ $claims.groups.includes("admins") }}' }),
				],
				projectRoleRules: [
					makeRule({
						id: 'pr1',
						expression: '{{ $claims.team === $project.name }}',
						role: 'project:editor',
						projectId: 'proj-1',
					}),
				],
			});
			const context = makeContext({ $claims: { groups: ['admins'], team: 'Engineering' } });

			const result = await resolveRolesSimple(config, context);

			expect(result.instanceRole).toBe('global:admin');
			expect(result.projectRoles.get('proj-1')).toBe('project:editor');
		});

		it('should reject when the engine does not complete an evaluation', async () => {
			vi.spyOn(Expression['vmEvaluator']!, 'evaluate').mockImplementation(() => {
				throw new IsolateError('stopped');
			});
			const config = makeConfig({ instanceRoleRules: [makeRule()] });

			await expect(service.resolveRoles(config, makeContext())).rejects.toThrow(
				ExpressionEngineError,
			);
			vi.restoreAllMocks();
		});

		it('should not call a function that the context holds', async () => {
			const isAdmin = vi.fn(() => true);
			const config = makeConfig({
				instanceRoleRules: [makeRule({ expression: '{{ $claims.isAdmin() }}' })],
			});

			const result = await resolveRolesSimple(config, makeContext({ $claims: { isAdmin } }));

			expect(isAdmin).not.toHaveBeenCalled();
			expect(result.instanceRole).toBe('global:member');
		});
	});
});

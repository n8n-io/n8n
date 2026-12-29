import { BLOCK_ACCESS_ASSIGNMENT, type ProvisioningConfigDto } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { EventService, Publisher } from '@n8n/backend-services';
import { type GlobalConfig } from '@n8n/config';
import {
	type Person,
	type User,
	type UserRepository,
	type SettingsRepository,
	type RoleRepository,
	type RoleMappingRuleRepository,
	type Role,
	type Project,
	type ProjectRepository,
	ProjectRelation,
} from '@n8n/db';
import { Not, type EntityManager } from '@n8n/typeorm';
import { type InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { BadRequestError, ForbiddenError } from '@n8n/errors';
import { ProvisioningService } from '@/modules/provisioning.ee/provisioning.service.ee';
import { type RoleMappingRuleService } from '@/modules/provisioning.ee/role-mapping-rule.service.ee';
import { type RoleResolverService } from '@/modules/provisioning.ee/role-resolver.service.ee';
import { type ProjectService } from '@/services/project.service.ee';
import { type UserService } from '@/services/user.service';
import * as ssoHelpers from '@/sso.ee/sso-helpers';

import { PROVISIONING_PREFERENCES_DB_KEY } from '../constants';

const globalConfig = mock<GlobalConfig>();
const settingsEntityManager = mock<EntityManager>();
const settingsRepository = mock<SettingsRepository>({ manager: settingsEntityManager });
const userRepository = mock<UserRepository>();
const userService = mock<UserService>();
const entityManager = mock<EntityManager>();
const projectRepository = mock<ProjectRepository>({ manager: entityManager });
const projectService = mock<ProjectService>();
const eventService = mock<EventService>();

const logger = mock<Logger>();
const publisher = mock<Publisher>();
const roleRepository = mock<RoleRepository>();
const instanceSettings = mock<InstanceSettings>();
const roleMappingRuleRepository = mock<RoleMappingRuleRepository>();
const roleResolverService = mock<RoleResolverService>();
const roleMappingRuleService = mock<RoleMappingRuleService>();

const provisioningService = new ProvisioningService(
	eventService,
	globalConfig,
	settingsRepository,
	projectRepository,
	projectService,
	roleRepository,
	userRepository,
	userService,
	logger,
	publisher,
	instanceSettings,
	roleMappingRuleRepository,
	roleResolverService,
	roleMappingRuleService,
);

describe('ProvisioningService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		entityManager.transaction.mockImplementation(async (cb) => {
			// @ts-expect-error Mock
			await cb(entityManager);
		});
		settingsEntityManager.transaction.mockImplementation(async (cb) => {
			// @ts-expect-error Mock
			await cb(settingsEntityManager);
		});
		settingsEntityManager.getRepository.mockReturnValue(settingsRepository);
	});

	const provisioningConfigDto: ProvisioningConfigDto = {
		scopesProvisionInstanceRole: true,
		scopesProvisionProjectRoles: true,
		scopesName: 'n8n_test_scope',
		scopesInstanceRoleClaimName: 'n8n_test_instance_role',
		scopesProjectsRolesClaimName: 'n8n_test_projects_roles',
		scopesUseExpressionMapping: false,
	};

	describe('init', () => {
		it('should set provisioning config from the result of loadConfig', async () => {
			const originStateLoadConfig = provisioningService.loadConfig;

			provisioningService.loadConfig = vi.fn().mockResolvedValue({ foo: 'bar' });

			await provisioningService.init();
			// @ts-expect-error - provisioningConfig is private and only accessible within the class
			expect(provisioningService.provisioningConfig).toEqual({ foo: 'bar' });

			provisioningService.loadConfig = originStateLoadConfig;
		});
	});

	describe('getConfig', () => {
		it('should set provisioning config from the result of loadConfig, then return it if it is not set', async () => {
			const originStateLoadConfig = provisioningService.loadConfig;
			// @ts-expect-error - provisioningConfig is private and only accessible within the class
			provisioningService.provisioningConfig = undefined;

			provisioningService.loadConfig = vi.fn().mockResolvedValue({ foo: 'bar' });

			const config = await provisioningService.getConfig();
			expect(config).toEqual({ foo: 'bar' });
			expect(provisioningService.loadConfig).toHaveBeenCalledTimes(1);

			provisioningService.loadConfig = originStateLoadConfig;
		});

		it('should return the provisioning config', async () => {
			// @ts-expect-error - provisioningConfig is private and only accessible within the class
			provisioningService.provisioningConfig = { foo: 'bar' };

			const config = await provisioningService.getConfig();
			expect(config).toEqual({ foo: 'bar' });
		});
	});

	describe('loadConfigurationFromDatabase', () => {
		it('should return the provisioning config from the database', async () => {
			settingsRepository.findByKey.mockResolvedValue({
				key: PROVISIONING_PREFERENCES_DB_KEY,
				value: JSON.stringify(provisioningConfigDto),
				loadOnStartup: true,
			});

			const config = await provisioningService.loadConfigurationFromDatabase();
			expect(config).toEqual(provisioningConfigDto);
		});

		it('should return undefined if the provisioning config is not found in the database', async () => {
			settingsRepository.findByKey.mockResolvedValue(null);

			const config = await provisioningService.loadConfigurationFromDatabase();
			expect(config).toBeUndefined();
		});

		it('should return undefined if the provisioning config is invalid', async () => {
			settingsRepository.findByKey.mockResolvedValue({
				key: PROVISIONING_PREFERENCES_DB_KEY,
				value: 'invalid',
				loadOnStartup: true,
			});

			const config = await provisioningService.loadConfigurationFromDatabase();
			expect(config).toBeUndefined();
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to load Provisioning configuration from database, falling back to default configuration.',
				{ error: expect.any(Error) },
			);
		});
	});

	describe('loadConfig', () => {
		it('should return the provisioning config from the database, overriding the environment configuration', async () => {
			globalConfig.sso.provisioning = provisioningConfigDto;

			const overriddenConfig = {
				scopesProvisionInstanceRole: false,
				scopesProvisionProjectRoles: false,
				scopesName: 'n8n_test_scope_overridden',
				scopesInstanceRoleClaimName: 'n8n_test_instance_role_overridden',
				scopesProjectsRolesClaimName: 'n8n_test_projects_roles_overridden',
				scopesUseExpressionMapping: false,
			};
			settingsRepository.findByKey.mockResolvedValue({
				key: PROVISIONING_PREFERENCES_DB_KEY,
				value: JSON.stringify(overriddenConfig),
				loadOnStartup: true,
			});

			const config = await provisioningService.loadConfig();
			expect(config).toEqual(overriddenConfig);
		});

		it('should return the environment configuration if the database configuration is not found', async () => {
			globalConfig.sso.provisioning = provisioningConfigDto;

			settingsRepository.findByKey.mockResolvedValue(null);

			const config = await provisioningService.loadConfig();
			expect(config).toEqual(provisioningConfigDto);
		});
	});

	describe('provisionInstanceRoleForUser', () => {
		beforeEach(() => {
			// @ts-expect-error - provisioningConfig is private and only accessible within the class
			provisioningService.provisioningConfig = provisioningConfigDto;
			provisioningService['isInstanceRoleProvisioningEnabled'] = vi.fn().mockResolvedValue(true);
		});

		it('should do nothing if the role claim is not a string', async () => {
			const user = mock<User>({ role: { slug: 'global:member' } });
			const roleSlug = 123;

			await provisioningService.provisionInstanceRoleForUser(user, roleSlug);
			expect(userService.changeUserRole).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'Invalid instance role claim: expected string, received number',
				{ userId: user.id, roleSlug: 123 },
			);
		});

		it('should do nothing if the role matching the claim is not found', async () => {
			const user = mock<User>({ role: { slug: 'global:member' } });
			const roleSlug = 'global:invalid';

			roleRepository.findOne.mockResolvedValue(null);

			await provisioningService.provisionInstanceRoleForUser(user, roleSlug);
			expect(userService.changeUserRole).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				`A role matching the claimed slug ${roleSlug} was not found`,
				{ userId: user.id, roleSlug },
			);
		});

		it('should do nothing if the user is the last owner', async () => {
			const user = mock<User>({ role: { slug: 'global:owner' } });
			const roleSlug = 'global:member';

			userRepository.count.mockResolvedValue(0);
			roleRepository.findOne.mockResolvedValue(
				mock<Role>({ slug: 'global:member', roleType: 'global' }),
			);

			await provisioningService.provisionInstanceRoleForUser(user, roleSlug);
			expect(userService.changeUserRole).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				`Skipping instance role provisioning. Cannot remove last owner role: global:owner from user: ${user.id}`,
				{ userId: user.id, roleSlug: 'global:member' },
			);
		});

		it('should allow a user to change from an owner role to a non-owner role, if there are other owners', async () => {
			const user = mock<User>({ role: { slug: 'global:owner' } });
			const roleSlug = 'global:member';
			userRepository.count.mockResolvedValue(1);
			roleRepository.findOne.mockResolvedValue(
				mock<Role>({ slug: 'global:member', roleType: 'global' }),
			);

			await provisioningService.provisionInstanceRoleForUser(user, roleSlug);

			expect(userService.changeUserRole).toHaveBeenCalledWith(user, { newRoleName: roleSlug });
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('should provision the instance role for the user', async () => {
			const user = mock<User>({ role: { slug: 'global:member' } });
			const roleSlug = 'global:admin';
			roleRepository.findOne.mockResolvedValue(
				mock<Role>({ slug: 'global:admin', roleType: 'global' }),
			);

			await provisioningService.provisionInstanceRoleForUser(user, roleSlug);

			expect(userService.changeUserRole).toHaveBeenCalledWith(user, { newRoleName: roleSlug });
		});

		it('should not promote a non-owner user to global:owner', async () => {
			const user = mock<User>({ role: { slug: 'global:member' } });
			const roleSlug = 'global:owner';
			roleRepository.findOne.mockResolvedValue(
				mock<Role>({ slug: 'global:owner', roleType: 'global' }),
			);

			await provisioningService.provisionInstanceRoleForUser(user, roleSlug);

			expect(userService.changeUserRole).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('global:owner'), {
				userId: user.id,
				roleSlug: 'global:owner',
			});
		});

		it('should do nothing if the role has not changed', async () => {
			const user = mock<User>({ role: { slug: 'global:owner' } });
			const roleSlug = 'global:owner';
			roleRepository.findOne.mockResolvedValue(
				mock<Role>({ slug: 'global:owner', roleType: 'global' }),
			);

			await provisioningService.provisionInstanceRoleForUser(user, roleSlug);

			expect(userService.changeUserRole).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('should do nothing if the role is not a global role', async () => {
			const user = mock<User>({ role: { slug: 'global:member' } });
			const roleSlug = 'global:owner';
			roleRepository.findOne.mockResolvedValue(
				mock<Role>({ slug: 'global:owner', roleType: 'project' }),
			);

			await provisioningService.provisionInstanceRoleForUser(user, roleSlug);

			expect(userService.changeUserRole).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				`Instance role claim ${roleSlug} is not a global role`,
				{ userId: user.id, roleSlug: 'global:owner' },
			);
		});

		it('should not assign the agent role from a claim', async () => {
			const user = mock<User>({ role: { slug: 'global:member' } });
			roleRepository.findOne.mockResolvedValue(
				mock<Role>({ slug: 'global:agent', roleType: 'global' }),
			);

			await provisioningService.provisionInstanceRoleForUser(user, 'global:agent');

			expect(userService.changeUserRole).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				`Skipping instance role provisioning. Cannot assign reserved role: global:agent to user: ${user.id}`,
				{ userId: user.id, roleSlug: 'global:agent' },
			);
		});

		it('sends telemetry event', async () => {
			const user = mock<User>({ id: 'user-123', role: { slug: 'global:member' } });
			const roleSlug = 'global:admin';

			roleRepository.findOne.mockResolvedValue(
				mock<Role>({ slug: 'global:admin', roleType: 'global' }),
			);

			await provisioningService.provisionInstanceRoleForUser(user, roleSlug);

			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('sso-user-instance-role-updated', {
				userId: user.id,
				role: roleSlug,
			});
		});

		describe('default condition', () => {
			const setDefaultInstanceRole = (defaultInstanceRole: string | undefined) => {
				// @ts-expect-error - provisioningConfig is private and only accessible within the class
				provisioningService.provisioningConfig = { ...provisioningConfigDto, defaultInstanceRole };
			};

			it('should do nothing when the claim is missing and no default condition is set', async () => {
				const user = mock<User>({ role: { slug: 'global:member' } });

				await provisioningService.provisionInstanceRoleForUser(user, undefined);

				expect(userService.changeUserRole).not.toHaveBeenCalled();
				expect(logger.warn).not.toHaveBeenCalled();
			});

			it('should assign the default condition role when the claim is missing', async () => {
				const user = mock<User>({ role: { slug: 'global:member' } });
				setDefaultInstanceRole('global:admin');
				roleRepository.findOne.mockResolvedValue(
					mock<Role>({ slug: 'global:admin', roleType: 'global' }),
				);

				await provisioningService.provisionInstanceRoleForUser(user, undefined);

				expect(userService.changeUserRole).toHaveBeenCalledWith(user, {
					newRoleName: 'global:admin',
				});
			});

			it('should assign the default condition role when the claim is unrecognised', async () => {
				const user = mock<User>({ role: { slug: 'global:member' } });
				setDefaultInstanceRole('global:admin');
				roleRepository.findOne
					.mockResolvedValueOnce(null) // claim lookup
					.mockResolvedValueOnce(mock<Role>({ slug: 'global:admin', roleType: 'global' }));

				await provisioningService.provisionInstanceRoleForUser(user, 'global:unknown');

				expect(userService.changeUserRole).toHaveBeenCalledWith(user, {
					newRoleName: 'global:admin',
				});
			});

			it('should prefer a valid claim over the default condition', async () => {
				const user = mock<User>({ role: { slug: 'global:member' } });
				setDefaultInstanceRole('global:admin');
				roleRepository.findOne.mockResolvedValue(
					mock<Role>({ slug: 'global:custom-abc123', roleType: 'global' }),
				);

				await provisioningService.provisionInstanceRoleForUser(user, 'global:custom-abc123');

				expect(userService.changeUserRole).toHaveBeenCalledWith(user, {
					newRoleName: 'global:custom-abc123',
				});
			});

			it('should never assign the block access sentinel', async () => {
				const user = mock<User>({ role: { slug: 'global:member' } });
				setDefaultInstanceRole(BLOCK_ACCESS_ASSIGNMENT);

				await provisioningService.provisionInstanceRoleForUser(user, undefined);

				expect(userService.changeUserRole).not.toHaveBeenCalled();
				expect(roleRepository.findOne).not.toHaveBeenCalled();
			});

			it('should skip when the default condition role is not an assignable global role', async () => {
				const user = mock<User>({ role: { slug: 'global:member' } });
				setDefaultInstanceRole('project:editor');
				roleRepository.findOne.mockResolvedValue(
					mock<Role>({ slug: 'project:editor', roleType: 'project' }),
				);

				await provisioningService.provisionInstanceRoleForUser(user, undefined);

				expect(userService.changeUserRole).not.toHaveBeenCalled();
				expect(logger.warn).toHaveBeenCalledWith(
					'Skipping instance role provisioning. Default condition role project:editor is not an assignable global role',
					{ userId: user.id },
				);
			});
		});
	});

	describe('assertSsoLoginAllowed', () => {
		const context = { $claims: {}, $provider: 'oidc' as const };

		const resolvedInstanceRole = (role: string, isFallback: boolean) => ({
			instanceRole: {
				role,
				matchedRuleId: isFallback ? null : 'rule-1',
				expression: isFallback ? null : '{{ true }}',
				isFallback,
			},
			projectRoles: new Map(),
		});

		describe('with expression mapping', () => {
			beforeEach(() => {
				// @ts-expect-error - provisioningConfig is private and only accessible within the class
				provisioningService.provisioningConfig = {
					...provisioningConfigDto,
					scopesProvisionInstanceRole: false,
					scopesProvisionProjectRoles: false,
					scopesUseExpressionMapping: true,
				};
				roleMappingRuleRepository.find.mockResolvedValue([]);
				roleMappingRuleRepository.count.mockResolvedValue(1);
			});

			it('should throw when role resolution yields block access', async () => {
				roleResolverService.resolveRoles.mockResolvedValue(
					resolvedInstanceRole(BLOCK_ACCESS_ASSIGNMENT, true),
				);

				await expect(provisioningService.assertSsoLoginAllowed(context, undefined)).rejects.toThrow(
					ForbiddenError,
				);
			});

			it('should throw when no rule matches and the default condition is block access', async () => {
				roleResolverService.resolveRoles.mockResolvedValue(
					resolvedInstanceRole(BLOCK_ACCESS_ASSIGNMENT, true),
				);

				await expect(provisioningService.assertSsoLoginAllowed(context, undefined)).rejects.toThrow(
					ForbiddenError,
				);
			});

			it('should allow when resolution yields a role', async () => {
				roleResolverService.resolveRoles.mockResolvedValue(
					resolvedInstanceRole('global:member', true),
				);

				await expect(
					provisioningService.assertSsoLoginAllowed(context, undefined),
				).resolves.toBeUndefined();
			});

			it('should evaluate instance rules only, with the configured default condition as fallback', async () => {
				// @ts-expect-error - provisioningConfig is private and only accessible within the class
				provisioningService.provisioningConfig = {
					...provisioningConfigDto,
					scopesProvisionInstanceRole: false,
					scopesProvisionProjectRoles: false,
					scopesUseExpressionMapping: true,
					defaultInstanceRole: BLOCK_ACCESS_ASSIGNMENT,
				};
				roleResolverService.resolveRoles.mockResolvedValue(
					resolvedInstanceRole('global:member', false),
				);

				await provisioningService.assertSsoLoginAllowed(context, undefined);

				expect(roleResolverService.resolveRoles).toHaveBeenCalledWith(
					expect.objectContaining({
						projectRoleRules: [],
						fallbackInstanceRole: BLOCK_ACCESS_ASSIGNMENT,
					}),
					context,
				);
			});

			it('should allow without resolving when no instance rules exist and no default condition is set', async () => {
				roleMappingRuleRepository.count.mockResolvedValue(0);

				await provisioningService.assertSsoLoginAllowed(context, undefined);

				expect(roleResolverService.resolveRoles).not.toHaveBeenCalled();
			});

			it('should throw when no instance rules exist and the default condition is block access', async () => {
				// @ts-expect-error - provisioningConfig is private and only accessible within the class
				provisioningService.provisioningConfig = {
					...provisioningConfigDto,
					scopesProvisionInstanceRole: false,
					scopesProvisionProjectRoles: false,
					scopesUseExpressionMapping: true,
					defaultInstanceRole: BLOCK_ACCESS_ASSIGNMENT,
				};
				roleMappingRuleRepository.count.mockResolvedValue(0);

				await expect(provisioningService.assertSsoLoginAllowed(context, undefined)).rejects.toThrow(
					ForbiddenError,
				);
			});

			it('should allow when no instance rules exist and the default condition is a role', async () => {
				// @ts-expect-error - provisioningConfig is private and only accessible within the class
				provisioningService.provisioningConfig = {
					...provisioningConfigDto,
					scopesProvisionInstanceRole: false,
					scopesProvisionProjectRoles: false,
					scopesUseExpressionMapping: true,
					defaultInstanceRole: 'global:admin',
				};
				roleMappingRuleRepository.count.mockResolvedValue(0);

				await expect(
					provisioningService.assertSsoLoginAllowed(context, undefined),
				).resolves.toBeUndefined();
				expect(roleResolverService.resolveRoles).not.toHaveBeenCalled();
			});
		});

		describe('with direct claim provisioning', () => {
			const setDirectClaimConfig = (defaultInstanceRole: string | undefined) => {
				// @ts-expect-error - provisioningConfig is private and only accessible within the class
				provisioningService.provisioningConfig = { ...provisioningConfigDto, defaultInstanceRole };
			};

			it('should throw when the default condition is block access and the claim is missing', async () => {
				setDirectClaimConfig(BLOCK_ACCESS_ASSIGNMENT);

				await expect(provisioningService.assertSsoLoginAllowed(context, undefined)).rejects.toThrow(
					ForbiddenError,
				);
			});

			it('should throw when the default condition is block access and the claim is not a recognised global role', async () => {
				setDirectClaimConfig(BLOCK_ACCESS_ASSIGNMENT);
				roleRepository.findOne.mockResolvedValue(null);

				await expect(
					provisioningService.assertSsoLoginAllowed(context, 'global:unknown'),
				).rejects.toThrow(ForbiddenError);
			});

			it('should allow when the claim resolves to a global role', async () => {
				setDirectClaimConfig(BLOCK_ACCESS_ASSIGNMENT);
				roleRepository.findOne.mockResolvedValue(
					mock<Role>({ slug: 'global:admin', roleType: 'global' }),
				);

				await expect(
					provisioningService.assertSsoLoginAllowed(context, 'global:admin'),
				).resolves.toBeUndefined();
			});

			it('should throw when the claim is the owner role, which provisioning never assigns', async () => {
				setDirectClaimConfig(BLOCK_ACCESS_ASSIGNMENT);

				await expect(
					provisioningService.assertSsoLoginAllowed(context, 'global:owner'),
				).rejects.toThrow(ForbiddenError);
				expect(roleRepository.findOne).not.toHaveBeenCalled();
			});

			it('should throw when the claim is the agent role, which provisioning never assigns', async () => {
				setDirectClaimConfig(BLOCK_ACCESS_ASSIGNMENT);

				await expect(
					provisioningService.assertSsoLoginAllowed(context, 'global:agent'),
				).rejects.toThrow(ForbiddenError);
				expect(roleRepository.findOne).not.toHaveBeenCalled();
			});

			it('should allow a missing claim when the default condition is a role', async () => {
				setDirectClaimConfig('global:member');

				await expect(
					provisioningService.assertSsoLoginAllowed(context, undefined),
				).resolves.toBeUndefined();
				expect(roleRepository.findOne).not.toHaveBeenCalled();
			});

			it('should allow a missing claim when no default condition is set', async () => {
				setDirectClaimConfig(undefined);

				await expect(
					provisioningService.assertSsoLoginAllowed(context, undefined),
				).resolves.toBeUndefined();
			});

			it('should allow when instance role provisioning is disabled', async () => {
				// @ts-expect-error - provisioningConfig is private and only accessible within the class
				provisioningService.provisioningConfig = {
					...provisioningConfigDto,
					scopesProvisionInstanceRole: false,
					defaultInstanceRole: BLOCK_ACCESS_ASSIGNMENT,
				};

				await expect(
					provisioningService.assertSsoLoginAllowed(context, undefined),
				).resolves.toBeUndefined();
			});
		});
	});

	describe('provisionProjectRolesForUser', () => {
		it('should do nothing if the projectIdToRole is not an array or non-empty string', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = { not: 'an array' };

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(projectService.addUser).not.toHaveBeenCalled();
			expect(entityManager.delete).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'Skipping project role provisioning. Invalid projectIdToRole type: expected array or non-empty string, received object',
				{ userId, projectIdToRoles: projectIdToRole },
			);
		});

		it('should do nothing if projectIdToRole is an empty string', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = '';

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(projectService.addUser).not.toHaveBeenCalled();
			expect(entityManager.delete).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'Skipping project role provisioning. Invalid projectIdToRole type: expected array or non-empty string, received string',
				{ userId, projectIdToRoles: projectIdToRole },
			);
		});

		it('should do nothing if projectIdToRole is a malformed string', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = 'invalid-json-string';

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(projectService.addUser).not.toHaveBeenCalled();
			expect(entityManager.delete).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'Skipping invalid project role mapping entry. Expected format "projectId:displayName", received "invalid-json-string".',
				{ userId, entry: projectIdToRole },
			);
		});

		it('should filter out entries where key:value is not a string', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = [{ projectId: 'project-1', role: 'viewer' }]; // invalid value type

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(projectService.addUser).not.toHaveBeenCalled();
			expect(entityManager.delete).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'Skipping invalid project role mapping entry. Expected string, received object.',
				{ userId, entry: projectIdToRole[0] },
			);
		});

		it('should not change access for a malformed claim with no valid project to role mappings', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = [{}, 'missing-project:viewer'];
			projectRepository.find.mockResolvedValueOnce([]);
			roleRepository.find.mockResolvedValue([
				mock<Role>({ displayName: 'viewer', slug: 'project:viewer' }),
			]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(entityManager.delete).not.toHaveBeenCalled();
			expect(projectService.addUser).not.toHaveBeenCalled();
		});

		it('should not change access for a claim with only malformed non-colon entries', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = ['not-a-project-role'];

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(entityManager.delete).not.toHaveBeenCalled();
			expect(projectService.addUser).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('should do nothing if the project does not exist', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = ['non-existent-project:viewer'];
			projectRepository.find.mockResolvedValue([]);
			roleRepository.find.mockResolvedValue([mock<Role>({ slug: 'project:viewer' })]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(projectService.addUser).not.toHaveBeenCalled();
			expect(entityManager.delete).not.toHaveBeenCalled();
		});

		it('should not add access if the provided role does not exist', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = ['project-1:non-existent-role'];
			projectRepository.find.mockResolvedValueOnce([mock<Project>({ id: 'project-1' })]);
			projectRepository.find.mockResolvedValueOnce([]);
			roleRepository.find.mockResolvedValue([]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(projectService.addUser).not.toHaveBeenCalled();
			expect(entityManager.delete).not.toHaveBeenCalled();
		});

		it('should remove existing access if no valid project to role mappings are found', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = [
				'nonExistentProject:non-existent-role',
				'anotherNonExistentProject:viewer',
			];
			// Mock that no projects exist
			projectRepository.find.mockResolvedValueOnce([]);
			// Mock that the user still has access to one existing project
			projectRepository.find.mockResolvedValueOnce([
				mock<Project>({ id: 'existing-project', type: 'team' }),
			]);
			// Mock that roles exist but projects don't
			roleRepository.find.mockResolvedValue([
				mock<Role>({ displayName: 'viewer', slug: 'project:viewer' }),
			]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(entityManager.delete).toHaveBeenCalledWith(ProjectRelation, {
				projectId: 'existing-project',
				userId,
			});
			expect(projectService.addUser).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('sso-user-project-access-updated', {
				projectsAdded: 0,
				projectsRemoved: 1,
				userId,
			});
			expect(logger.warn).toHaveBeenCalledWith(
				'Skipped provisioning project role for project with ID nonExistentProject, because project does not exist or is a personal project.',
				{
					userId,
					projectId: 'nonExistentProject',
					roleSlug: 'project:non-existent-role',
				},
			);
		});

		it('should remove existing access when the project role claim is empty', async () => {
			const userId = 'user-id-123';
			// The claim is empty, so no existing project lookup is needed.
			projectRepository.find.mockResolvedValueOnce([
				mock<Project>({ id: 'existing-project', type: 'team' }),
			]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, []);

			expect(entityManager.delete).toHaveBeenCalledWith(ProjectRelation, {
				projectId: 'existing-project',
				userId,
			});
			expect(projectService.addUser).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('sso-user-project-access-updated', {
				projectsAdded: 0,
				projectsRemoved: 1,
				userId,
			});
		});

		it.each([undefined, null])(
			'should remove existing team access when the project role claim is missing (%s)',
			async (missingClaim) => {
				const userId = 'user-id-123';
				projectRepository.find.mockResolvedValueOnce([
					mock<Project>({ id: 'existing-project', type: 'team' }),
				]);

				provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

				await provisioningService.provisionProjectRolesForUser(userId, missingClaim);

				expect(projectRepository.find).toHaveBeenCalledWith(
					expect.objectContaining({
						where: expect.objectContaining({ type: Not('personal') }),
					}),
				);
				expect(entityManager.delete).toHaveBeenCalledWith(ProjectRelation, {
					projectId: 'existing-project',
					userId,
				});
				expect(projectService.addUser).not.toHaveBeenCalled();
				expect(eventService.emit).toHaveBeenCalledWith('sso-user-project-access-updated', {
					projectsAdded: 0,
					projectsRemoved: 1,
					userId,
				});
			},
		);

		it('should not change access for a missing claim when project role provisioning is disabled', async () => {
			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(false);

			await provisioningService.provisionProjectRolesForUser('user-id-123', undefined);

			expect(projectRepository.find).not.toHaveBeenCalled();
			expect(entityManager.delete).not.toHaveBeenCalled();
			expect(projectService.addUser).not.toHaveBeenCalled();
		});

		it('should remove team access when the claim only references a personal project', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = ['personalProject1:viewer'];
			// Personal projects are excluded from the existing-project lookup.
			projectRepository.find.mockResolvedValueOnce([]);
			projectRepository.find.mockResolvedValueOnce([
				mock<Project>({ id: 'team-project', type: 'team' }),
			]);
			roleRepository.find.mockResolvedValue([
				mock<Role>({ displayName: 'viewer', slug: 'project:viewer' }),
			]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(projectRepository.find).toHaveBeenNthCalledWith(2, {
				where: { type: Not('personal'), projectRelations: { userId } },
				relations: ['projectRelations'],
			});
			expect(entityManager.delete).toHaveBeenCalledWith(ProjectRelation, {
				projectId: 'team-project',
				userId,
			});
			expect(projectService.addUser).not.toHaveBeenCalled();
		});

		it('should skip projectIds that reference a personal project', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = ['personalProject1:viewer', 'teamProject1:editor'];
			// Mocks query to find existing projects
			projectRepository.find.mockResolvedValueOnce([mock<Project>({ id: 'teamProject1' })]);
			// Mocks query to find currently accessible projects
			projectRepository.find.mockResolvedValueOnce([]);
			roleRepository.find.mockResolvedValue([
				mock<Role>({ displayName: 'viewer', slug: 'project:viewer' }),
				mock<Role>({ displayName: 'editor', slug: 'project:editor' }),
			]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(projectService.addUser).toHaveBeenCalledTimes(1);
			expect(projectService.addUser).toHaveBeenCalledWith(
				'teamProject1',
				{ userId, role: 'project:editor' },
				entityManager,
			);
			expect(logger.warn).toHaveBeenCalledWith(
				'Skipped provisioning project role for project with ID personalProject1, because project does not exist or is a personal project.',
				{ userId, projectId: 'personalProject1', roleSlug: 'project:viewer' },
			);
		});

		it('should provision project roles for the user', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = ['project-1:viewer', 'project-2:editor'];
			// Mocks query to find existing projects
			projectRepository.find.mockResolvedValueOnce([
				mock<Project>({ id: 'project-1' }),
				mock<Project>({ id: 'project-2' }),
			]);
			// Mocks query to find currently accessible projects
			projectRepository.find.mockResolvedValueOnce([]);
			roleRepository.find.mockResolvedValue([
				mock<Role>({ displayName: 'viewer', slug: 'project:viewer' }),
				mock<Role>({ displayName: 'editor', slug: 'project:editor' }),
			]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(projectService.addUser).toHaveBeenCalledTimes(2);
			expect(projectService.addUser).toHaveBeenCalledWith(
				'project-1',
				{ userId, role: 'project:viewer' },
				entityManager,
			);
			expect(projectService.addUser).toHaveBeenCalledWith(
				'project-2',
				{ userId, role: 'project:editor' },
				entityManager,
			);
		});

		// IAM-1938: Some IdPs send a single project role claim as a plain string instead of an array.
		it('should provision a project role when the claim is a single non-empty string', async () => {
			onTestFinished(() => {
				projectRepository.find.mockReset();
			});

			const userId = 'user-id-123';
			const projectIdToRole = 'project-1:editor';
			// Mocks query to find existing projects
			projectRepository.find.mockResolvedValueOnce([mock<Project>({ id: 'project-1' })]);
			// Mocks query to find currently accessible projects
			projectRepository.find.mockResolvedValueOnce([]);
			roleRepository.find.mockResolvedValue([
				mock<Role>({ displayName: 'editor', slug: 'project:editor' }),
			]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(projectService.addUser).toHaveBeenCalledTimes(1);
			expect(projectService.addUser).toHaveBeenCalledWith(
				'project-1',
				{ userId, role: 'project:editor' },
				entityManager,
			);
			expect(eventService.emit).toHaveBeenCalledWith('sso-user-project-access-updated', {
				projectsAdded: 1,
				projectsRemoved: 0,
				userId,
			});
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('should remove stale project access when the claim is a single non-empty string', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = 'project-1:editor';
			projectRepository.find.mockResolvedValueOnce([mock<Project>({ id: 'project-1' })]);
			projectRepository.find.mockResolvedValueOnce([
				mock<Project>({ id: 'project-1', type: 'team' }),
				mock<Project>({ id: 'project-2', type: 'team' }),
			]);
			roleRepository.find.mockResolvedValue([
				mock<Role>({ displayName: 'editor', slug: 'project:editor' }),
			]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(entityManager.delete).toHaveBeenCalledWith(ProjectRelation, {
				projectId: 'project-2',
				userId,
			});
			expect(projectService.addUser).toHaveBeenCalledWith(
				'project-1',
				{ userId, role: 'project:editor' },
				entityManager,
			);
			expect(eventService.emit).toHaveBeenCalledWith('sso-user-project-access-updated', {
				projectsAdded: 1,
				projectsRemoved: 1,
				userId,
			});
		});

		it('should filter out non-project roles', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = ['project1:admin'];
			projectRepository.find.mockResolvedValue([mock<Project>({ id: 'project1' })]);
			roleRepository.find.mockResolvedValue([]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(entityManager.delete).toHaveBeenCalledWith(ProjectRelation, {
				projectId: 'project1',
				userId,
			});
			expect(projectService.addUser).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				'Skipping project role provisioning for role with slug project:admin, because role does not exist or is not specific to projects.',
				{ userId, projectId: 'project1', roleSlug: 'project:admin' },
			);
		});

		it('removes existing access to non-personal projects that are no longer present in the provided mapping', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = ['project-1:viewer'];
			// Mocks query to find existing projects
			projectRepository.find.mockResolvedValueOnce([mock<Project>({ id: 'project-1' })]);
			// Mocks query to find currently accessible projects
			projectRepository.find.mockResolvedValueOnce([
				mock<Project>({ id: 'project-1', type: 'team' }),
				mock<Project>({ id: 'project-2', type: 'team' }),
			]);
			roleRepository.find.mockResolvedValue([
				mock<Role>({ displayName: 'viewer', slug: 'project:viewer' }),
			]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(entityManager.transaction).toHaveBeenCalledTimes(1);
			expect(entityManager.delete).toHaveBeenCalledWith(ProjectRelation, {
				projectId: 'project-2',
				userId,
			});
			expect(projectService.addUser).toHaveBeenCalledWith(
				'project-1',
				{ userId, role: 'project:viewer' },
				entityManager,
			);
		});

		it('sends telemetry event', async () => {
			const userId = 'user-id-123';
			const projectIdToRole = ['project-1:viewer', 'project-2:editor'];
			projectRepository.find.mockResolvedValueOnce([
				mock<Project>({ id: 'project-1' }),
				mock<Project>({ id: 'project-2' }),
			]);
			projectRepository.find.mockResolvedValueOnce([
				mock<Project>({ id: 'project-3', type: 'team' }),
			]);
			roleRepository.find.mockResolvedValue([
				mock<Role>({ displayName: 'viewer', slug: 'project:viewer' }),
				mock<Role>({ displayName: 'editor', slug: 'project:editor' }),
			]);

			provisioningService['isProjectRolesProvisioningEnabled'] = vi.fn().mockResolvedValue(true);

			await provisioningService.provisionProjectRolesForUser(userId, projectIdToRole);

			expect(eventService.emit).toHaveBeenCalledTimes(1);
			expect(eventService.emit).toHaveBeenCalledWith('sso-user-project-access-updated', {
				projectsAdded: 2,
				projectsRemoved: 1,
				userId,
			});
		});
	});

	describe('applyExpressionMappedProjectRoles', () => {
		it('should revoke all existing project access when projectRoleMap is empty', async () => {
			const userId = 'user-id-123';
			const existingProject = mock<Project>({ id: 'project-1' });
			projectRepository.find.mockResolvedValueOnce([existingProject]);

			await provisioningService['applyExpressionMappedProjectRoles'](userId, new Map());

			expect(entityManager.delete).toHaveBeenCalledWith(ProjectRelation, {
				projectId: 'project-1',
				userId,
			});
			expect(projectService.addUser).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('sso-user-project-access-updated', {
				projectsAdded: 0,
				projectsRemoved: 1,
				userId,
			});
		});

		it('should revoke existing access when all mapped projects are invalid', async () => {
			const userId = 'user-id-123';
			const existingProject = mock<Project>({ id: 'project-existing' });
			// First find: existingProjects lookup (none found — all invalid)
			projectRepository.find.mockResolvedValueOnce([]);
			// Second find: currentlyAccessibleProjects
			projectRepository.find.mockResolvedValueOnce([existingProject]);
			roleRepository.find.mockResolvedValue([]);

			await provisioningService['applyExpressionMappedProjectRoles'](
				userId,
				new Map([['nonExistentProject', 'project:viewer']]),
			);

			expect(entityManager.delete).toHaveBeenCalledWith(ProjectRelation, {
				projectId: 'project-existing',
				userId,
			});
			expect(projectService.addUser).not.toHaveBeenCalled();
		});

		it('should do nothing when projectRoleMap is empty and user has no existing access', async () => {
			const userId = 'user-id-123';
			projectRepository.find.mockResolvedValueOnce([]);

			await provisioningService['applyExpressionMappedProjectRoles'](userId, new Map());

			expect(entityManager.delete).not.toHaveBeenCalled();
			expect(projectService.addUser).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});

	describe('handleReloadSsoProvisioningConfiguration', () => {
		it('should reload the provisioning config', async () => {
			const originStateLoadConfig = provisioningService.loadConfig;
			provisioningService.loadConfig = vi.fn().mockResolvedValue({ foo: 'bar' });

			await provisioningService.handleReloadSsoProvisioningConfiguration();
			// @ts-expect-error - provisioningConfig is private and only accessible within the class
			expect(provisioningService.provisioningConfig).toEqual({ foo: 'bar' });

			provisioningService.loadConfig = originStateLoadConfig;
		});
	});

	describe('patchConfig', () => {
		const stubGetConfigs = (current: ProvisioningConfigDto, next: ProvisioningConfigDto) => {
			provisioningService.getConfig = vi
				.fn()
				.mockResolvedValueOnce(current)
				.mockResolvedValueOnce(next);
			provisioningService.loadConfig = vi.fn().mockResolvedValue(next);
		};

		let originStateLoadConfig: typeof provisioningService.loadConfig;
		let originStateGetConfig: typeof provisioningService.getConfig;

		beforeEach(() => {
			originStateLoadConfig = provisioningService.loadConfig;
			originStateGetConfig = provisioningService.getConfig;
		});

		afterEach(() => {
			provisioningService.loadConfig = originStateLoadConfig;
			provisioningService.getConfig = originStateGetConfig;
		});

		it('should reject an invalid patch body with a BadRequestError', async () => {
			await expect(
				provisioningService.patchConfig({ scopesProvisionInstanceRole: 'yes' }),
			).rejects.toThrow(BadRequestError);
		});

		it('should patch the provisioning config, sending out pubsub updates for other nodes to reload in multi-main setup', async () => {
			(instanceSettings as any).isMultiMain = true;

			stubGetConfigs(provisioningConfigDto, {
				...provisioningConfigDto,
				scopesProvisionInstanceRole: false,
			});

			const config = await provisioningService.patchConfig({ scopesProvisionInstanceRole: false });
			expect(config).toEqual({ ...provisioningConfigDto, scopesProvisionInstanceRole: false });
			expect(provisioningService.loadConfig).toHaveBeenCalledTimes(1);
			expect(provisioningService.getConfig).toHaveBeenCalledTimes(2);
			expect(settingsRepository.upsert).toHaveBeenCalledTimes(1);
			expect(publisher.publishCommand).toHaveBeenCalledTimes(1);
			expect(publisher.publishCommand).toHaveBeenCalledWith({
				command: 'reload-sso-provisioning-configuration',
			});
		});

		it('should wrap settings upsert and project rule cleanup in a single transaction', async () => {
			(instanceSettings as any).isMultiMain = false;

			const current: ProvisioningConfigDto = {
				...provisioningConfigDto,
				scopesProvisionProjectRoles: true,
				scopesUseExpressionMapping: false,
			};
			const next: ProvisioningConfigDto = {
				...current,
				scopesProvisionProjectRoles: false,
			};
			stubGetConfigs(current, next);
			roleMappingRuleService.deleteAllOfType.mockResolvedValue(2);

			await provisioningService.patchConfig({ scopesProvisionProjectRoles: false });

			expect(settingsEntityManager.transaction).toHaveBeenCalledTimes(1);
			expect(settingsRepository.upsert).toHaveBeenCalledTimes(1);
			expect(roleMappingRuleService.deleteAllOfType).toHaveBeenCalledTimes(1);
			expect(roleMappingRuleService.deleteAllOfType).toHaveBeenCalledWith(
				'project',
				settingsEntityManager,
			);
		});

		it('should emit role-mapping-rules-bulk-deleted with the deleted count after commit', async () => {
			(instanceSettings as any).isMultiMain = false;

			const current: ProvisioningConfigDto = {
				...provisioningConfigDto,
				scopesProvisionProjectRoles: true,
				scopesUseExpressionMapping: false,
			};
			const next: ProvisioningConfigDto = { ...current, scopesProvisionProjectRoles: false };
			stubGetConfigs(current, next);
			roleMappingRuleService.deleteAllOfType.mockResolvedValue(4);

			await provisioningService.patchConfig({ scopesProvisionProjectRoles: false });

			expect(eventService.emit).toHaveBeenCalledWith('role-mapping-rules-bulk-deleted', {
				ruleType: 'project',
				count: 4,
				reason: 'strategy-switch',
			});
		});

		it('should delete project rules when expression mapping is turned off', async () => {
			(instanceSettings as any).isMultiMain = false;

			const current: ProvisioningConfigDto = {
				...provisioningConfigDto,
				scopesProvisionInstanceRole: false,
				scopesProvisionProjectRoles: false,
				scopesUseExpressionMapping: true,
			};
			const next: ProvisioningConfigDto = {
				...current,
				scopesUseExpressionMapping: false,
				scopesProvisionInstanceRole: true,
			};
			stubGetConfigs(current, next);
			roleMappingRuleService.deleteAllOfType.mockResolvedValue(1);

			await provisioningService.patchConfig({
				scopesUseExpressionMapping: false,
				scopesProvisionInstanceRole: true,
			});

			expect(roleMappingRuleService.deleteAllOfType).toHaveBeenCalledWith(
				'project',
				settingsEntityManager,
			);
		});

		it('should delete project rules when the caller passes explicit deleteProjectRules=true without changing strategy flags', async () => {
			(instanceSettings as any).isMultiMain = false;

			const current: ProvisioningConfigDto = {
				...provisioningConfigDto,
				scopesProvisionInstanceRole: false,
				scopesProvisionProjectRoles: false,
				scopesUseExpressionMapping: true,
			};
			stubGetConfigs(current, current);
			roleMappingRuleService.deleteAllOfType.mockResolvedValue(3);

			await provisioningService.patchConfig({ deleteProjectRules: true });

			expect(roleMappingRuleService.deleteAllOfType).toHaveBeenCalledWith(
				'project',
				settingsEntityManager,
			);
			expect(eventService.emit).toHaveBeenCalledWith('role-mapping-rules-bulk-deleted', {
				ruleType: 'project',
				count: 3,
				reason: 'strategy-switch',
			});
		});

		it('should not touch project rules when the strategy does not drop project-role management', async () => {
			(instanceSettings as any).isMultiMain = false;

			stubGetConfigs(provisioningConfigDto, {
				...provisioningConfigDto,
				scopesProvisionInstanceRole: false,
			});

			await provisioningService.patchConfig({ scopesProvisionInstanceRole: false });

			expect(roleMappingRuleService.deleteAllOfType).not.toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalledWith(
				'role-mapping-rules-bulk-deleted',
				expect.anything(),
			);
		});

		it('should persist deleteProjectRules only as a transient flag, never to settings', async () => {
			(instanceSettings as any).isMultiMain = false;

			const current: ProvisioningConfigDto = {
				...provisioningConfigDto,
				scopesProvisionProjectRoles: true,
			};
			const next: ProvisioningConfigDto = { ...current, scopesProvisionProjectRoles: false };
			stubGetConfigs(current, next);
			roleMappingRuleService.deleteAllOfType.mockResolvedValue(0);

			await provisioningService.patchConfig({
				scopesProvisionProjectRoles: false,
				deleteProjectRules: true,
			});

			const upsertCall = settingsRepository.upsert.mock.calls[0]?.[0] as {
				value: string;
			};
			expect(upsertCall.value).toBeDefined();
			expect(JSON.parse(upsertCall.value)).not.toHaveProperty('deleteProjectRules');
		});

		it('should still broadcast reload-sso-provisioning-configuration after cleanup in multi-main', async () => {
			(instanceSettings as any).isMultiMain = true;

			const current: ProvisioningConfigDto = {
				...provisioningConfigDto,
				scopesProvisionProjectRoles: true,
			};
			const next: ProvisioningConfigDto = { ...current, scopesProvisionProjectRoles: false };
			stubGetConfigs(current, next);
			roleMappingRuleService.deleteAllOfType.mockResolvedValue(1);

			const transactionInvocationOrder: string[] = [];
			settingsEntityManager.transaction.mockImplementation(async (cb) => {
				transactionInvocationOrder.push('tx:enter');
				// @ts-expect-error Mock
				await cb(settingsEntityManager);
				transactionInvocationOrder.push('tx:exit');
			});
			publisher.publishCommand.mockImplementation(async () => {
				transactionInvocationOrder.push('pubsub');
			});

			await provisioningService.patchConfig({ scopesProvisionProjectRoles: false });

			expect(roleMappingRuleService.deleteAllOfType).toHaveBeenCalledTimes(1);
			expect(publisher.publishCommand).toHaveBeenCalledWith({
				command: 'reload-sso-provisioning-configuration',
			});
			// Pubsub must fire after transaction has fully committed.
			expect(transactionInvocationOrder).toEqual(['tx:enter', 'tx:exit', 'pubsub']);
		});

		it('should not commit settings upsert if the rule cleanup throws inside the transaction', async () => {
			(instanceSettings as any).isMultiMain = false;

			const current: ProvisioningConfigDto = {
				...provisioningConfigDto,
				scopesProvisionProjectRoles: true,
			};
			stubGetConfigs(current, { ...current, scopesProvisionProjectRoles: false });

			roleMappingRuleService.deleteAllOfType.mockRejectedValue(new Error('cleanup failed'));
			// Simulate real TX behaviour — a throw in the callback rejects the transaction promise,
			// and the outer patchConfig must propagate the error.
			settingsEntityManager.transaction.mockImplementation(async (cb) => {
				// @ts-expect-error Mock
				return await cb(settingsEntityManager);
			});

			await expect(
				provisioningService.patchConfig({ scopesProvisionProjectRoles: false }),
			).rejects.toThrow('cleanup failed');

			expect(eventService.emit).not.toHaveBeenCalledWith(
				'role-mapping-rules-bulk-deleted',
				expect.anything(),
			);
		});

		describe('defaultInstanceRole', () => {
			beforeEach(() => {
				(instanceSettings as any).isMultiMain = false;
			});

			it('should accept and persist block access', async () => {
				stubGetConfigs(provisioningConfigDto, {
					...provisioningConfigDto,
					defaultInstanceRole: BLOCK_ACCESS_ASSIGNMENT,
				});

				await provisioningService.patchConfig({
					defaultInstanceRole: BLOCK_ACCESS_ASSIGNMENT,
				});

				expect(roleRepository.findOne).not.toHaveBeenCalled();
				expect(settingsRepository.upsert).toHaveBeenCalledWith(
					expect.objectContaining({
						value: expect.stringContaining(`"defaultInstanceRole":"${BLOCK_ACCESS_ASSIGNMENT}"`),
					}),
					{ conflictPaths: ['key'] },
				);
			});

			it('should accept an assignable global role', async () => {
				stubGetConfigs(provisioningConfigDto, {
					...provisioningConfigDto,
					defaultInstanceRole: 'global:custom-abc123',
				});
				roleRepository.findOne.mockResolvedValue(
					mock<Role>({ slug: 'global:custom-abc123', roleType: 'global' }),
				);

				await provisioningService.patchConfig({ defaultInstanceRole: 'global:custom-abc123' });

				expect(settingsRepository.upsert).toHaveBeenCalledTimes(1);
			});

			it('should reject a role that does not exist', async () => {
				stubGetConfigs(provisioningConfigDto, provisioningConfigDto);
				roleRepository.findOne.mockResolvedValue(null);

				await expect(
					provisioningService.patchConfig({ defaultInstanceRole: 'global:unknown' }),
				).rejects.toThrow(BadRequestError);
				expect(settingsRepository.upsert).not.toHaveBeenCalled();
			});

			it('should reject a non-global role', async () => {
				stubGetConfigs(provisioningConfigDto, provisioningConfigDto);
				roleRepository.findOne.mockResolvedValue(
					mock<Role>({ slug: 'project:editor', roleType: 'project' }),
				);

				await expect(
					provisioningService.patchConfig({ defaultInstanceRole: 'project:editor' }),
				).rejects.toThrow(BadRequestError);
				expect(settingsRepository.upsert).not.toHaveBeenCalled();
			});

			it('should reject the owner role', async () => {
				stubGetConfigs(provisioningConfigDto, provisioningConfigDto);
				roleRepository.findOne.mockResolvedValue(
					mock<Role>({ slug: 'global:owner', roleType: 'global' }),
				);

				await expect(
					provisioningService.patchConfig({ defaultInstanceRole: 'global:owner' }),
				).rejects.toThrow(BadRequestError);
				expect(settingsRepository.upsert).not.toHaveBeenCalled();
			});

			it('should reject the agent role', async () => {
				stubGetConfigs(provisioningConfigDto, provisioningConfigDto);
				roleRepository.findOne.mockResolvedValue(
					mock<Role>({ slug: 'global:agent', roleType: 'global' }),
				);

				await expect(
					provisioningService.patchConfig({ defaultInstanceRole: 'global:agent' }),
				).rejects.toThrow(BadRequestError);
				expect(settingsRepository.upsert).not.toHaveBeenCalled();
			});

			it('should clear the field when patched with null', async () => {
				const current: ProvisioningConfigDto = {
					...provisioningConfigDto,
					defaultInstanceRole: BLOCK_ACCESS_ASSIGNMENT,
				};
				stubGetConfigs(current, provisioningConfigDto);

				await provisioningService.patchConfig({ defaultInstanceRole: null });

				expect(settingsRepository.upsert).toHaveBeenCalledWith(
					expect.objectContaining({
						value: expect.not.stringContaining('defaultInstanceRole'),
					}),
					{ conflictPaths: ['key'] },
				);
			});
		});
	});

	describe('isProvisioningEnabled', () => {
		it('should return true if the provisioning config is enabled', async () => {
			const originStateGetConfig = provisioningService.getConfig;

			const provisioningConfig = {
				...provisioningConfigDto,
				scopesProvisionInstanceRole: true,
				scopesProvisionProjectRoles: true,
			};
			provisioningService.getConfig = vi.fn().mockResolvedValue(provisioningConfig);
			const isProvisioningEnabled = await provisioningService.isProvisioningEnabled();
			expect(isProvisioningEnabled).toBe(true);

			provisioningService.getConfig = originStateGetConfig;
		});

		it('should return false if the provisioning config is not enabled', async () => {
			const originStateGetConfig = provisioningService.getConfig;

			const provisioningConfig = {
				...provisioningConfigDto,
				scopesProvisionInstanceRole: false,
				scopesProvisionProjectRoles: false,
			};
			provisioningService.getConfig = vi.fn().mockResolvedValue(provisioningConfig);
			const isProvisioningEnabled = await provisioningService.isProvisioningEnabled();
			expect(isProvisioningEnabled).toBe(false);

			provisioningService.getConfig = originStateGetConfig;
		});
	});

	describe('provisionExpressionMappedRolesForUser', () => {
		const person = mock<Person>({
			id: 'user-1',
			email: 'test@example.com',
			role: mock<Role>({ slug: 'global:member', roleType: 'global' }),
		});

		beforeEach(() => {
			provisioningService['isExpressionMappingEnabled'] = vi.fn().mockResolvedValue(true);
			provisioningService['buildRoleMappingConfig'] = vi.fn().mockResolvedValue({
				instanceRoleRules: [],
				projectRoleRules: [],
				fallbackInstanceRole: 'global:member',
			});
			// Default: both scopes have mapping rules (the common expression-mapping case).
			roleMappingRuleRepository.count.mockResolvedValue(1);
			// Mock getPreviousProjectRoles — no existing project access
			projectRepository.find.mockResolvedValue([]);
		});

		it('should emit expression-mapping-roles-resolved with metadata', async () => {
			roleResolverService.resolveRoles.mockResolvedValue({
				instanceRole: {
					role: 'global:admin',
					matchedRuleId: 'rule-1',
					expression: '{{ $claims.role === "admin" }}',
					isFallback: false,
				},
				projectRoles: new Map([
					[
						'proj-1',
						{
							projectId: 'proj-1',
							role: 'project:editor',
							matchedRuleId: 'rule-2',
							expression: '{{ true }}',
						},
					],
				]),
			});
			roleRepository.findOneOrFail.mockResolvedValue(
				mock<Role>({ slug: 'global:admin', roleType: 'global' }),
			);

			const context = { $claims: { role: 'admin' }, $provider: 'oidc' as const };

			await provisioningService.provisionExpressionMappedRolesForUser(person, context);

			expect(eventService.emit).toHaveBeenCalledWith('expression-mapping-roles-resolved', {
				userId: 'user-1',
				userEmail: 'test@example.com',
				provider: 'oidc',
				instanceRole: {
					role: 'global:admin',
					previousRole: 'global:member',
					changed: true,
					matchedRuleId: 'rule-1',
					expression: '{{ $claims.role === "admin" }}',
					isFallback: false,
				},
				projectRoles: [
					{
						projectId: 'proj-1',
						role: 'project:editor',
						previousRole: null,
						changed: true,
						matchedRuleId: 'rule-2',
						expression: '{{ true }}',
					},
				],
				removedProjectIds: [],
			});
		});

		it('should not promote a non-owner user to global:owner via expression mapping', async () => {
			roleResolverService.resolveRoles.mockResolvedValue({
				instanceRole: {
					role: 'global:owner',
					matchedRuleId: 'rule-1',
					expression: '{{ true }}',
					isFallback: false,
				},
				projectRoles: new Map(),
			});
			roleRepository.findOneOrFail.mockResolvedValue(
				mock<Role>({ slug: 'global:owner', roleType: 'global' }),
			);

			const context = { $claims: { role: 'owner' }, $provider: 'oidc' as const };

			await provisioningService.provisionExpressionMappedRolesForUser(person, context);

			expect(userService.changeUserRole).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				expect.stringContaining('global:owner'),
				expect.objectContaining({ userId: person.id }),
			);
		});

		it('should not assign the agent role via expression mapping', async () => {
			roleResolverService.resolveRoles.mockResolvedValue({
				instanceRole: {
					role: 'global:agent',
					matchedRuleId: 'rule-1',
					expression: '{{ true }}',
					isFallback: false,
				},
				projectRoles: new Map(),
			});
			roleRepository.findOneOrFail.mockResolvedValue(
				mock<Role>({ slug: 'global:agent', roleType: 'global' }),
			);

			const context = { $claims: {}, $provider: 'oidc' as const };

			await provisioningService.provisionExpressionMappedRolesForUser(person, context);

			expect(userService.changeUserRole).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				`Skipping instance role provisioning. Cannot assign reserved role: global:agent to user: ${person.id}`,
				expect.objectContaining({ userId: person.id }),
			);
		});

		it('should not emit when expression mapping is disabled', async () => {
			provisioningService['isExpressionMappingEnabled'] = vi.fn().mockResolvedValue(false);

			const context = { $claims: {}, $provider: 'saml' as const };
			await provisioningService.provisionExpressionMappedRolesForUser(person, context);

			expect(eventService.emit).not.toHaveBeenCalledWith(
				'expression-mapping-roles-resolved',
				expect.anything(),
			);
		});

		it('should emit a debug log summarising the resolution without leaking claim values', async () => {
			roleResolverService.resolveRoles.mockResolvedValue({
				instanceRole: {
					role: 'global:member',
					matchedRuleId: null,
					expression: null,
					isFallback: true,
				},
				projectRoles: new Map(),
			});
			roleRepository.findOneOrFail.mockResolvedValue(
				mock<Role>({ slug: 'global:member', roleType: 'global' }),
			);

			const context = {
				$claims: { groups: ['admins'], email: 'test@example.com' },
				$provider: 'oidc' as const,
			};
			await provisioningService.provisionExpressionMappedRolesForUser(person, context);

			expect(logger.debug).toHaveBeenCalledWith('SSO role resolution complete', {
				userId: 'user-1',
				provider: 'oidc',
				claimKeys: ['email', 'groups'],
				matchedInstanceRuleId: null,
				isFallback: true,
				matchedProjectRuleIds: [],
			});
		});

		it('should detect removed projects and role changes', async () => {
			const existingProject = mock<Project>({
				id: 'old-proj-1',
				projectRelations: [
					mock<ProjectRelation>({
						userId: 'user-1',
						role: mock<Role>({ slug: 'project:viewer' }),
					}),
				],
			});
			// First call is getPreviousProjectRoles, second is from applyExpressionMappedProjectRoles
			projectRepository.find
				.mockResolvedValueOnce([existingProject])
				.mockResolvedValueOnce([existingProject]);

			roleResolverService.resolveRoles.mockResolvedValue({
				instanceRole: {
					role: 'global:member',
					matchedRuleId: null,
					expression: null,
					isFallback: true,
				},
				projectRoles: new Map(),
			});

			const context = { $claims: {}, $provider: 'oidc' as const };
			await provisioningService.provisionExpressionMappedRolesForUser(person, context);

			expect(eventService.emit).toHaveBeenCalledWith(
				'expression-mapping-roles-resolved',
				expect.objectContaining({
					removedProjectIds: ['old-proj-1'],
					instanceRole: expect.objectContaining({
						isFallback: true,
						changed: false,
						previousRole: 'global:member',
					}),
				}),
			);
		});

		it('preserves manually-assigned project access when only instance rules exist', async () => {
			roleMappingRuleRepository.count.mockImplementation(async (options) => {
				const type = (options as { where?: { type?: string } } | undefined)?.where?.type;
				return type === 'project' ? 0 : 1;
			});

			const manuallyAddedProject = mock<Project>({
				id: 'proj-manual',
				projectRelations: [
					mock<ProjectRelation>({ userId: 'user-1', role: mock<Role>({ slug: 'project:editor' }) }),
				],
			});
			projectRepository.find.mockResolvedValue([manuallyAddedProject]);
			roleResolverService.resolveRoles.mockResolvedValue({
				instanceRole: {
					role: 'global:member',
					matchedRuleId: null,
					expression: null,
					isFallback: true,
				},
				projectRoles: new Map(),
			});
			roleRepository.findOneOrFail.mockResolvedValue(
				mock<Role>({ slug: 'global:member', roleType: 'global' }),
			);

			const context = { $claims: {}, $provider: 'oidc' as const };
			await provisioningService.provisionExpressionMappedRolesForUser(person, context);

			// No project rules => project roles are not managed => manual access must survive.
			expect(entityManager.delete).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith(
				'expression-mapping-roles-resolved',
				expect.objectContaining({ projectRoles: [], removedProjectIds: [] }),
			);
		});

		it('preserves manually-assigned instance role when only project rules exist', async () => {
			roleMappingRuleRepository.count.mockImplementation(async (options) => {
				const type = (options as { where?: { type?: string } } | undefined)?.where?.type;
				return type === 'project' ? 1 : 0;
			});
			projectRepository.find.mockResolvedValue([]);
			roleResolverService.resolveRoles.mockResolvedValue({
				instanceRole: {
					role: 'global:admin',
					matchedRuleId: null,
					expression: null,
					isFallback: true,
				},
				projectRoles: new Map(),
			});
			// Resolved role (global:admin) differs from the user's current role, so an ungated engine
			// would apply it — the gate must prevent that.
			roleRepository.findOneOrFail.mockResolvedValue(
				mock<Role>({ slug: 'global:admin', roleType: 'global' }),
			);

			const context = { $claims: {}, $provider: 'oidc' as const };
			await provisioningService.provisionExpressionMappedRolesForUser(person, context);

			// No instance rules => instance role is not managed => manual role must survive.
			expect(userService.changeUserRole).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith(
				'expression-mapping-roles-resolved',
				expect.objectContaining({ instanceRole: expect.objectContaining({ changed: false }) }),
			);
		});
	});

	describe('managed role checks', () => {
		// Stub the leaf config getters directly: other suites in this file replace these private
		// methods with persistent mocks and the file uses clearAllMocks (which doesn't restore them),
		// so relying on getConfig here would inherit their state.
		const setEnabled = ({
			instanceProvisioning = false,
			projectProvisioning = false,
			expressionMapping = false,
		}: {
			instanceProvisioning?: boolean;
			projectProvisioning?: boolean;
			expressionMapping?: boolean;
		}) => {
			provisioningService['isInstanceRoleProvisioningEnabled'] = vi
				.fn()
				.mockResolvedValue(instanceProvisioning);
			provisioningService['isProjectRolesProvisioningEnabled'] = vi
				.fn()
				.mockResolvedValue(projectProvisioning);
			provisioningService.isExpressionMappingEnabled = vi.fn().mockResolvedValue(expressionMapping);
		};

		const setRules = ({ instance = 0, project = 0 }: { instance?: number; project?: number }) => {
			roleMappingRuleRepository.count.mockImplementation(async (options) => {
				const type = (options as { where?: { type?: string } } | undefined)?.where?.type;
				return type === 'project' ? project : instance;
			});
		};

		const setSsoLogin = (on: boolean) =>
			vi.spyOn(ssoHelpers, 'isSamlOrOidcLoginEnabled').mockReturnValue(on);

		beforeEach(() => setSsoLogin(true));
		afterAll(() => vi.restoreAllMocks());

		describe('while SAML or OIDC sign-in is off', () => {
			beforeEach(() => setSsoLogin(false));

			it('does not manage roles when claim provisioning is enabled', async () => {
				setEnabled({ instanceProvisioning: true, projectProvisioning: true });
				expect(await provisioningService.isInstanceRoleManaged()).toBe(false);
				expect(await provisioningService.isProjectRoleManaged()).toBe(false);
			});

			it('does not manage roles when expression mapping has rules for both scopes', async () => {
				setEnabled({ expressionMapping: true });
				setRules({ instance: 1, project: 1 });
				expect(await provisioningService.isInstanceRoleManaged()).toBe(false);
				expect(await provisioningService.isProjectRoleManaged()).toBe(false);
				expect(roleMappingRuleRepository.count).not.toHaveBeenCalled();
			});
		});

		describe('isProjectRoleManaged', () => {
			it('is managed when project role claim provisioning is enabled', async () => {
				setEnabled({ projectProvisioning: true });
				expect(await provisioningService.isProjectRoleManaged()).toBe(true);
			});

			it('is managed when expression mapping is enabled and project rules exist', async () => {
				setEnabled({ expressionMapping: true });
				setRules({ project: 1 });
				expect(await provisioningService.isProjectRoleManaged()).toBe(true);
			});

			it('is not managed when expression mapping is enabled but only instance rules exist', async () => {
				setEnabled({ expressionMapping: true });
				setRules({ instance: 2, project: 0 });
				expect(await provisioningService.isProjectRoleManaged()).toBe(false);
			});

			it('is not managed when nothing is enabled', async () => {
				setEnabled({});
				setRules({});
				expect(await provisioningService.isProjectRoleManaged()).toBe(false);
			});
		});

		describe('isInstanceRoleManaged', () => {
			it('is managed when instance role claim provisioning is enabled', async () => {
				setEnabled({ instanceProvisioning: true });
				expect(await provisioningService.isInstanceRoleManaged()).toBe(true);
			});

			it('is managed when expression mapping is enabled and instance rules exist', async () => {
				setEnabled({ expressionMapping: true });
				setRules({ instance: 1 });
				expect(await provisioningService.isInstanceRoleManaged()).toBe(true);
			});

			it('is not managed when expression mapping is enabled but only project rules exist', async () => {
				setEnabled({ expressionMapping: true });
				setRules({ instance: 0, project: 3 });
				expect(await provisioningService.isInstanceRoleManaged()).toBe(false);
			});
		});
	});
});

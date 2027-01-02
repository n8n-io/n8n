import { mockInstance } from '@n8n/backend-test-utils';
import type { AuthIdentity } from '@n8n/db';
import { generateNanoId, Person, AuthIdentityRepository, PersonRepository } from '@n8n/db';
import { Container } from '@n8n/di';

import { UrlService } from '@n8n/backend-services';

import * as ssoHelpers from '@/sso.ee/sso-helpers';

import * as helpers from '../saml-helpers';
import type { SamlUserAttributes } from '../types';

const personRepository = mockInstance(PersonRepository);
mockInstance(AuthIdentityRepository);

describe('sso/saml/samlHelpers', () => {
	describe('updateUserFromSamlAttributes', () => {
		// We need to use `save` so that that the subscriber in
		// packages/@n8n/db/src/entities/Project.ts receives the full user.
		// With `update` it would only receive the updated fields, e.g. the `id`
		// would be missing.
		test('saves the whole person, not only the changed fields', async () => {
			//
			// ARRANGE
			//
			const person = Object.assign(new Person(), {
				id: generateNanoId(),
				authIdentities: [] as AuthIdentity[],
			});
			const samlUserAttributes: SamlUserAttributes = {
				firstName: 'Nathan',
				lastName: 'Nathaniel',
				email: 'n@8.n',
				userPrincipalName: 'Huh?',
				n8nInstanceRole: 'n8n_instance_role',
			};

			personRepository.findByIdWithRole.mockResolvedValueOnce(person);
			personRepository.save.mockResolvedValueOnce(person);

			//
			// ACT
			//
			await helpers.updateUserFromSamlAttributes(person, samlUserAttributes);

			//
			// ASSERT
			//
			expect(personRepository.save).toHaveBeenCalledWith(person);
			expect(person.firstName).toBe(samlUserAttributes.firstName);
			expect(person.lastName).toBe(samlUserAttributes.lastName);
			expect(person.authIdentities).toEqual([
				expect.objectContaining({
					providerId: samlUserAttributes.userPrincipalName,
					providerType: 'saml',
				}),
			]);
		});
	});

	describe('getMappedSamlAttributesFromFlowResult', () => {
		test('maps an omitted project roles attribute to an empty list when provisioning is enabled', () => {
			const flowResult = {
				extract: {
					attributes: {
						email: 'test@test.com',
						firstName: 'test',
						lastName: 'test',
						userPrincipalName: 'test',
					},
				},
			} as any;
			const attributeMapping = {
				email: 'email',
				firstName: 'firstName',
				lastName: 'lastName',
				userPrincipalName: 'userPrincipalName',
			};
			const jitClaimNames = {
				instanceRole: 'instanceRole',
				projectRoles: 'projectRoles',
			};

			const result = helpers.getMappedSamlAttributesFromFlowResult(
				flowResult,
				attributeMapping,
				jitClaimNames,
			);

			expect(result).toEqual({
				attributes: {
					email: 'test@test.com',
					firstName: 'test',
					lastName: 'test',
					userPrincipalName: 'test',
					n8nProjectRoles: [],
				},
				missingAttributes: [],
				rawAttributes: {
					email: 'test@test.com',
					firstName: 'test',
					lastName: 'test',
					userPrincipalName: 'test',
				},
			});
		});

		test('returns the email verification attribute when it is mapped', () => {
			const flowResult = {
				extract: {
					attributes: {
						email: 'test@test.com',
						firstName: 'test',
						lastName: 'test',
						userPrincipalName: 'test',
						emailVerified: ['true'],
					},
				},
			} as any;
			const attributeMapping = {
				email: 'email',
				firstName: 'firstName',
				lastName: 'lastName',
				userPrincipalName: 'userPrincipalName',
				emailVerified: 'emailVerified',
			};

			const result = helpers.getMappedSamlAttributesFromFlowResult(flowResult, attributeMapping, {
				instanceRole: null,
				projectRoles: null,
			});

			expect(result.attributes?.emailVerified).toBe('true');
			expect(result.missingAttributes).toEqual([]);
		});

		test('does not report a mapped email verification attribute that the response lacks', () => {
			const flowResult = {
				extract: {
					attributes: {
						email: 'test@test.com',
						firstName: 'test',
						lastName: 'test',
						userPrincipalName: 'test',
					},
				},
			} as any;
			const attributeMapping = {
				email: 'email',
				firstName: 'firstName',
				lastName: 'lastName',
				userPrincipalName: 'userPrincipalName',
				emailVerified: 'emailVerified',
			};

			const result = helpers.getMappedSamlAttributesFromFlowResult(flowResult, attributeMapping, {
				instanceRole: null,
				projectRoles: null,
			});

			expect(result.attributes?.emailVerified).toBeUndefined();
			expect(result.missingAttributes).toEqual([]);
		});

		test('returns the missing attributes from the flow result', () => {
			const flowResult = {
				extract: {
					attributes: {
						email: 'test@test.com',
					},
				},
			} as any;
			const attributeMapping = {
				email: 'email',
				firstName: 'firstName',
				lastName: 'lastName',
				userPrincipalName: 'userPrincipalName',
			};
			const jitClaimNames = {
				instanceRole: 'instanceRole',
				projectRoles: 'projectRoles',
			};

			const result = helpers.getMappedSamlAttributesFromFlowResult(
				flowResult,
				attributeMapping,
				jitClaimNames,
			);

			expect(result).toEqual({
				attributes: {
					email: 'test@test.com',
					n8nProjectRoles: [],
				},
				missingAttributes: ['userPrincipalName', 'firstName', 'lastName'],
				rawAttributes: { email: 'test@test.com' },
			});
		});
		test('returns the attributes from the flow result with instance role', () => {
			const flowResult = {
				extract: {
					attributes: {
						email: 'test@test.com',
						firstName: 'test',
						lastName: 'test',
						userPrincipalName: 'test',
						instanceRole: 'instanceRole',
					},
				},
			} as any;
			const attributeMapping = {
				email: 'email',
				instanceRole: 'instanceRole',
				firstName: 'firstName',
				lastName: 'lastName',
				userPrincipalName: 'userPrincipalName',
			};
			const jitClaimNames = {
				instanceRole: 'instanceRole',
				projectRoles: 'projectRoles',
			};
			const result = helpers.getMappedSamlAttributesFromFlowResult(
				flowResult,
				attributeMapping,
				jitClaimNames,
			);
			expect(result).toEqual({
				attributes: {
					email: 'test@test.com',
					n8nInstanceRole: 'instanceRole',
					firstName: 'test',
					lastName: 'test',
					userPrincipalName: 'test',
					n8nProjectRoles: [],
				},
				missingAttributes: [],
				rawAttributes: {
					email: 'test@test.com',
					firstName: 'test',
					lastName: 'test',
					userPrincipalName: 'test',
					instanceRole: 'instanceRole',
				},
			});
		});
	});

	test('returns the attributes from the flow result with project roles', () => {
		const flowResult = {
			extract: {
				attributes: {
					email: 'test@test.com',
					firstName: 'test',
					lastName: 'test',
					userPrincipalName: 'test',
					projectRoles: ['projectRole1', 'projectRole2'],
				},
			},
		} as any;
		const attributeMapping = {
			email: 'email',
			instanceRole: 'instanceRole',
			firstName: 'firstName',
			lastName: 'lastName',
			userPrincipalName: 'userPrincipalName',
		};
		const jitClaimNames = {
			instanceRole: 'instanceRole',
			projectRoles: 'projectRoles',
		};
		const result = helpers.getMappedSamlAttributesFromFlowResult(
			flowResult,
			attributeMapping,
			jitClaimNames,
		);
		expect(result).toEqual({
			attributes: {
				email: 'test@test.com',
				firstName: 'test',
				lastName: 'test',
				userPrincipalName: 'test',
				n8nProjectRoles: ['projectRole1', 'projectRole2'],
			},
			missingAttributes: [],
			rawAttributes: {
				email: 'test@test.com',
				firstName: 'test',
				lastName: 'test',
				userPrincipalName: 'test',
				projectRoles: ['projectRole1', 'projectRole2'],
			},
		});
	});

	test('maps single projectRoles string to array', () => {
		const flowResult = {
			extract: {
				attributes: {
					email: 'test@test.com',
					firstName: 'test',
					lastName: 'test',
					userPrincipalName: 'test',
					projectRoles: 'projectRole1',
				},
			},
		} as any;
		const attributeMapping = {
			email: 'email',
			instanceRole: 'instanceRole',
			firstName: 'firstName',
			lastName: 'lastName',
			userPrincipalName: 'userPrincipalName',
		};
		const jitClaimNames = {
			instanceRole: 'instanceRole',
			projectRoles: 'projectRoles',
		};
		const result = helpers.getMappedSamlAttributesFromFlowResult(
			flowResult,
			attributeMapping,
			jitClaimNames,
		);
		expect(result).toEqual({
			attributes: {
				email: 'test@test.com',
				firstName: 'test',
				lastName: 'test',
				userPrincipalName: 'test',
				n8nProjectRoles: ['projectRole1'],
			},
			missingAttributes: [],
			rawAttributes: {
				email: 'test@test.com',
				firstName: 'test',
				lastName: 'test',
				userPrincipalName: 'test',
				projectRoles: 'projectRole1',
			},
		});
	});

	test('includes all raw attributes including custom ones not in the mapping', () => {
		const flowResult = {
			extract: {
				attributes: {
					email: 'test@test.com',
					firstName: 'test',
					lastName: 'test',
					userPrincipalName: 'test',
					customDepartment: 'engineering',
					groups: ['devops', 'n8n-admins'],
				},
			},
		} as any;
		const attributeMapping = {
			email: 'email',
			firstName: 'firstName',
			lastName: 'lastName',
			userPrincipalName: 'userPrincipalName',
		};
		const jitClaimNames = { instanceRole: null, projectRoles: null };

		const result = helpers.getMappedSamlAttributesFromFlowResult(
			flowResult,
			attributeMapping,
			jitClaimNames,
		);

		expect(result.attributes?.n8nProjectRoles).toBeUndefined();
		expect(result.rawAttributes).toEqual({
			email: 'test@test.com',
			firstName: 'test',
			lastName: 'test',
			userPrincipalName: 'test',
			customDepartment: 'engineering',
			groups: ['devops', 'n8n-admins'],
		});
	});

	test('returns empty rawAttributes when flowResult has no attributes', () => {
		const flowResult = { extract: {} } as any;
		const attributeMapping = {
			email: 'email',
			firstName: 'firstName',
			lastName: 'lastName',
			userPrincipalName: 'userPrincipalName',
		};
		const jitClaimNames = { instanceRole: null, projectRoles: null };

		const result = helpers.getMappedSamlAttributesFromFlowResult(
			flowResult,
			attributeMapping,
			jitClaimNames,
		);

		expect(result.rawAttributes).toEqual({});
	});

	describe('isConnectionTestRequest', () => {
		const baseUrl = 'http://localhost:5678';
		const testReturnUrl = `${baseUrl}/config/test/return`;

		beforeAll(() => {
			const urlService = mockInstance(UrlService);
			urlService.getInstanceBaseUrl.mockReturnValue(baseUrl);
			Container.set(UrlService, urlService);
		});

		test('returns true when RelayState matches the test return URL exactly', () => {
			expect(helpers.isConnectionTestRequest({ RelayState: testReturnUrl })).toBe(true);
		});

		test('returns true when RelayState starts with the test return URL (with testId)', () => {
			expect(helpers.isConnectionTestRequest({ RelayState: `${testReturnUrl}?t=abc123` })).toBe(
				true,
			);
		});

		test('returns false when RelayState is unrelated', () => {
			expect(helpers.isConnectionTestRequest({ RelayState: '/workflow/123' })).toBe(false);
		});

		test('returns false when RelayState is missing', () => {
			expect(helpers.isConnectionTestRequest({})).toBe(false);
		});
	});

	describe('setSamlLoginEnabled', () => {
		const emitSsoLoginDisabled = () => vi.mocked(ssoHelpers.emitSsoLoginDisabled);

		beforeEach(() => {
			vi.spyOn(ssoHelpers, 'setCurrentAuthenticationMethod').mockResolvedValue();
			vi.spyOn(ssoHelpers, 'emitSsoLoginDisabled').mockResolvedValue();
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		test('emits sso-login-disabled when SAML login turns off', async () => {
			vi.spyOn(ssoHelpers, 'getCurrentAuthenticationMethod').mockReturnValue('saml');

			await helpers.setSamlLoginEnabled(false);

			expect(ssoHelpers.setCurrentAuthenticationMethod).toHaveBeenCalledWith('email');
			expect(emitSsoLoginDisabled()).toHaveBeenCalledExactlyOnceWith('saml');
		});

		test.each(['email', 'oidc', 'ldap'] as const)(
			'does not emit when SAML is off and the method is %s',
			async (method) => {
				vi.spyOn(ssoHelpers, 'getCurrentAuthenticationMethod').mockReturnValue(method);

				await helpers.setSamlLoginEnabled(false);

				expect(emitSsoLoginDisabled()).not.toHaveBeenCalled();
			},
		);

		test.each(['email', 'saml'] as const)(
			'does not emit when SAML login turns on from %s',
			async (method) => {
				vi.spyOn(ssoHelpers, 'getCurrentAuthenticationMethod').mockReturnValue(method);

				await helpers.setSamlLoginEnabled(true);

				expect(ssoHelpers.setCurrentAuthenticationMethod).toHaveBeenCalledWith('saml');
				expect(emitSsoLoginDisabled()).not.toHaveBeenCalled();
			},
		);
	});

	describe('extractTestIdFromRelayState', () => {
		test('returns the value of the t query parameter', () => {
			expect(
				helpers.extractTestIdFromRelayState('http://localhost:5678/config/test/return?t=tok123'),
			).toBe('tok123');
		});

		test('returns undefined when t query parameter is absent', () => {
			expect(
				helpers.extractTestIdFromRelayState('http://localhost:5678/config/test/return'),
			).toBeUndefined();
		});

		test('returns undefined when RelayState is empty or malformed', () => {
			expect(helpers.extractTestIdFromRelayState(undefined)).toBeUndefined();
			expect(helpers.extractTestIdFromRelayState('')).toBeUndefined();
			expect(helpers.extractTestIdFromRelayState('not-a-url')).toBeUndefined();
		});
	});
});

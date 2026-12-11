import { mock } from 'vitest-mock-extended';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project, ProjectListItem } from '@/features/collaboration/projects/projects.types';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import type { ICredentialType, INode, INodeTypeDescription } from 'n8n-workflow';

import { mockedStore } from '@/__tests__/utils';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import type { IUser } from '@n8n/rest-api-client/api/users';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import { mockRestrictedCredentialTypes } from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';
import { useCredentialsStore } from '../../credentials.store';
import type { ICredentialsDecryptedResponse } from '../../credentials.types';
import { useCredentialForm } from '../useCredentialForm';
import { probeCredential } from '../../credentials.api';

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: vi.fn(), showMessage: vi.fn() }),
}));
vi.mock('@/app/composables/useNodeHelpers', () => ({
	useNodeHelpers: () => ({ displayParameter: () => true }),
}));
vi.mock('@/features/credentials/credentials.api', async (importOriginal) => ({
	...(await importOriginal<object>()),
	probeCredential: vi.fn(),
}));

const httpBasicAuth: ICredentialType = {
	name: 'httpBasicAuth',
	displayName: 'HTTP Basic Auth',
	properties: [
		{ displayName: 'User', name: 'user', type: 'string', default: '' },
		{ displayName: 'Password', name: 'password', type: 'string', default: '' },
	],
};

// A type whose managed clientId/secret are provided by the instance (Cloud).
const managedOAuth: ICredentialType = {
	name: 'acmeOAuth2Api',
	displayName: 'Acme OAuth2 API',
	__overwrittenProperties: ['clientId', 'clientSecret'],
	properties: [
		{ displayName: 'Client ID', name: 'clientId', type: 'string', default: '' },
		{ displayName: 'Client Secret', name: 'clientSecret', type: 'string', default: '' },
	],
};

// A private-credential type with both shared (static) and per-user (resolvable) fields.
const privateOAuth: ICredentialType = {
	name: 'privateOAuth2Api',
	displayName: 'Private OAuth2 API',
	properties: [
		{ displayName: 'Client ID', name: 'clientId', type: 'string', default: '' },
		{ displayName: 'Client Secret', name: 'clientSecret', type: 'string', default: '' },
		{
			displayName: 'Access Token',
			name: 'accessToken',
			type: 'string',
			default: '',
			resolvableField: true,
		},
	],
};

// A managed OAuth type opted out of managed creation (skip-list) — the overwrite
// exists but the managed option must not be offered.
const skipManagedOAuth: ICredentialType = {
	name: 'skipOAuth2Api',
	displayName: 'Skip OAuth2 API',
	__overwrittenProperties: ['clientId', 'clientSecret'],
	__skipManagedCreation: true,
	properties: [
		{ displayName: 'Client ID', name: 'clientId', type: 'string', default: '' },
		{ displayName: 'Client Secret', name: 'clientSecret', type: 'string', default: '' },
	],
};

// The templated generic type: the modal seeds its template fields from an
// agent-supplied setup hint; no static test definition — a persisted test
// URL routes the modal's connection test through the auth probe instead.
const templatedCustomAuth: ICredentialType = {
	name: 'httpTemplatedCustomAuth',
	displayName: 'Simplified Custom Auth',
	properties: [
		{ displayName: 'Template', name: 'template', type: 'json', required: true, default: '' },
		{ displayName: 'Placeholders', name: 'placeholderDefs', type: 'json', default: '' },
		{ displayName: 'Placeholder Values', name: 'placeholderValues', type: 'json', default: '' },
		{ displayName: 'Test URL', name: 'testUrl', type: 'string', default: '' },
		{ displayName: 'Documentation URL', name: 'docsUrl', type: 'string', default: '' },
	],
};

// A type with a plain required string field.
const requiredStringAuth: ICredentialType = {
	name: 'requiredStringApi',
	displayName: 'Required String API',
	properties: [{ displayName: 'Host', name: 'host', type: 'string', required: true, default: '' }],
};

// Plain per-auth-option types for a node with an auth selector.
const alphaApi: ICredentialType = {
	name: 'alphaApi',
	displayName: 'Alpha API',
	properties: [],
};

const betaApi: ICredentialType = {
	name: 'betaApi',
	displayName: 'Beta API',
	properties: [],
};

const typesByName: Record<string, ICredentialType> = {
	jsonAuth: {
		name: 'jsonAuth',
		displayName: 'JSON Auth',
		properties: [{ displayName: 'JSON', name: 'json', type: 'json', required: true, default: '' }],
	},
	httpBasicAuth,
	acmeOAuth2Api: managedOAuth,
	privateOAuth2Api: privateOAuth,
	skipOAuth2Api: skipManagedOAuth,
	httpTemplatedCustomAuth: templatedCustomAuth,
	requiredStringApi: requiredStringAuth,
	alphaApi,
	betaApi,
};

const falSetupHint = {
	template: { headers: { Authorization: 'Key {{api_key}}' } },
	placeholders: [{ name: 'api_key', title: 'fal.ai API key' }],
	suggestedName: 'fal.ai API Key',
	testUrl: 'https://fal.run/v1/models',
	docsUrl: 'https://fal.ai/dashboard/keys',
	serviceHost: 'fal.run',
	serviceOrigin: 'https://fal.run',
};

describe('useCredentialForm', () => {
	let credentialsStore: ReturnType<typeof mockedStore<typeof useCredentialsStore>>;
	let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;

	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		credentialsStore = mockedStore(useCredentialsStore);
		settingsStore = mockedStore(useSettingsStore);
		// getCredentialTypeByName is a getter returning a function — override the
		// getter directly (vi.spyOn can't type a getter whose value is a function).
		Object.defineProperty(credentialsStore, 'getCredentialTypeByName', {
			configurable: true,
			get: () => (name: string) => typesByName[name],
		});
		credentialsStore.getNewCredentialName.mockResolvedValue('HTTP Basic Auth account');
		credentialsStore.getDedupedCredentialName.mockImplementation(async (name: string) => name);
	});

	describe('displayCredentialParameter', () => {
		const cloudParameter = {
			displayName: 'Cloud setting',
			name: 'cloudSetting',
			type: 'string' as const,
			default: '',
			displayOptions: { showOnDeployment: 'cloud' as const },
		};

		it('hides Cloud-only parameters on hosted deployments', () => {
			settingsStore.isCloudDeployment = false;
			const form = useCredentialForm({ mode: 'new', activeId: 'httpBasicAuth' });

			expect(form.displayCredentialParameter(cloudParameter)).toBe(false);
		});

		it('shows Cloud-only parameters on Cloud deployments', () => {
			settingsStore.isCloudDeployment = true;
			const form = useCredentialForm({ mode: 'new', activeId: 'httpBasicAuth' });

			expect(form.displayCredentialParameter(cloudParameter)).toBe(true);
		});
	});

	describe('initialize', () => {
		it('accepts a JSON prefill with nested expressions', async () => {
			const json = { headers: { Authorization: '={{ $vars.API_KEY }}' } };
			const form = useCredentialForm({
				mode: 'new',
				activeId: 'jsonAuth',
				initialData: { json },
			});

			await form.initialize();

			expect(form.requiredPropertiesFilled.value).toBe(true);
			expect(form.credentialData.value.json).toBe(JSON.stringify(json));
		});

		it('copies initial expressions and keeps the exact name', async () => {
			const initialData = { user: '={{ $vars.USER }}', nested: { values: ['={{ $vars.KEY }}'] } };
			const form = useCredentialForm({
				mode: 'new',
				activeId: 'httpBasicAuth',
				initialName: 'Source name',
				initialData,
			});
			await form.initialize();
			expect(form.credentialName.value).toBe('Source name');
			expect(form.credentialData.value).toMatchObject({ ...initialData, password: '' });
			expect(form.credentialData.value.nested).not.toBe(initialData.nested);
			form.onDataChange({ name: 'nested.values[0]', value: 'edited' });
			expect(initialData.nested.values[0]).toBe('={{ $vars.KEY }}');
			form.setCredentialPropertyDefaults();
			expect(form.credentialData.value.nested).toEqual({ values: ['edited'] });
			expect(credentialsStore.getNewCredentialName).not.toHaveBeenCalled();
			expect(credentialsStore.getDedupedCredentialName).not.toHaveBeenCalled();
		});

		it('uses pending create permission until the real project loads', () => {
			const projects = mockedStore(useProjectsStore);
			projects.currentProject = mock<Project>({
				id: 'active-project',
				scopes: ['credential:create'],
			});
			const form = useCredentialForm({
				mode: 'new',
				activeId: 'httpBasicAuth',
				destination: {
					kind: 'pending',
					id: 'source-project',
					name: 'Source project',
					permissions: { create: true },
				},
			});
			expect(form.homeProject.value).toBeUndefined();
			expect(form.credentialPermissions.value.create).toBe(true);
			expect(form.credentialPermissions.value.update).toBeFalsy();
			expect(form.credentialPermissions.value.share).toBeFalsy();
			projects.myProjects = [mock<ProjectListItem>({ id: 'source-project', scopes: [] })];
			expect(form.homeProject.value?.id).toBe('source-project');
			expect(form.credentialPermissions.value.create).toBeFalsy();
			projects.myProjects = [];
			form.credentialId.value = 'saved-id';
			expect(form.credentialPermissions.value.create).toBeFalsy();
		});

		it('uses a resolved project even when the project list omits it', () => {
			const project = mock<Project>({ id: 'destination', scopes: ['credential:create'] });
			const form = useCredentialForm({
				mode: 'new',
				activeId: 'httpBasicAuth',
				destination: { kind: 'resolved', project },
			});
			expect(form.homeProject.value).toEqual(project);
			expect(form.credentialPermissions.value.create).toBe(true);
		});

		it('seeds a generated name and property defaults for a new credential', async () => {
			const form = useCredentialForm({ mode: 'new', activeId: 'httpBasicAuth' });

			await form.initialize();

			expect(form.credentialName.value).toBe('HTTP Basic Auth account');
			expect(form.credentialData.value).toMatchObject({ user: '', password: '' });
		});

		it('prefers the suggested name over a generated one, deduped against clashes', async () => {
			credentialsStore.getDedupedCredentialName.mockResolvedValue('My login 2');
			const form = useCredentialForm({
				mode: 'new',
				activeId: 'httpBasicAuth',
				suggestedName: 'My login',
			});

			await form.initialize();

			expect(credentialsStore.getDedupedCredentialName).toHaveBeenCalledWith('My login');
			expect(form.credentialName.value).toBe('My login 2');
			expect(credentialsStore.getNewCredentialName).not.toHaveBeenCalled();
		});

		it('loads the existing credential in edit mode', async () => {
			credentialsStore.getCredentialData.mockResolvedValue({
				id: 'cred-1',
				name: 'Loaded Cred',
				type: 'httpBasicAuth',
				data: { user: 'alice' },
			} as unknown as ICredentialsDecryptedResponse);
			const form = useCredentialForm({ mode: 'edit', activeId: 'cred-1' });

			await form.initialize();

			expect(form.credentialId.value).toBe('cred-1');
			expect(form.credentialName.value).toBe('Loaded Cred');
			expect(form.credentialData.value.user).toBe('alice');
		});

		it('seeds template fields and a creator-suffixed name from a setup hint', async () => {
			const usersStore = mockedStore(useUsersStore);
			usersStore.currentUser = { firstName: 'Jan', lastName: 'Doe' } as IUser;
			const form = useCredentialForm({
				mode: 'new',
				activeId: 'httpTemplatedCustomAuth',
				setupHint: falSetupHint,
			});

			await form.initialize();

			expect(form.credentialName.value).toBe('fal.ai API Key (Jan D)');
			expect(form.credentialData.value).toMatchObject({
				template: JSON.stringify(falSetupHint.template, null, 2),
				placeholderDefs: JSON.stringify(falSetupHint.placeholders, null, 2),
				testUrl: falSetupHint.testUrl,
				docsUrl: falSetupHint.docsUrl,
				serviceHost: falSetupHint.serviceHost,
				serviceOrigin: falSetupHint.serviceOrigin,
			});
			// Freshly seeded = the required placeholder has no value yet, so the
			// save/test gate holds until the user pastes it.
			expect(form.isCredentialTestable.value).toBe(false);
			form.credentialData.value = {
				...form.credentialData.value,
				placeholderValues: JSON.stringify({ api_key: 'pasted-secret' }),
			};
			expect(form.isCredentialTestable.value).toBe(true);
		});

		it('flags custom OAuth when editing a credential with overridden client fields', async () => {
			credentialsStore.getCredentialData.mockResolvedValue({
				id: 'cred-2',
				name: 'Custom OAuth',
				type: 'acmeOAuth2Api',
				data: { clientId: 'my-id', clientSecret: 'my-secret' },
			} as unknown as ICredentialsDecryptedResponse);
			const form = useCredentialForm({ mode: 'edit', activeId: 'cred-2' });

			await form.initialize();

			expect(form.useCustomOAuth.value).toBe(true);
		});
	});

	describe('testCredential', () => {
		it('routes a saved Templated Custom Auth credential through the auth probe', async () => {
			vi.mocked(probeCredential).mockResolvedValue({ status: 'Error', message: 'Received 401' });
			const form = useCredentialForm({ mode: 'new', activeId: 'httpTemplatedCustomAuth' });
			await form.initialize();
			form.credentialData.value = {
				...form.credentialData.value,
				template: JSON.stringify({ headers: { Authorization: 'Key {{api_key}}' } }),
				placeholderValues: JSON.stringify({ api_key: 'abc' }),
				testUrl: 'https://fal.run/v1/models',
			};

			// A filled template + persisted http(s) test URL makes the credential probeable.
			expect(form.isCredentialTestable.value).toBe(true);

			await form.testCredential({
				id: 'cred-9',
				name: 'fal.ai API Key',
				type: 'httpTemplatedCustomAuth',
				data: form.credentialData.value as never,
			});

			expect(probeCredential).toHaveBeenCalledWith(expect.anything(), 'cred-9');
			expect(credentialsStore.testCredential).not.toHaveBeenCalled();
			expect(form.authError.value).toBe('Received 401');
		});

		it('surfaces a thrown probe as a test failure instead of wedging the flags', async () => {
			vi.mocked(probeCredential).mockRejectedValue(
				new Error('Request failed with status code 400'),
			);
			const form = useCredentialForm({ mode: 'new', activeId: 'httpTemplatedCustomAuth' });
			await form.initialize();
			form.credentialData.value = {
				...form.credentialData.value,
				template: JSON.stringify({ headers: { Authorization: 'Key {{api_key}}' } }),
				placeholderValues: JSON.stringify({ api_key: 'abc' }),
				testUrl: 'https://fal.run/v1/models',
			};

			await form.testCredential({
				id: 'cred-9',
				name: 'fal.ai API Key',
				type: 'httpTemplatedCustomAuth',
				data: form.credentialData.value as never,
			});

			expect(form.authError.value).toBe('Request failed with status code 400');
			expect(form.testedSuccessfully.value).toBe(false);
		});
	});

	describe('isCredentialTestable', () => {
		// The store getter checks every registered node version; the composable must defer to
		// it rather than deciding for itself, or a test declared on an older version stays
		// hidden and the credential silently saves without being tested.
		const stubStoreTestable = (testable: boolean) => {
			Object.defineProperty(credentialsStore, 'isCredentialTypeTestable', {
				configurable: true,
				get: () => () => testable,
			});
		};

		it('is testable when the store finds a test for the type', async () => {
			stubStoreTestable(true);
			const form = useCredentialForm({ mode: 'new', activeId: 'httpBasicAuth' });
			await form.initialize();

			expect(form.isCredentialTestable.value).toBe(true);
			expect(form.isTestBlockedByPolicy.value).toBe(false);
		});

		describe('with a policy', () => {
			beforeEach(() => {
				stubStoreTestable(true);
				mockRestrictedCredentialTypes({ httpBasicAuth: 'instance' });
			});

			it('is not testable when a policy restricts the credential type', async () => {
				useTypeAvailabilityPoliciesStore().loadedProjectId = 'project-1';
				const form = useCredentialForm({
					mode: 'new',
					activeId: 'httpBasicAuth',
					policyProjectId: 'project-1',
				});
				await form.initialize();

				expect(form.isCredentialTestable.value).toBe(false);
				expect(form.isTestBlockedByPolicy.value).toBe(true);
			});

			it('is testable when the policy store holds another project', async () => {
				useTypeAvailabilityPoliciesStore().loadedProjectId = 'project-2';
				const form = useCredentialForm({
					mode: 'new',
					activeId: 'httpBasicAuth',
					policyProjectId: 'project-1',
				});
				await form.initialize();

				expect(form.isCredentialTestable.value).toBe(true);
				expect(form.isTestBlockedByPolicy.value).toBe(false);
			});

			it('is testable when the form names no policy project', async () => {
				useTypeAvailabilityPoliciesStore().loadedProjectId = 'project-1';
				const form = useCredentialForm({ mode: 'new', activeId: 'httpBasicAuth' });
				await form.initialize();

				expect(form.isCredentialTestable.value).toBe(true);
			});

			it('reports no policy block for a type that has no test', async () => {
				stubStoreTestable(false);
				useTypeAvailabilityPoliciesStore().loadedProjectId = 'project-1';
				const form = useCredentialForm({
					mode: 'new',
					activeId: 'httpBasicAuth',
					policyProjectId: 'project-1',
				});
				await form.initialize();

				expect(form.isTestBlockedByPolicy.value).toBe(false);
			});
		});

		it('is not testable when the store finds no test on any version', async () => {
			stubStoreTestable(false);
			const form = useCredentialForm({ mode: 'new', activeId: 'httpBasicAuth' });
			await form.initialize();

			expect(form.isCredentialTestable.value).toBe(false);
		});
	});

	describe('requiredPropertiesFilled', () => {
		it('is false while a required string field is empty and true once it is set', async () => {
			const form = useCredentialForm({ mode: 'new', activeId: 'requiredStringApi' });
			await form.initialize();

			expect(form.requiredPropertiesFilled.value).toBe(false);

			form.credentialData.value = { ...form.credentialData.value, host: 'example.com' };
			expect(form.requiredPropertiesFilled.value).toBe(true);
		});

		it('blocks save and test while a required placeholder has no value', async () => {
			const form = useCredentialForm({ mode: 'new', activeId: 'httpTemplatedCustomAuth' });
			await form.initialize();
			form.credentialData.value = {
				...form.credentialData.value,
				template: JSON.stringify({ headers: { Authorization: 'Key {{api_key}}' } }),
				placeholderValues: JSON.stringify({}),
				testUrl: 'https://fal.run/v1/models',
			};

			expect(form.requiredPropertiesFilled.value).toBe(false);
			expect(form.isCredentialTestable.value).toBe(false);

			// an optional marker without a value doesn't block
			form.credentialData.value = {
				...form.credentialData.value,
				placeholderDefs: JSON.stringify([{ name: 'api_key', title: 'Key', optional: true }]),
			};
			expect(form.requiredPropertiesFilled.value).toBe(true);

			// the untouched redacted sentinel counts as filled
			form.credentialData.value = {
				...form.credentialData.value,
				placeholderDefs: '',
				placeholderValues: JSON.stringify({ api_key: '***' }),
			};
			expect(form.requiredPropertiesFilled.value).toBe(true);
		});

		it('blocks save while the template parses but has the wrong shape', async () => {
			// the server resolver only accepts an object with object-valued
			// headers/body/qs parts; anything else saves fine syntactically but
			// can never resolve
			const form = useCredentialForm({ mode: 'new', activeId: 'httpTemplatedCustomAuth' });
			await form.initialize();

			form.credentialData.value = {
				...form.credentialData.value,
				template: JSON.stringify([1, 2, 3]),
			};
			expect(form.requiredPropertiesFilled.value).toBe(false);

			form.credentialData.value = {
				...form.credentialData.value,
				template: JSON.stringify({ headers: 'Bearer x' }),
			};
			expect(form.requiredPropertiesFilled.value).toBe(false);

			form.credentialData.value = {
				...form.credentialData.value,
				template: JSON.stringify({ headers: { Authorization: 'Key {{api_key}}' } }),
				placeholderValues: JSON.stringify({ api_key: 'abc' }),
			};
			expect(form.requiredPropertiesFilled.value).toBe(true);
		});
	});

	describe('getChangedSharedFields', () => {
		async function loadPrivateCred() {
			credentialsStore.getCredentialData.mockResolvedValue({
				id: 'cred-3',
				name: 'Private Cred',
				type: 'privateOAuth2Api',
				data: { clientId: 'id', clientSecret: 'secret', accessToken: 'token' },
			} as unknown as ICredentialsDecryptedResponse);
			const form = useCredentialForm({ mode: 'edit', activeId: 'cred-3' });
			await form.initialize();
			return form;
		}

		it('detects a changed shared (static) field', async () => {
			const form = await loadPrivateCred();

			expect(form.getChangedSharedFields({ clientId: 'new-id', clientSecret: 'secret' })).toEqual([
				'clientId',
			]);
		});

		it('ignores changes to resolvable (per-user) fields', async () => {
			const form = await loadPrivateCred();

			expect(form.getChangedSharedFields({ clientId: 'id', accessToken: 'new-token' })).toEqual([]);
		});

		it('returns empty when shared fields are unchanged', async () => {
			const form = await loadPrivateCred();

			expect(form.getChangedSharedFields({ clientId: 'id', clientSecret: 'secret' })).toEqual([]);
		});
	});

	describe('selectedCredentialType (auth selector)', () => {
		const twoAuthNodeType = {
			displayName: 'Two Auth Service',
			name: 'n8n-nodes-base.twoAuth',
			group: ['input'],
			version: 1,
			description: 'Service with two auth options',
			defaults: { name: 'Two Auth Service' },
			inputs: ['main'],
			outputs: ['main'],
			credentials: [
				{
					name: 'alphaApi',
					required: true,
					displayOptions: { show: { authentication: ['alpha'] } },
				},
				{
					name: 'betaApi',
					required: true,
					displayOptions: { show: { authentication: ['beta'] } },
				},
			],
			properties: [
				{
					displayName: 'Authentication',
					name: 'authentication',
					type: 'options',
					options: [
						{ name: 'Alpha', value: 'alpha' },
						{ name: 'Beta', value: 'beta' },
					],
					default: 'alpha',
				},
			],
		} as unknown as INodeTypeDescription;

		const contextNode = {
			id: 'node-1',
			name: 'Two Auth Node',
			type: 'n8n-nodes-base.twoAuth',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		} as INode;

		beforeEach(() => {
			mockedStore(useNodeTypesStore).getNodeType = () => twoAuthNodeType;
		});

		it('defaults to the activeId credential type when the node has multiple auth options', () => {
			const form = useCredentialForm({
				mode: 'new',
				activeId: 'betaApi',
				contextNode,
				showAuthSelector: true,
			});

			expect(form.credentialTypeName.value).toBe('betaApi');
		});

		it('falls back to the first auth option when activeId is not among the node credentials', () => {
			const form = useCredentialForm({
				mode: 'new',
				activeId: 'gammaApi',
				contextNode,
				showAuthSelector: true,
			});

			expect(form.credentialTypeName.value).toBe('alphaApi');
		});

		it('falls back to the first auth option when no activeId is given', () => {
			const form = useCredentialForm({
				mode: 'new',
				contextNode,
				showAuthSelector: true,
			});

			expect(form.credentialTypeName.value).toBe('alphaApi');
		});
	});

	describe('managedOAuthAvailable', () => {
		// Regression (IAM-853): opening a new credential from the Credentials tab has
		// no node context, so managed availability must derive from the selected type
		// directly (via its overwritten client fields), not only from the active node.
		it('is true for an overwritten OAuth type with no node context', () => {
			const form = useCredentialForm({ mode: 'new', activeId: 'acmeOAuth2Api' });

			expect(form.managedOAuthAvailable.value).toBe(true);
		});

		it('is false for a type without overwritten client fields', () => {
			const form = useCredentialForm({ mode: 'new', activeId: 'httpBasicAuth' });

			expect(form.managedOAuthAvailable.value).toBe(false);
		});

		it('is false for a skip-list type even though it is overwritten', () => {
			const form = useCredentialForm({ mode: 'new', activeId: 'skipOAuth2Api' });

			expect(form.managedOAuthAvailable.value).toBe(false);
		});
	});
});

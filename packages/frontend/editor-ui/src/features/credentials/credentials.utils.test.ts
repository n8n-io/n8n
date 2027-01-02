import { describe, it, expect, beforeEach } from 'vitest';
import { setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import type { ICredentialType, INodeTypeDescription } from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { mockRestrictedCredentialTypes } from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';

import type { INodeUi } from '@/Interface';
import { mockedStore } from '@/__tests__/utils';
import { useCredentialsStore } from './credentials.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import {
	getAutoSelectedCredential,
	hasAutomaticOAuthApp,
	hasManagedOAuthApp,
} from './credentials.utils';

const openAiApiCredentialType = {
	name: 'openAiApi',
	displayName: 'OpenAi',
	documentationUrl: 'openAi',
	properties: [],
} satisfies Partial<ICredentialType> as ICredentialType;

const openAiNodeType = {
	displayName: 'OpenAI',
	name: '@n8n/n8n-nodes-langchain.openAi',
	group: ['transform'],
	version: 1,
	description: '',
	defaults: { name: 'OpenAI' },
	inputs: [NodeConnectionTypes.Main],
	outputs: [NodeConnectionTypes.Main],
	credentials: [{ name: 'openAiApi', required: true }],
	properties: [],
} as unknown as INodeTypeDescription;

function createCredential(
	overrides: Partial<{ id: string; name: string; type: string; updatedAt: string }> = {},
) {
	return {
		id: 'cred-1',
		name: 'OpenAi account',
		type: 'openAiApi',
		isManaged: false,
		createdAt: '2024-01-01T00:00:00.000Z',
		updatedAt: '2024-01-01T00:00:00.000Z',
		...overrides,
	};
}

function createNode(overrides: Partial<INodeUi> = {}): INodeUi {
	return {
		id: 'node-1',
		name: 'OpenAI',
		type: '@n8n/n8n-nodes-langchain.openAi',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		credentials: {},
		...overrides,
	};
}

describe('getAutoSelectedCredential', () => {
	let credentialsStore: ReturnType<typeof mockedStore<typeof useCredentialsStore>>;
	let nodeTypesStore: ReturnType<typeof mockedStore<typeof useNodeTypesStore>>;

	beforeEach(() => {
		const pinia = createTestingPinia({ stubActions: false });
		setActivePinia(pinia);

		credentialsStore = mockedStore(useCredentialsStore);
		nodeTypesStore = mockedStore(useNodeTypesStore);

		credentialsStore.state.credentialTypes = { openAiApi: openAiApiCredentialType };
		nodeTypesStore.setNodeTypes([openAiNodeType]);
	});

	it('picks the most recently updated usable credential of the node type', () => {
		credentialsStore.usableCredentials = {
			older: createCredential({
				id: 'older',
				name: 'Older',
				updatedAt: '2024-01-01T00:00:00.000Z',
			}),
			newer: createCredential({
				id: 'newer',
				name: 'Newer',
				updatedAt: '2024-06-01T00:00:00.000Z',
			}),
		};

		expect(getAutoSelectedCredential(createNode())).toEqual({
			credentialType: 'openAiApi',
			credential: { id: 'newer', name: 'Newer' },
		});
	});

	it('returns undefined when the node already has a credential set', () => {
		credentialsStore.usableCredentials = { older: createCredential({ id: 'older' }) };

		const node = createNode({
			credentials: { openAiApi: { id: 'older', name: 'Older' } },
		});

		expect(getAutoSelectedCredential(node)).toBeUndefined();
	});

	it('returns undefined when no usable credentials of the required type exist', () => {
		credentialsStore.usableCredentials = {};

		expect(getAutoSelectedCredential(createNode())).toBeUndefined();
	});

	it('ignores credentials the scoped fetch left out of the usable slice', () => {
		// Paste/duplicate into a project must not auto-assign a credential that
		// project cannot use, which the backend would then reject on save.
		credentialsStore.state.credentials = { personal: createCredential({ id: 'personal' }) };
		credentialsStore.usableCredentials = {};

		expect(getAutoSelectedCredential(createNode())).toBeUndefined();
	});

	it('picks from the host-supplied list when one is given, even with an empty slice', () => {
		// Must agree with the dropdown, which renders the same list — otherwise
		// "nothing to auto-select" would fire while rows are visibly listed.
		credentialsStore.usableCredentials = {};

		expect(
			getAutoSelectedCredential(createNode(), 'openAiApi', [
				createCredential({ id: 'older', name: 'Older', updatedAt: '2024-01-01T00:00:00.000Z' }),
				createCredential({ id: 'newer', name: 'Newer', updatedAt: '2024-06-01T00:00:00.000Z' }),
			]),
		).toEqual({
			credentialType: 'openAiApi',
			credential: { id: 'newer', name: 'Newer' },
		});
	});

	it('returns undefined for a node type without credentials', () => {
		nodeTypesStore.setNodeTypes([
			{ ...openAiNodeType, name: 'n8n-nodes-base.noOp', credentials: undefined },
		]);
		credentialsStore.usableCredentials = { older: createCredential() };

		const node = createNode({ type: 'n8n-nodes-base.noOp' });

		expect(getAutoSelectedCredential(node)).toBeUndefined();
	});

	it('skips a credential whose type a policy blocks', () => {
		nodeTypesStore.setNodeTypes([
			{
				...openAiNodeType,
				credentials: [
					{ name: 'openAiApi', required: true },
					{ name: 'slackApi', required: true },
				],
			},
		]);
		credentialsStore.state.credentialTypes = {
			openAiApi: openAiApiCredentialType,
			slackApi: { ...openAiApiCredentialType, name: 'slackApi', displayName: 'Slack' },
		};
		credentialsStore.usableCredentials = {
			openai: createCredential({ id: 'openai', name: 'OpenAI' }),
			slack: createCredential({
				id: 'slack',
				name: 'Slack',
				type: 'slackApi',
				updatedAt: '2024-06-01T00:00:00.000Z',
			}),
		};
		mockRestrictedCredentialTypes({ slackApi: 'instance' });

		expect(getAutoSelectedCredential(createNode())).toEqual({
			credentialType: 'openAiApi',
			credential: { id: 'openai', name: 'OpenAI' },
		});
	});

	it('only considers the override credential type when one is given', () => {
		credentialsStore.state.credentialTypes = {
			openAiApi: openAiApiCredentialType,
			slackApi: { ...openAiApiCredentialType, name: 'slackApi', displayName: 'Slack' },
		};
		credentialsStore.usableCredentials = {
			openai: createCredential({
				id: 'openai',
				name: 'OpenAI',
				updatedAt: '2024-06-01T00:00:00.000Z',
			}),
			slack: createCredential({
				id: 'slack',
				name: 'Slack',
				type: 'slackApi',
				updatedAt: '2024-01-01T00:00:00.000Z',
			}),
		};

		// The OpenAI credential is more recent, but the override narrows the pick
		expect(getAutoSelectedCredential(createNode(), 'slackApi')).toEqual({
			credentialType: 'slackApi',
			credential: { id: 'slack', name: 'Slack' },
		});
	});

	describe('with a main authentication field', () => {
		const slackNodeType = {
			...openAiNodeType,
			displayName: 'Slack',
			name: 'n8n-nodes-base.slack',
			defaults: { name: 'Slack' },
			credentials: [
				{
					name: 'slackApi',
					required: true,
					displayOptions: { show: { authentication: ['accessToken'] } },
				},
				{
					name: 'slackOAuth2Api',
					required: true,
					displayOptions: { show: { authentication: ['oAuth2'] } },
				},
			],
			properties: [
				{
					displayName: 'Authentication',
					name: 'authentication',
					type: 'options',
					options: [
						{ name: 'Access Token', value: 'accessToken' },
						{ name: 'OAuth2', value: 'oAuth2' },
					],
					default: 'accessToken',
				},
			],
		} as unknown as INodeTypeDescription;

		const slackApiCredential = createCredential({
			id: 'slack-token',
			name: 'Slack token',
			type: 'slackApi',
			updatedAt: '2024-06-01T00:00:00.000Z',
		});
		const slackOAuth2Credential = createCredential({
			id: 'slack-oauth',
			name: 'Slack OAuth2',
			type: 'slackOAuth2Api',
			updatedAt: '2024-01-01T00:00:00.000Z',
		});

		const slackNode = createNode({
			name: 'Slack',
			type: 'n8n-nodes-base.slack',
			parameters: { authentication: 'oAuth2' },
		});

		beforeEach(() => {
			credentialsStore.state.credentialTypes = {
				slackApi: { ...openAiApiCredentialType, name: 'slackApi', displayName: 'Slack API' },
				slackOAuth2Api: {
					...openAiApiCredentialType,
					name: 'slackOAuth2Api',
					displayName: 'Slack OAuth2 API',
				},
			};
			nodeTypesStore.setNodeTypes([slackNodeType]);
		});

		it('with keepAuthentication, never picks a credential of another auth type', () => {
			credentialsStore.usableCredentials = { token: slackApiCredential };

			expect(
				getAutoSelectedCredential(slackNode, '', undefined, { keepAuthentication: true }),
			).toBeUndefined();
		});

		it('with keepAuthentication, picks the current auth type over a newer credential of another type', () => {
			credentialsStore.usableCredentials = {
				token: slackApiCredential,
				oauth: slackOAuth2Credential,
			};

			expect(
				getAutoSelectedCredential(slackNode, '', undefined, { keepAuthentication: true }),
			).toEqual({
				credentialType: 'slackOAuth2Api',
				credential: { id: 'slack-oauth', name: 'Slack OAuth2' },
			});
		});

		it('without keepAuthentication, picks from every auth type as the NDV dropdown does', () => {
			credentialsStore.usableCredentials = { token: slackApiCredential };

			expect(getAutoSelectedCredential(slackNode)).toEqual({
				credentialType: 'slackApi',
				credential: { id: 'slack-token', name: 'Slack token' },
			});
		});
	});

	it('with keepAuthentication, still picks the most recent credential for a node without an auth field', () => {
		credentialsStore.usableCredentials = {
			older: createCredential({
				id: 'older',
				name: 'Older',
				updatedAt: '2024-01-01T00:00:00.000Z',
			}),
			newer: createCredential({
				id: 'newer',
				name: 'Newer',
				updatedAt: '2024-06-01T00:00:00.000Z',
			}),
		};

		expect(
			getAutoSelectedCredential(createNode(), '', undefined, { keepAuthentication: true }),
		).toEqual({
			credentialType: 'openAiApi',
			credential: { id: 'newer', name: 'Newer' },
		});
	});
});

describe('hasManagedOAuthApp', () => {
	const slackOAuth2Api: ICredentialType = {
		name: 'slackOAuth2Api',
		extends: ['oAuth2Api'],
		displayName: 'Slack OAuth2 API',
		properties: [],
	};

	it.each<[boolean, string, string[] | undefined, boolean | undefined]>([
		[false, 'no property is overwritten', undefined, undefined],
		[false, 'only the client ID is overwritten', ['clientId'], undefined],
		[false, 'only the client secret is overwritten', ['clientSecret'], undefined],
		[true, 'both client fields are overwritten', ['clientId', 'clientSecret'], undefined],
		[false, 'managed creation is skipped', ['clientId', 'clientSecret'], true],
	])('is %s when %s', (expected, _case, overwrittenProperties, skipManagedCreation) => {
		expect(
			hasManagedOAuthApp({
				...slackOAuth2Api,
				__overwrittenProperties: overwrittenProperties,
				__skipManagedCreation: skipManagedCreation,
			}),
		).toBe(expected);
	});

	it('returns false for a credential type the store does not know', () => {
		expect(hasManagedOAuthApp(undefined)).toBe(false);
	});
});

describe('hasAutomaticOAuthApp', () => {
	const todoistOAuth2Api: ICredentialType = {
		name: 'todoistOAuth2Api',
		extends: ['oAuth2Api'],
		displayName: 'Todoist OAuth2 API',
		properties: [],
	};

	it.each<[boolean, string, Partial<ICredentialType>]>([
		[false, 'the type does not support registration', {}],
		[true, 'the type supports registration', { dynamicClientRegistration: true }],
		[
			false,
			'the instance also has a managed app',
			{ dynamicClientRegistration: true, __overwrittenProperties: ['clientId', 'clientSecret'] },
		],
	])('is %s when %s', (expected, _case, overrides) => {
		expect(hasAutomaticOAuthApp({ ...todoistOAuth2Api, ...overrides })).toBe(expected);
	});
});

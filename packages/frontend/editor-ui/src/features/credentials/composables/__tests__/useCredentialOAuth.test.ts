import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { useCredentialOAuth } from '../useCredentialOAuth';
import { OAUTH_FLOW_TIMEOUT } from '../oauthCallback';
import { useCredentialsStore } from '../../credentials.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { mockedStore } from '@/__tests__/utils';
import type { ICredentialType } from 'n8n-workflow';
import type { ICredentialsResponse } from '../../credentials.types';

const { mockShowError, mockShowMessage } = vi.hoisted(() => ({
	mockShowError: vi.fn(),
	mockShowMessage: vi.fn(),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showError: mockShowError,
		showMessage: mockShowMessage,
	}),
}));

const mockTrack = vi.fn();
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mockTrack }),
}));

const oAuth2Api: ICredentialType = {
	name: 'oAuth2Api',
	displayName: 'OAuth2 API',
	properties: [
		{
			displayName: 'Use Dynamic Client Registration',
			name: 'useDynamicClientRegistration',
			type: 'hidden',
			default: false,
		},
		{
			displayName: 'Client ID',
			name: 'clientId',
			type: 'string',
			displayOptions: { show: { useDynamicClientRegistration: [false] } },
			default: '',
			required: true,
		},
		{
			displayName: 'Client Secret',
			name: 'clientSecret',
			type: 'string',
			displayOptions: { show: { useDynamicClientRegistration: [false] } },
			default: '',
			required: true,
		},
	],
};

const oAuth1Api: ICredentialType = {
	name: 'oAuth1Api',
	displayName: 'OAuth1 API',
	properties: [],
};

const googleOAuth2Api: ICredentialType = {
	name: 'googleOAuth2Api',
	extends: ['oAuth2Api'],
	displayName: 'Google OAuth2 API',
	properties: [
		{ displayName: 'Client ID', name: 'clientId', type: 'string', default: '', required: true },
		{
			displayName: 'Client Secret',
			name: 'clientSecret',
			type: 'string',
			default: '',
			required: true,
		},
	],
};

const googleSheetsOAuth2Api: ICredentialType = {
	name: 'googleSheetsOAuth2Api',
	extends: ['googleOAuth2Api'],
	displayName: 'Google Sheets OAuth2 API',
	properties: [
		{ displayName: 'Scope', name: 'scope', type: 'string', default: '', required: true },
	],
};

const slackOAuth2Api: ICredentialType = {
	name: 'slackOAuth2Api',
	extends: ['oAuth2Api'],
	displayName: 'Slack OAuth2 API',
	properties: [
		{ displayName: 'Client ID', name: 'clientId', type: 'string', default: '', required: true },
	],
};

const mcpOAuth2ApiWithNoVisibleProps: ICredentialType = {
	name: 'mcpOAuth2Api',
	extends: ['oAuth2Api'],
	displayName: 'MCP OAuth2 API',
	properties: [
		{
			displayName: 'Use Dynamic Client Registration',
			name: 'useDynamicClientRegistration',
			type: 'hidden',
			default: true,
		},
		{
			displayName: 'Server URL',
			name: 'serverUrl',
			type: 'hidden',
			default: 'https://mcp.example.com/mcp',
		},
		{
			displayName: 'Allowed HTTP Request Domains',
			name: 'allowedHttpRequestDomains',
			type: 'hidden',
			default: 'none',
		},
	],
};

const oauth2ApiWithVisibleAllowedHttpRequestDomains: ICredentialType = {
	name: 'customOAuth2Api',
	extends: ['oAuth2Api'],
	displayName: 'Custom OAuth2 API',
	properties: [
		{
			displayName: 'Allowed HTTP Request Domains',
			name: 'allowedHttpRequestDomains',
			type: 'options',
			options: [
				{ name: 'All', value: 'all' },
				{ name: 'Specific Domains', value: 'domains' },
				{ name: 'None', value: 'none' },
			],
			default: 'all',
		},
	],
};

const nonOAuthApi: ICredentialType = {
	name: 'openAiApi',
	displayName: 'OpenAI API',
	properties: [
		{ displayName: 'API Key', name: 'apiKey', type: 'string', default: '', required: true },
	],
};

function setupCredentialTypes(types: ICredentialType[]) {
	const credentialsStore = mockedStore(useCredentialsStore);
	const typeMap: Record<string, ICredentialType> = {};
	for (const t of types) {
		typeMap[t.name] = t;
	}
	credentialsStore.state.credentialTypes = typeMap;
}

describe('useCredentialOAuth', () => {
	beforeEach(() => {
		const pinia = createTestingPinia({ stubActions: false });
		setActivePinia(pinia);
		setupCredentialTypes([
			oAuth2Api,
			oAuth1Api,
			googleOAuth2Api,
			googleSheetsOAuth2Api,
			slackOAuth2Api,
			nonOAuthApi,
		]);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('getParentTypes', () => {
		it('should return empty array for types with no extends', () => {
			const { getParentTypes } = useCredentialOAuth();
			expect(getParentTypes('oAuth2Api')).toEqual([]);
			expect(getParentTypes('openAiApi')).toEqual([]);
		});

		it('should return parent types for single-level inheritance', () => {
			const { getParentTypes } = useCredentialOAuth();
			expect(getParentTypes('googleOAuth2Api')).toEqual(['oAuth2Api']);
		});

		it('should return all ancestors for multi-level inheritance', () => {
			const { getParentTypes } = useCredentialOAuth();
			expect(getParentTypes('googleSheetsOAuth2Api')).toEqual(['googleOAuth2Api', 'oAuth2Api']);
		});

		it('should handle unknown credential types gracefully', () => {
			const { getParentTypes } = useCredentialOAuth();
			expect(getParentTypes('unknownType')).toEqual([]);
		});
	});

	describe('isOAuthCredentialType', () => {
		it('should return true for oAuth2Api directly', () => {
			const { isOAuthCredentialType } = useCredentialOAuth();
			expect(isOAuthCredentialType('oAuth2Api')).toBe(true);
		});

		it('should return true for oAuth1Api directly', () => {
			const { isOAuthCredentialType } = useCredentialOAuth();
			expect(isOAuthCredentialType('oAuth1Api')).toBe(true);
		});

		it('should return true for types extending oAuth2Api', () => {
			const { isOAuthCredentialType } = useCredentialOAuth();
			expect(isOAuthCredentialType('googleOAuth2Api')).toBe(true);
			expect(isOAuthCredentialType('slackOAuth2Api')).toBe(true);
		});

		it('should return true for multi-level OAuth descendants', () => {
			const { isOAuthCredentialType } = useCredentialOAuth();
			expect(isOAuthCredentialType('googleSheetsOAuth2Api')).toBe(true);
		});

		it('should return false for non-OAuth types', () => {
			const { isOAuthCredentialType } = useCredentialOAuth();
			expect(isOAuthCredentialType('openAiApi')).toBe(false);
		});

		it('should return false for unknown types', () => {
			const { isOAuthCredentialType } = useCredentialOAuth();
			expect(isOAuthCredentialType('unknownType')).toBe(false);
		});
	});

	describe('isGoogleOAuthType', () => {
		it('should return true for googleOAuth2Api directly', () => {
			const { isGoogleOAuthType } = useCredentialOAuth();
			expect(isGoogleOAuthType('googleOAuth2Api')).toBe(true);
		});

		it('should return true for types extending googleOAuth2Api', () => {
			const { isGoogleOAuthType } = useCredentialOAuth();
			expect(isGoogleOAuthType('googleSheetsOAuth2Api')).toBe(true);
		});

		it('should return false for non-Google OAuth types', () => {
			const { isGoogleOAuthType } = useCredentialOAuth();
			expect(isGoogleOAuthType('slackOAuth2Api')).toBe(false);
			expect(isGoogleOAuthType('oAuth2Api')).toBe(false);
		});

		it('should return false for non-OAuth types', () => {
			const { isGoogleOAuthType } = useCredentialOAuth();
			expect(isGoogleOAuthType('openAiApi')).toBe(false);
		});
	});

	describe('canOAuthCredentialQuickConnect', () => {
		it('should return false for non-OAuth types', () => {
			const { canOAuthCredentialQuickConnect } = useCredentialOAuth();
			expect(canOAuthCredentialQuickConnect('openAiApi')).toBe(false);
		});

		it('should return false when no overwritten properties', () => {
			const { canOAuthCredentialQuickConnect } = useCredentialOAuth();
			expect(canOAuthCredentialQuickConnect('slackOAuth2Api')).toBe(false);
		});

		it('should return false when some required properties not overwritten', () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.state.credentialTypes.slackOAuth2Api = {
				...slackOAuth2Api,
				__overwrittenProperties: ['someOtherProp'],
			};

			const { canOAuthCredentialQuickConnect } = useCredentialOAuth();
			expect(canOAuthCredentialQuickConnect('slackOAuth2Api')).toBe(false);
		});

		// Jira's shape: the instance supplies the OAuth app, but the Site URL stays
		// the user's to fill, so only the one-click path is lost.
		it('should return false when a required property beyond the client pair is not overwritten', () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.state.credentialTypes.slackOAuth2Api = {
				...slackOAuth2Api,
				properties: [
					...slackOAuth2Api.properties,
					{
						displayName: 'Site URL',
						name: 'domain',
						type: 'string',
						default: '',
						required: true,
					},
				],
				__overwrittenProperties: ['clientId', 'clientSecret'],
			};

			const { canOAuthCredentialQuickConnect } = useCredentialOAuth();
			expect(canOAuthCredentialQuickConnect('slackOAuth2Api')).toBe(false);
		});

		it('should return true when all required properties are overwritten', () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.state.credentialTypes.slackOAuth2Api = {
				...slackOAuth2Api,
				__overwrittenProperties: ['clientId', 'clientSecret'],
			};

			const { canOAuthCredentialQuickConnect } = useCredentialOAuth();
			expect(canOAuthCredentialQuickConnect('slackOAuth2Api')).toBe(true);
		});

		it('should ignore notice-type properties', () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.state.credentialTypes.slackOAuth2Api = {
				...slackOAuth2Api,
				properties: [
					...slackOAuth2Api.properties,
					{
						displayName: 'Notice',
						name: 'notice',
						type: 'notice',
						default: '',
						required: true,
					},
				],
				__overwrittenProperties: ['clientId', 'clientSecret'],
			};

			const { canOAuthCredentialQuickConnect } = useCredentialOAuth();
			expect(canOAuthCredentialQuickConnect('slackOAuth2Api')).toBe(true);
		});

		it('should ignore hidden properties even when required', () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.state.credentialTypes.dropboxOAuth2Api = {
				name: 'dropboxOAuth2Api',
				extends: ['oAuth2Api'],
				displayName: 'Dropbox OAuth2 API',
				properties: [
					{
						displayName: 'Authorization URL',
						name: 'authUrl',
						type: 'hidden',
						default: 'https://www.dropbox.com/oauth2/authorize',
						required: true,
					},
					{
						displayName: 'Access Token URL',
						name: 'accessTokenUrl',
						type: 'hidden',
						default: 'https://api.dropboxapi.com/oauth2/token',
						required: true,
					},
				],
				__overwrittenProperties: ['clientId', 'clientSecret'],
			};

			const { canOAuthCredentialQuickConnect } = useCredentialOAuth();
			expect(canOAuthCredentialQuickConnect('dropboxOAuth2Api')).toBe(true);
		});

		it('should return false for unknown credential types', () => {
			const { canOAuthCredentialQuickConnect } = useCredentialOAuth();
			expect(canOAuthCredentialQuickConnect('unknownType')).toBe(false);
		});

		it('should return false when __skipManagedCreation is true', () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.state.credentialTypes.slackOAuth2Api = {
				...slackOAuth2Api,
				__overwrittenProperties: ['clientId'],
				__skipManagedCreation: true,
			};

			const { canOAuthCredentialQuickConnect } = useCredentialOAuth();
			expect(canOAuthCredentialQuickConnect('slackOAuth2Api')).toBe(false);
		});

		it('should return when there are no visible properties even if there are no overwritten properties', () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.state.credentialTypes.mcpOAuth2Api = mcpOAuth2ApiWithNoVisibleProps;

			const { canOAuthCredentialQuickConnect } = useCredentialOAuth();
			expect(canOAuthCredentialQuickConnect('mcpOAuth2Api')).toBe(true);
		});

		it('should not stack-overflow when the extends chain has a cycle', () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.state.credentialTypes.cyclicA = {
				name: 'cyclicA',
				extends: ['cyclicB'],
				displayName: 'Cyclic A',
				properties: [],
			};
			credentialsStore.state.credentialTypes.cyclicB = {
				name: 'cyclicB',
				extends: ['cyclicA', 'oAuth2Api'],
				displayName: 'Cyclic B',
				properties: [],
			};

			const { canOAuthCredentialQuickConnect } = useCredentialOAuth();
			expect(() => canOAuthCredentialQuickConnect('cyclicA')).not.toThrow();
		});
	});

	describe('authorize', () => {
		const mockCredential: ICredentialsResponse = {
			id: 'cred-123',
			name: 'Test OAuth2',
			type: 'slackOAuth2Api',
			data: 'dummy-data',
			createdAt: '',
			updatedAt: '',
			isManaged: false,
		};

		let mockPopup: {
			closed: boolean;
			close: ReturnType<typeof vi.fn>;
			location: { href: string };
		};
		class MockBroadcastChannel {
			static failOauth = false;

			static noopEventListener = false;

			static closeCalled = false;

			static __reset() {
				MockBroadcastChannel.closeCalled = false;
				MockBroadcastChannel.noopEventListener = false;
				MockBroadcastChannel.failOauth = false;
			}

			close = () => {
				MockBroadcastChannel.closeCalled = true;
			};

			addEventListener = (event: string, handler: (e: MessageEvent) => void) => {
				if (MockBroadcastChannel.noopEventListener) {
					return;
				}

				if (MockBroadcastChannel.failOauth) {
					if (event === 'message') {
						setTimeout(() => handler({ data: 'error' } as MessageEvent), 0);
					}
				} else {
					if (event === 'message') {
						setTimeout(() => handler({ data: 'success' } as MessageEvent), 0);
					}
				}
			};

			removeEventListener = vi.fn();

			postMessage = vi.fn();
		}

		beforeEach(() => {
			mockPopup = { closed: false, close: vi.fn(), location: { href: '' } };

			vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);
			vi.stubGlobal('open', vi.fn().mockReturnValue(mockPopup));

			mockedStore(useCredentialsStore).getCredentialData.mockResolvedValue(undefined);
		});

		afterEach(() => {
			MockBroadcastChannel.__reset();
			vi.unstubAllGlobals();
		});

		it('should call oAuth2Authorize for OAuth2 types', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');

			const { authorize } = useCredentialOAuth();
			const result = await authorize(mockCredential);

			expect(credentialsStore.oAuth2Authorize).toHaveBeenCalledWith(mockCredential);
			expect(result).toBe(true);
		});

		it('should open the popup before any request and navigate it to the fetched URL', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			const openSpy = vi.fn().mockReturnValue(mockPopup);
			vi.stubGlobal('open', openSpy);
			// The popup must already exist by the time the authorization URL is
			// requested — opening it later falls outside the click's transient
			// user activation and gets blocked.
			credentialsStore.oAuth2Authorize.mockImplementation(async () => {
				expect(openSpy).toHaveBeenCalledWith(
					'about:blank',
					'OAuth Authorization',
					expect.any(String),
				);
				return await Promise.resolve('https://oauth.example.com/auth');
			});

			const { authorize } = useCredentialOAuth();
			const result = await authorize(mockCredential);

			expect(result).toBe(true);
			expect(mockPopup.location.href).toBe('https://oauth.example.com/auth');
		});

		it('should call oAuth1Authorize for OAuth1 types', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			const oauth1Credential: ICredentialsResponse = {
				...mockCredential,
				type: 'oAuth1Api',
			};
			credentialsStore.oAuth1Authorize.mockResolvedValue('https://oauth1.example.com/auth');

			const { authorize } = useCredentialOAuth();
			const result = await authorize(oauth1Credential);

			expect(credentialsStore.oAuth1Authorize).toHaveBeenCalledWith(oauth1Credential);
			expect(result).toBe(true);
		});

		it('should return false and close the popup when API call fails', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockRejectedValue(new Error('API error'));

			const { authorize } = useCredentialOAuth();
			const result = await authorize(mockCredential);

			expect(result).toBe(false);
			expect(mockShowError).toHaveBeenCalled();
			expect(mockPopup.close).toHaveBeenCalled();
		});

		it('should return false and close the popup for invalid URL protocol', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('ftp://bad-protocol.com');

			const { authorize } = useCredentialOAuth();
			const result = await authorize(mockCredential);

			expect(result).toBe(false);
			expect(mockShowError).toHaveBeenCalledWith(expect.any(Error), 'Invalid OAuth URL');
			expect(mockPopup.close).toHaveBeenCalled();
		});

		it('should show the popup-blocked error and skip the URL request when the popup is blocked', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			vi.stubGlobal('open', vi.fn().mockReturnValue(null));

			const { authorize } = useCredentialOAuth();
			const result = await authorize(mockCredential);

			expect(result).toBe(false);
			expect(credentialsStore.oAuth2Authorize).not.toHaveBeenCalled();
			expect(mockShowError).toHaveBeenCalledWith(expect.any(Error), 'Sign-in window was blocked');
		});

		it('should return false on non-success BroadcastChannel message', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');

			MockBroadcastChannel.failOauth = true;

			const { authorize } = useCredentialOAuth();
			const result = await authorize(mockCredential);

			expect(result).toBe(false);
			expect(mockPopup.close).toHaveBeenCalled();
		});

		it('should close BroadcastChannel after settling', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');

			const { authorize } = useCredentialOAuth();
			await authorize(mockCredential);

			expect(MockBroadcastChannel.closeCalled).toBeTruthy();
		});

		it('should return false when aborted via signal', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');

			// Don't fire any BroadcastChannel message - instead simulate abort
			MockBroadcastChannel.noopEventListener = true;

			const originalAddEventListener = AbortSignal.prototype.addEventListener;
			vi.spyOn(AbortSignal.prototype, 'addEventListener').mockImplementation(function (
				this: AbortSignal,
				event: string,
				handler: EventListenerOrEventListenerObject,
			) {
				return originalAddEventListener.call(this, event, handler);
			});

			const controller = new AbortController();
			const { authorize } = useCredentialOAuth();
			const promise = authorize(mockCredential, controller.signal);

			// Give it a tick to enter waitForOAuthCallback
			await new Promise((r) => setTimeout(r, 10));
			controller.abort();

			const result = await promise;
			expect(result).toBe(false);
		});

		it('should return false without opening a popup or requesting a URL when signal is already aborted', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			const openSpy = vi.fn().mockReturnValue(mockPopup);
			vi.stubGlobal('open', openSpy);

			const controller = new AbortController();
			controller.abort();

			const { authorize } = useCredentialOAuth();
			const result = await authorize(mockCredential, controller.signal);

			expect(result).toBe(false);
			expect(openSpy).not.toHaveBeenCalled();
			expect(credentialsStore.getCredentialData).not.toHaveBeenCalled();
			expect(credentialsStore.oAuth2Authorize).not.toHaveBeenCalled();
		});

		it('should stop without requesting a URL when aborted while checking connection state', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			const controller = new AbortController();
			credentialsStore.getCredentialData.mockImplementation(async () => {
				controller.abort();
				return undefined;
			});

			const { authorize } = useCredentialOAuth();
			const result = await authorize(mockCredential, controller.signal);

			expect(result).toBe(false);
			expect(mockPopup.close).toHaveBeenCalled();
			expect(credentialsStore.oAuth2Authorize).not.toHaveBeenCalled();
			expect(mockPopup.location.href).toBe('');
		});

		it('should not navigate the popup or start callback listeners when aborted while fetching the authorization URL', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			const controller = new AbortController();
			credentialsStore.oAuth2Authorize.mockImplementation(async () => {
				controller.abort();
				return 'https://oauth.example.com/auth';
			});

			const { authorize } = useCredentialOAuth();
			const result = await authorize(mockCredential, controller.signal);

			expect(result).toBe(false);
			expect(mockPopup.close).toHaveBeenCalled();
			expect(mockPopup.location.href).toBe('');
			expect(MockBroadcastChannel.closeCalled).toBe(false);
		});

		it('should not show an error toast when authorization URL request fails after abort', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			const controller = new AbortController();
			credentialsStore.oAuth2Authorize.mockImplementation(async () => {
				controller.abort();
				throw new Error('API error');
			});

			const { authorize } = useCredentialOAuth();
			const result = await authorize(mockCredential, controller.signal);

			expect(result).toBe(false);
			expect(mockPopup.close).toHaveBeenCalled();
			expect(mockShowError).not.toHaveBeenCalled();
		});

		it('should resolve true when the callback posts success via window.opener from a trusted origin', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			// Embed setup: editor and n8n backend live on different origins, so the
			// BroadcastChannel never delivers and we rely on window.opener.
			useRootStore().setUrlBaseEditor('https://integration-app.brevo.com');
			MockBroadcastChannel.noopEventListener = true;

			const { authorize } = useCredentialOAuth();
			const promise = authorize(mockCredential);

			// Let the window 'message' listener attach before dispatching.
			await new Promise((r) => setTimeout(r, 0));
			window.dispatchEvent(
				new MessageEvent('message', {
					data: 'success',
					origin: 'https://integration-app.brevo.com',
				}),
			);

			const result = await promise;
			expect(result).toBe(true);
			expect(mockPopup.close).toHaveBeenCalled();
		});

		it('should resolve false when the callback posts error via window.opener from a trusted origin', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			useRootStore().setUrlBaseEditor('https://integration-app.brevo.com');
			MockBroadcastChannel.noopEventListener = true;

			const { authorize } = useCredentialOAuth();
			const promise = authorize(mockCredential);

			await new Promise((r) => setTimeout(r, 0));
			window.dispatchEvent(
				new MessageEvent('message', {
					data: 'error',
					origin: 'https://integration-app.brevo.com',
				}),
			);

			const result = await promise;
			expect(result).toBe(false);
			expect(mockPopup.close).toHaveBeenCalled();
			expect(mockShowMessage).toHaveBeenCalledWith({
				title: 'Account connection failed',
				type: 'error',
			});
		});

		it.each([
			[
				'invalid_client',
				"The OAuth app setup isn't valid. Check the credential settings or contact your administrator. (Error: invalid_client)",
			],
			[
				'unauthorized_client',
				"The OAuth app setup isn't valid. Check the credential settings or contact your administrator. (Error: unauthorized_client)",
			],
			[
				'invalid_scope',
				"The OAuth app setup isn't valid. Check the credential settings or contact your administrator. (Error: invalid_scope)",
			],
			[
				'invalid_request',
				"The OAuth app setup isn't valid. Check the credential settings or contact your administrator. (Error: invalid_request)",
			],
			[
				'unsupported_grant_type',
				"The OAuth app setup isn't valid. Check the credential settings or contact your administrator. (Error: unsupported_grant_type)",
			],
			[
				'unsupported_response_type',
				"The OAuth app setup isn't valid. Check the credential settings or contact your administrator. (Error: unsupported_response_type)",
			],
			[
				'invalid_grant',
				"The provider couldn't complete the connection. Try again. (Error: invalid_grant)",
			],
			[
				'server_error',
				"The provider couldn't complete the connection. Try again. (Error: server_error)",
			],
			[
				'temporarily_unavailable',
				"The provider couldn't complete the connection. Try again. (Error: temporarily_unavailable)",
			],
			[
				'access_denied',
				'Access denied. Approve the requested permissions and try again. (Error: access_denied)',
			],
		])(
			'should show the categorized failure reason and code for %s via BroadcastChannel',
			async (errorCode, expectedMessage) => {
				const credentialsStore = mockedStore(useCredentialsStore);
				credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');

				class CodedErrorBroadcastChannel extends MockBroadcastChannel {
					override addEventListener = (event: string, handler: (e: MessageEvent) => void) => {
						if (event === 'message') {
							setTimeout(
								() =>
									handler({
										data: { status: 'error', errorCode },
									} as MessageEvent),
								0,
							);
						}
					};
				}
				vi.stubGlobal('BroadcastChannel', CodedErrorBroadcastChannel);

				const { authorize } = useCredentialOAuth();
				const result = await authorize(mockCredential);

				expect(result).toBe(false);
				expect(mockPopup.close).toHaveBeenCalled();
				expect(mockShowMessage).toHaveBeenCalledWith({
					title: 'Account connection failed',
					message: expectedMessage,
					type: 'error',
				});
			},
		);

		it('should include the categorized failure reason and code when the callback posts an OAuth2 error code via window.opener', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			useRootStore().setUrlBaseEditor('https://integration-app.brevo.com');
			MockBroadcastChannel.noopEventListener = true;

			const { authorize } = useCredentialOAuth();
			const promise = authorize(mockCredential);

			await new Promise((r) => setTimeout(r, 0));
			window.dispatchEvent(
				new MessageEvent('message', {
					data: { status: 'error', errorCode: 'access_denied' },
					origin: 'https://integration-app.brevo.com',
				}),
			);

			const result = await promise;
			expect(result).toBe(false);
			expect(mockShowMessage).toHaveBeenCalledWith({
				title: 'Account connection failed',
				message:
					'Access denied. Approve the requested permissions and try again. (Error: access_denied)',
				type: 'error',
			});
		});

		it('should not reflect unrecognized errorCode values in the error toast', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			useRootStore().setUrlBaseEditor('https://integration-app.brevo.com');
			MockBroadcastChannel.noopEventListener = true;

			const { authorize } = useCredentialOAuth();
			const promise = authorize(mockCredential);

			await new Promise((r) => setTimeout(r, 0));
			window.dispatchEvent(
				new MessageEvent('message', {
					data: { status: 'error', errorCode: 'The OAuth client was not found.' },
					origin: 'https://integration-app.brevo.com',
				}),
			);

			const result = await promise;
			expect(result).toBe(false);
			expect(mockShowMessage).toHaveBeenCalledWith({
				title: 'Account connection failed',
				type: 'error',
			});
		});

		it('should ignore window messages from untrusted origins', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			useRootStore().setUrlBaseEditor('https://integration-app.brevo.com');
			MockBroadcastChannel.noopEventListener = true;

			const controller = new AbortController();
			const { authorize } = useCredentialOAuth();
			const promise = authorize(mockCredential, controller.signal);

			await new Promise((r) => setTimeout(r, 0));
			window.dispatchEvent(
				new MessageEvent('message', { data: 'success', origin: 'https://evil.example.com' }),
			);

			const race = await Promise.race([
				promise.then(() => 'resolved'),
				new Promise<string>((r) => setTimeout(() => r('pending'), 50)),
			]);
			expect(race).toBe('pending');

			controller.abort();
			await promise;
		});

		it('should ignore unrelated window messages without failing the flow', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			useRootStore().setUrlBaseEditor('https://integration-app.brevo.com');
			MockBroadcastChannel.noopEventListener = true;

			const controller = new AbortController();
			const { authorize } = useCredentialOAuth();
			const promise = authorize(mockCredential, controller.signal);

			await new Promise((r) => setTimeout(r, 0));
			window.dispatchEvent(
				new MessageEvent('message', {
					data: { type: 'unrelated' },
					origin: 'https://integration-app.brevo.com',
				}),
			);

			const race = await Promise.race([
				promise.then(() => 'resolved'),
				new Promise<string>((r) => setTimeout(() => r('pending'), 50)),
			]);
			expect(race).toBe('pending');

			controller.abort();
			await promise;
		});

		it('should resolve true via backend verification when the popup reads as closed (COOP)', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			// Provider COOP severs the opener relationship: popup.closed reads true
			// from the first poll tick while the user is still authorizing.
			mockPopup.closed = true;
			MockBroadcastChannel.noopEventListener = true;
			credentialsStore.getCredentialData
				.mockResolvedValueOnce(undefined) // pre-flow snapshot: no token yet
				.mockResolvedValue({
					data: { oauthTokenData: '__n8n_BLANK_VALUE' },
				} as unknown as ICredentialsResponse);

			vi.useFakeTimers();
			try {
				const { authorize } = useCredentialOAuth();
				const promise = authorize(mockCredential);

				await vi.advanceTimersByTimeAsync(1000);

				await expect(promise).resolves.toBe(true);
				expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
			} finally {
				vi.useRealTimers();
			}
		});

		it('should not treat a pre-existing token as success when reconnecting', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			mockPopup.closed = true;
			MockBroadcastChannel.noopEventListener = true;
			// Reconnect: old token data is present before the flow starts.
			credentialsStore.getCredentialData.mockResolvedValue({
				data: { oauthTokenData: '__n8n_BLANK_VALUE' },
			} as unknown as ICredentialsResponse);

			vi.useFakeTimers();
			try {
				const controller = new AbortController();
				const { authorize } = useCredentialOAuth();
				const promise = authorize(mockCredential, controller.signal);
				let resolved = false;
				void promise.then(() => (resolved = true));

				await vi.advanceTimersByTimeAsync(5000);
				expect(resolved).toBe(false);

				controller.abort();
				await expect(promise).resolves.toBe(false);
			} finally {
				vi.useRealTimers();
			}
		});

		it('should re-check the backend on timeout before treating the flow as failed', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			// Popup stays open, no callback message ever arrives: the flow times
			// out just as the backend commits the token.
			MockBroadcastChannel.noopEventListener = true;
			credentialsStore.getCredentialData
				.mockResolvedValueOnce(undefined) // pre-flow snapshot: no token yet
				.mockResolvedValue({
					data: { oauthTokenData: '__n8n_BLANK_VALUE' },
				} as unknown as ICredentialsResponse);

			vi.useFakeTimers();
			try {
				const { authorize } = useCredentialOAuth();
				const promise = authorize(mockCredential);

				await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000);

				await expect(promise).resolves.toBe(true);
				expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
			} finally {
				vi.useRealTimers();
			}
		});

		it('should not verify end-user (resolvable) credentials by token presence', async () => {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			mockPopup.closed = true;
			MockBroadcastChannel.noopEventListener = true;
			// Would read as an immediate false success if verification ran: for
			// resolvable credentials the shared blueprint data never carries the
			// per-user token.
			credentialsStore.getCredentialData.mockResolvedValue({
				data: { oauthTokenData: '__n8n_BLANK_VALUE' },
			} as unknown as ICredentialsResponse);

			vi.useFakeTimers();
			try {
				const controller = new AbortController();
				const { authorize } = useCredentialOAuth();
				const promise = authorize({ ...mockCredential, isResolvable: true }, controller.signal);
				let resolved = false;
				void promise.then(() => (resolved = true));

				await vi.advanceTimersByTimeAsync(5000);
				expect(resolved).toBe(false);
				expect(credentialsStore.getCredentialData).not.toHaveBeenCalled();

				controller.abort();
				await expect(promise).resolves.toBe(false);
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('createAndAuthorize', () => {
		const createdCredential: ICredentialsResponse = {
			id: 'new-cred-123',
			name: 'Slack OAuth2 API',
			type: 'slackOAuth2Api',
			data: 'dummy-data',
			createdAt: '',
			updatedAt: '',
			isManaged: false,
		};

		let mockPopup: {
			closed: boolean;
			close: ReturnType<typeof vi.fn>;
			focus: ReturnType<typeof vi.fn>;
			location: { href: string };
		};

		class MockBroadcastChannel {
			static failOauth = false;

			static silent = false;

			close = vi.fn();

			addEventListener = (event: string, handler: (e: MessageEvent) => void) => {
				if (MockBroadcastChannel.silent) {
					return;
				}

				if (MockBroadcastChannel.failOauth) {
					if (event === 'message') {
						setTimeout(() => handler({ data: 'error' } as MessageEvent), 0);
					}
				} else {
					if (event === 'message') {
						setTimeout(() => handler({ data: 'success' } as MessageEvent), 0);
					}
				}
			};

			removeEventListener = vi.fn();

			postMessage = vi.fn();
		}

		beforeEach(() => {
			mockTrack.mockClear();
			mockShowError.mockClear();
			mockShowMessage.mockClear();
			mockPopup = { closed: false, close: vi.fn(), focus: vi.fn(), location: { href: '' } };
			MockBroadcastChannel.silent = false;
			mockedStore(useCredentialsStore).deleteCredential.mockResolvedValue(true);
			vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);
			vi.stubGlobal('open', vi.fn().mockReturnValue(mockPopup));
		});

		afterEach(() => {
			vi.unstubAllGlobals();
		});

		function setupSuccessfulOAuthFlow() {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.createNewCredential.mockResolvedValue(createdCredential);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			credentialsStore.getCredentialData.mockResolvedValue(undefined);

			MockBroadcastChannel.failOauth = false;
			return credentialsStore;
		}

		function setupFailedOAuthFlow() {
			const credentialsStore = mockedStore(useCredentialsStore);
			credentialsStore.createNewCredential.mockResolvedValue(createdCredential);
			credentialsStore.oAuth2Authorize.mockResolvedValue('https://oauth.example.com/auth');
			credentialsStore.getCredentialData.mockResolvedValue(undefined);

			MockBroadcastChannel.failOauth = true;

			return credentialsStore;
		}

		it('should delete a newly created credential when authorization fails', async () => {
			const credentialsStore = setupFailedOAuthFlow();
			const { authorizeNewCredential } = useCredentialOAuth();

			await expect(authorizeNewCredential(createdCredential)).resolves.toBe(false);

			expect(credentialsStore.deleteCredential).toHaveBeenCalledWith({
				id: createdCredential.id,
			});
			expect(credentialsStore.upsertCredential).not.toHaveBeenCalled();
		});

		it('should keep a newly created credential when authorization succeeds', async () => {
			const credentialsStore = setupSuccessfulOAuthFlow();
			const { authorizeNewCredential } = useCredentialOAuth();

			await expect(authorizeNewCredential(createdCredential)).resolves.toBe(true);

			expect(credentialsStore.upsertCredential).toHaveBeenCalledWith(createdCredential);
			expect(credentialsStore.deleteCredential).not.toHaveBeenCalled();
		});

		it('should not set allowedHttpRequestDomains for hidden property', async () => {
			const credentialsStore = setupSuccessfulOAuthFlow();
			credentialsStore.state.credentialTypes.mcpOAuth2Api = mcpOAuth2ApiWithNoVisibleProps;

			const { createAndAuthorize } = useCredentialOAuth();
			await createAndAuthorize('mcpOAuth2Api');

			expect(credentialsStore.createNewCredential).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'mcpOAuth2Api',
					data: {},
				}),
				undefined,
				undefined,
				{ skipStoreUpdate: true, pendingAuthorization: true },
			);
		});

		it('uses explicit workflow and project context with self-hosted client data', async () => {
			const credentialsStore = setupSuccessfulOAuthFlow();
			credentialsStore.fetchUsableCredentials.mockResolvedValue([]);
			await useCredentialOAuth().createAndAuthorize('slackOAuth2Api', 'n8n-nodes-base.slack', {
				projectId: 'workflow-project',
				workflowId: 'setup-workflow',
				name: 'Custom account',
				data: { clientId: 'client', clientSecret: 'secret', allowedHttpRequestDomains: 'all' },
			});
			expect(credentialsStore.getNewCredentialName).not.toHaveBeenCalled();
			expect(credentialsStore.createNewCredential).toHaveBeenCalledWith(
				{
					id: '',
					type: 'slackOAuth2Api',
					name: 'Custom account',
					data: { clientId: 'client', clientSecret: 'secret', allowedHttpRequestDomains: 'all' },
				},
				'workflow-project',
				undefined,
				{ skipStoreUpdate: true, pendingAuthorization: true },
			);
			expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledWith({
				workflowId: 'setup-workflow',
			});
			expect(mockTrack).toHaveBeenCalledWith(
				'User saved credentials',
				expect.objectContaining({ workflow_id: 'setup-workflow' }),
			);
		});

		it('gives a suggested name a number when another credential has it', async () => {
			const credentialsStore = setupSuccessfulOAuthFlow();
			credentialsStore.getDedupedCredentialName.mockResolvedValue('Slack MCP (Jan D) 2');

			await useCredentialOAuth().createAndAuthorize('slackOAuth2Api', undefined, {
				suggestedName: 'Slack MCP (Jan D)',
			});

			expect(credentialsStore.getDedupedCredentialName).toHaveBeenCalledWith('Slack MCP (Jan D)');
			expect(credentialsStore.getNewCredentialName).not.toHaveBeenCalled();
			expect(credentialsStore.createNewCredential).toHaveBeenCalledWith(
				expect.objectContaining({ name: 'Slack MCP (Jan D) 2' }),
				undefined,
				undefined,
				{ skipStoreUpdate: true, pendingAuthorization: true },
			);
		});

		it('includes the description', async () => {
			const credentialsStore = setupSuccessfulOAuthFlow();

			await useCredentialOAuth().createAndAuthorize('slackOAuth2Api', undefined, {
				description: 'Use for production alerts',
			});

			expect(credentialsStore.createNewCredential).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ description: 'Use for production alerts' }),
				undefined,
				undefined,
				{ skipStoreUpdate: true, pendingAuthorization: true },
			);
		});

		it('keeps project scope when quick connecting from an unsaved workflow', async () => {
			const store = setupSuccessfulOAuthFlow();
			store.fetchUsableCredentials.mockResolvedValue([]);
			await useCredentialOAuth().createAndAuthorize('slackOAuth2Api', undefined, {
				workflowId: 'unsaved-workflow',
				projectId: 'project-1',
				credentialFetchScope: { projectId: 'project-1' },
			});
			expect(store.fetchUsableCredentials).toHaveBeenCalledWith({ projectId: 'project-1' });
			expect(store.fetchUsableCredentials).not.toHaveBeenCalledWith({
				workflowId: 'unsaved-workflow',
			});
		});

		it('should set allowedHttpRequestDomains when property is not hidden', async () => {
			const credentialsStore = setupSuccessfulOAuthFlow();
			credentialsStore.state.credentialTypes.customOAuth2Api =
				oauth2ApiWithVisibleAllowedHttpRequestDomains;

			const { createAndAuthorize } = useCredentialOAuth();
			await createAndAuthorize('customOAuth2Api');

			expect(credentialsStore.createNewCredential).toHaveBeenCalledWith(
				expect.objectContaining({
					type: 'customOAuth2Api',
					data: { allowedHttpRequestDomains: 'none' },
				}),
				undefined,
				undefined,
				{ skipStoreUpdate: true, pendingAuthorization: true },
			);
		});

		it('should track "User created credentials" after credential creation', async () => {
			setupSuccessfulOAuthFlow();

			const { createAndAuthorize } = useCredentialOAuth();
			await createAndAuthorize('slackOAuth2Api');

			expect(mockTrack).toHaveBeenCalledWith('User created credentials', {
				credential_type: 'slackOAuth2Api',
				credential_id: 'new-cred-123',
				workflow_id: '',
			});
		});

		it('should track "User saved credentials" with is_valid true on OAuth success', async () => {
			setupSuccessfulOAuthFlow();

			const { createAndAuthorize } = useCredentialOAuth();
			await createAndAuthorize('slackOAuth2Api');

			expect(mockTrack).toHaveBeenCalledWith('User saved credentials', {
				credential_type: 'slackOAuth2Api',
				workflow_id: '',
				credential_id: 'new-cred-123',
				is_complete: true,
				is_new: true,
				is_valid: true,
				uses_external_secrets: false,
			});
		});

		it('should track "User saved credentials" with is_valid false on OAuth failure', async () => {
			setupFailedOAuthFlow();

			const { createAndAuthorize } = useCredentialOAuth();
			await createAndAuthorize('slackOAuth2Api');

			expect(mockTrack).toHaveBeenCalledWith('User saved credentials', {
				credential_type: 'slackOAuth2Api',
				workflow_id: '',
				credential_id: 'new-cred-123',
				is_complete: true,
				is_new: true,
				is_valid: false,
				uses_external_secrets: false,
			});
		});

		it('should include node_type in tracking when provided', async () => {
			setupSuccessfulOAuthFlow();

			const { createAndAuthorize } = useCredentialOAuth();
			await createAndAuthorize('slackOAuth2Api', 'n8n-nodes-base.slack');

			expect(mockTrack).toHaveBeenCalledWith(
				'User saved credentials',
				expect.objectContaining({
					node_type: 'n8n-nodes-base.slack',
				}),
			);
		});

		it('should not include node_type in tracking when not provided', async () => {
			setupSuccessfulOAuthFlow();

			const { createAndAuthorize } = useCredentialOAuth();
			await createAndAuthorize('slackOAuth2Api');

			const savedCall = mockTrack.mock.calls.find((call) => call[0] === 'User saved credentials');
			expect(savedCall?.[1]).not.toHaveProperty('node_type');
		});

		it('should not create a credential when the popup is blocked', async () => {
			const credentialsStore = setupSuccessfulOAuthFlow();
			vi.stubGlobal('open', vi.fn().mockReturnValue(null));

			const { createAndAuthorize } = useCredentialOAuth();
			const credential = await createAndAuthorize('slackOAuth2Api');

			expect(credential).toBeNull();
			expect(credentialsStore.createNewCredential).not.toHaveBeenCalled();
			expect(mockShowError).toHaveBeenCalledWith(expect.any(Error), 'Sign-in window was blocked');
		});

		it('should close the popup when credential creation fails', async () => {
			const credentialsStore = setupSuccessfulOAuthFlow();
			credentialsStore.createNewCredential.mockRejectedValue(new Error('creation failed'));

			const { createAndAuthorize } = useCredentialOAuth();
			const credential = await createAndAuthorize('slackOAuth2Api');

			expect(credential).toBeNull();
			expect(mockPopup.close).toHaveBeenCalled();
		});

		it('should expose a handle that focuses the active popup', async () => {
			setupSuccessfulOAuthFlow();
			let reopen: (() => void) | undefined;
			const { createAndAuthorize } = useCredentialOAuth();

			const promise = createAndAuthorize('slackOAuth2Api', undefined, {
				onAuthorizationStarted: (resume) => {
					reopen = resume;
				},
			});

			expect(reopen).toBeTypeOf('function');
			reopen?.();
			expect(window.open).toHaveBeenCalledOnce();
			expect(mockPopup.focus).toHaveBeenCalledOnce();
			await promise;
		});

		it('should navigate a reopened popup when the authorization URL arrives', async () => {
			const credentialsStore = setupSuccessfulOAuthFlow();
			let resolveAuthorizationUrl: ((url: string) => void) | undefined;
			credentialsStore.oAuth2Authorize.mockReturnValueOnce(
				new Promise<string>((resolve) => {
					resolveAuthorizationUrl = resolve;
				}),
			);
			const reopenedPopup = {
				closed: false,
				close: vi.fn(),
				focus: vi.fn(),
				location: { href: '' },
			};
			vi.stubGlobal(
				'open',
				vi.fn().mockReturnValueOnce(mockPopup).mockReturnValueOnce(reopenedPopup),
			);
			let reopen: (() => void) | undefined;
			const { createAndAuthorize } = useCredentialOAuth();
			const promise = createAndAuthorize('slackOAuth2Api', undefined, {
				onAuthorizationStarted: (resume) => {
					reopen = resume;
				},
			});

			await vi.waitFor(() => expect(credentialsStore.oAuth2Authorize).toHaveBeenCalledOnce());
			mockPopup.closed = true;
			reopen?.();
			expect(window.open).toHaveBeenLastCalledWith(
				'about:blank',
				'OAuth Authorization',
				expect.any(String),
			);

			resolveAuthorizationUrl?.('https://oauth.example.com/auth');
			await promise;

			expect(reopenedPopup.location.href).toBe('https://oauth.example.com/auth');
			expect(reopenedPopup.close).toHaveBeenCalledOnce();
			expect(credentialsStore.createNewCredential).toHaveBeenCalledOnce();
			expect(credentialsStore.oAuth2Authorize).toHaveBeenCalledOnce();
		});

		it('should refresh authorization and the timeout when a popup is reopened', async () => {
			const credentialsStore = setupSuccessfulOAuthFlow();
			MockBroadcastChannel.silent = true;
			credentialsStore.oAuth2Authorize
				.mockResolvedValueOnce('https://oauth.example.com/auth?state=first')
				.mockResolvedValueOnce('https://oauth.example.com/auth?state=second');
			const reopenedPopup = {
				closed: false,
				close: vi.fn(),
				focus: vi.fn(),
				location: { href: '' },
			};
			vi.stubGlobal('open', vi.fn().mockReturnValueOnce(mockPopup).mockReturnValue(reopenedPopup));
			let reopen: (() => void) | undefined;

			vi.useFakeTimers();
			try {
				const { createAndAuthorize } = useCredentialOAuth();
				const promise = createAndAuthorize('slackOAuth2Api', undefined, {
					onAuthorizationStarted: (resume) => {
						reopen = resume;
					},
				});
				await vi.advanceTimersByTimeAsync(OAUTH_FLOW_TIMEOUT - 1000);
				mockPopup.closed = true;
				reopen?.();
				await vi.advanceTimersByTimeAsync(2000);

				expect(credentialsStore.oAuth2Authorize).toHaveBeenCalledTimes(2);
				expect(reopenedPopup.location.href).toBe('https://oauth.example.com/auth?state=second');
				expect(reopenedPopup.close).not.toHaveBeenCalled();
				expect(credentialsStore.deleteCredential).not.toHaveBeenCalled();

				window.dispatchEvent(
					new MessageEvent('message', { origin: window.location.origin, data: 'success' }),
				);
				await expect(promise).resolves.toEqual(createdCredential);
				expect(credentialsStore.createNewCredential).toHaveBeenCalledOnce();
				expect(reopenedPopup.close).toHaveBeenCalledOnce();
				expect(credentialsStore.deleteCredential).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		});

		it('should keep the credential when OAuth succeeds via backend verification (COOP)', async () => {
			const credentialsStore = setupSuccessfulOAuthFlow();
			// No callback message reaches the editor; the popup reads as closed
			// because the provider's COOP policy severed the opener relationship.
			MockBroadcastChannel.silent = true;
			mockPopup.closed = true;
			credentialsStore.getCredentialData
				.mockResolvedValueOnce(undefined) // pre-flow snapshot: no token yet
				.mockResolvedValue({
					data: { oauthTokenData: '__n8n_BLANK_VALUE' },
				} as unknown as ICredentialsResponse);

			vi.useFakeTimers();
			try {
				const { createAndAuthorize } = useCredentialOAuth();
				const promise = createAndAuthorize('slackOAuth2Api');

				await vi.advanceTimersByTimeAsync(1000);

				const credential = await promise;
				expect(credential).toEqual(createdCredential);
				expect(credentialsStore.deleteCredential).not.toHaveBeenCalled();
				expect(credentialsStore.upsertCredential).toHaveBeenCalledWith(createdCredential);
			} finally {
				vi.useRealTimers();
			}
		});

		it('should keep the credential when cancelled after the callback already landed', async () => {
			const credentialsStore = setupSuccessfulOAuthFlow();
			// No callback message; cancel (e.g. NodeCredentials unmount) races the
			// backend committing the token.
			MockBroadcastChannel.silent = true;
			credentialsStore.fetchAllCredentials.mockResolvedValue([]);
			credentialsStore.getCredentialData
				.mockResolvedValueOnce(undefined) // pre-flow snapshot: no token yet
				.mockResolvedValue({
					data: { oauthTokenData: '__n8n_BLANK_VALUE' },
				} as unknown as ICredentialsResponse);

			vi.useFakeTimers();
			try {
				const { createAndAuthorize, cancelAuthorize } = useCredentialOAuth();
				const promise = createAndAuthorize('slackOAuth2Api');
				await vi.advanceTimersByTimeAsync(1000);

				cancelAuthorize();
				await vi.advanceTimersByTimeAsync(100);

				const credential = await promise;
				expect(credential).toEqual(createdCredential);
				expect(credentialsStore.deleteCredential).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		});

		it.each(['success', 'error', 'cancel'])(
			'reuses an existing credential after %s without deleting it',
			async (outcome) => {
				const store = setupSuccessfulOAuthFlow();
				store.fetchUsableCredentials.mockResolvedValue([]);
				MockBroadcastChannel.failOauth = outcome === 'error';
				MockBroadcastChannel.silent = outcome === 'cancel';
				vi.useFakeTimers();
				try {
					const oauth = useCredentialOAuth();
					const result = oauth.authorizeExistingCredential(createdCredential, { workflowId: 'wf' });
					await vi.advanceTimersByTimeAsync(100);
					if (outcome === 'cancel') oauth.cancelAuthorize();
					await expect(result).resolves.toEqual(outcome === 'success' ? createdCredential : null);
					expect(store.oAuth2Authorize).toHaveBeenCalledWith(createdCredential);
					expect(store.createNewCredential).not.toHaveBeenCalled();
					expect(store.deleteCredential).not.toHaveBeenCalled();
					if (outcome === 'success')
						expect(store.fetchUsableCredentials).toHaveBeenCalledWith({ workflowId: 'wf' });
				} finally {
					vi.useRealTimers();
				}
			},
		);

		it('should track "User saved credentials" after OAuth completes, not before', async () => {
			setupSuccessfulOAuthFlow();

			const { createAndAuthorize } = useCredentialOAuth();
			await createAndAuthorize('slackOAuth2Api');

			const createdIndex = mockTrack.mock.calls.findIndex(
				(call) => call[0] === 'User created credentials',
			);
			const savedIndex = mockTrack.mock.calls.findIndex(
				(call) => call[0] === 'User saved credentials',
			);

			expect(createdIndex).toBeGreaterThanOrEqual(0);
			expect(savedIndex).toBeGreaterThan(createdIndex);
		});
	});
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref, nextTick } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { setActivePinia } from 'pinia';
import { useDynamicCredentialsStatus } from './useDynamicCredentialsStatus';
import type { WorkflowExecutionStatus } from '@n8n/api-types';

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: vi.fn(() => ({
		restApiContext: { baseUrl: '/rest' },
	})),
}));

const mockFetchWorkflowExecutionStatus = vi.fn();
const mockAuthorizeDynamicCredential = vi.fn();
const mockRevokeDynamicCredential = vi.fn();

vi.mock('@/features/ai/chatHub/chat.api', () => ({
	fetchWorkflowExecutionStatus: (...args: unknown[]) => mockFetchWorkflowExecutionStatus(...args),
	authorizeDynamicCredential: (...args: unknown[]) => mockAuthorizeDynamicCredential(...args),
	revokeDynamicCredential: (...args: unknown[]) => mockRevokeDynamicCredential(...args),
}));

function createExecutionStatus(
	overrides: Partial<WorkflowExecutionStatus> = {},
): WorkflowExecutionStatus {
	return {
		workflowId: 'wf-1',
		readyToExecute: false,
		credentials: [
			{
				credentialId: 'cred-1',
				credentialName: 'Google Sheets',
				credentialType: 'googleSheetsOAuth2Api',
				credentialStatus: 'missing',
				authorizationUrl:
					'https://n8n.example.com/rest/credentials/cred-1/authorize?resolverId=resolver-1',
				revokeUrl: 'https://n8n.example.com/rest/credentials/cred-1/revoke?resolverId=resolver-1',
			},
			{
				credentialId: 'cred-2',
				credentialName: 'Gmail',
				credentialType: 'gmailOAuth2',
				credentialStatus: 'configured',
				authorizationUrl:
					'https://n8n.example.com/rest/credentials/cred-2/authorize?resolverId=resolver-2',
				revokeUrl: 'https://n8n.example.com/rest/credentials/cred-2/revoke?resolverId=resolver-2',
			},
		],
		...overrides,
	};
}

describe('useDynamicCredentialsStatus', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
		vi.clearAllMocks();
		mockFetchWorkflowExecutionStatus.mockResolvedValue(createExecutionStatus());
	});

	describe('initialization', () => {
		it('should fetch status when workflowId is set', async () => {
			const workflowId = ref<string | null>('wf-1');
			useDynamicCredentialsStatus(workflowId);

			await nextTick();
			await vi.waitFor(() => {
				expect(mockFetchWorkflowExecutionStatus).toHaveBeenCalledWith({ baseUrl: '/rest' }, 'wf-1');
			});
		});

		it('should not fetch when workflowId is null', async () => {
			const workflowId = ref<string | null>(null);
			useDynamicCredentialsStatus(workflowId);

			await nextTick();
			expect(mockFetchWorkflowExecutionStatus).not.toHaveBeenCalled();
		});

		it('should reset credentials when workflowId changes to null', async () => {
			const workflowId = ref<string | null>('wf-1');
			const { credentials } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			workflowId.value = null;
			await nextTick();
			expect(credentials.value).toHaveLength(0);
		});

		it('should re-fetch when workflowId changes', async () => {
			const workflowId = ref<string | null>('wf-1');
			useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(mockFetchWorkflowExecutionStatus).toHaveBeenCalledTimes(1);
			});

			workflowId.value = 'wf-2';
			await nextTick();

			await vi.waitFor(() => {
				expect(mockFetchWorkflowExecutionStatus).toHaveBeenCalledTimes(2);
				expect(mockFetchWorkflowExecutionStatus).toHaveBeenLastCalledWith(
					{ baseUrl: '/rest' },
					'wf-2',
				);
			});
		});
	});

	describe('computed properties', () => {
		it('should compute hasDynamicCredentials correctly', async () => {
			const workflowId = ref<string | null>('wf-1');
			const { hasDynamicCredentials } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(hasDynamicCredentials.value).toBe(true);
			});
		});

		it('should return false for hasDynamicCredentials when no credentials', async () => {
			mockFetchWorkflowExecutionStatus.mockResolvedValue(
				createExecutionStatus({ credentials: [] }),
			);

			const workflowId = ref<string | null>('wf-1');
			const { hasDynamicCredentials } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(hasDynamicCredentials.value).toBe(false);
			});
		});

		it('should compute allAuthenticated as false when some are missing', async () => {
			const workflowId = ref<string | null>('wf-1');
			const { allAuthenticated } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(allAuthenticated.value).toBe(false);
			});
		});

		it('should compute allAuthenticated as true when all are configured', async () => {
			mockFetchWorkflowExecutionStatus.mockResolvedValue(
				createExecutionStatus({
					credentials: [
						{
							credentialId: 'cred-1',
							credentialName: 'Google Sheets',
							credentialType: 'googleSheetsOAuth2Api',
							credentialStatus: 'configured',
						},
						{
							credentialId: 'cred-2',
							credentialName: 'Gmail',
							credentialType: 'gmailOAuth2',
							credentialStatus: 'configured',
						},
					],
					readyToExecute: true,
				}),
			);

			const workflowId = ref<string | null>('wf-1');
			const { allAuthenticated } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(allAuthenticated.value).toBe(true);
			});
		});

		it('should compute connectedCount and totalCount', async () => {
			const workflowId = ref<string | null>('wf-1');
			const { connectedCount, totalCount } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(connectedCount.value).toBe(1);
				expect(totalCount.value).toBe(2);
			});
		});
	});

	describe('credential parsing', () => {
		it('should parse resolverId from authorizationUrl', async () => {
			const workflowId = ref<string | null>('wf-1');
			const { credentials } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value[0].resolverId).toBe('resolver-1');
				expect(credentials.value[1].resolverId).toBe('resolver-2');
			});
		});

		it('should handle missing authorizationUrl', async () => {
			mockFetchWorkflowExecutionStatus.mockResolvedValue(
				createExecutionStatus({
					credentials: [
						{
							credentialId: 'cred-1',
							credentialName: 'Test',
							credentialType: 'testOAuth2Api',
							credentialStatus: 'missing',
						},
					],
				}),
			);

			const workflowId = ref<string | null>('wf-1');
			const { credentials } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value[0].resolverId).toBe('');
			});
		});
	});

	describe('fetchStatus', () => {
		it('should set isLoading during fetch', async () => {
			let resolvePromise: (value: WorkflowExecutionStatus) => void;
			mockFetchWorkflowExecutionStatus.mockReturnValue(
				new Promise<WorkflowExecutionStatus>((resolve) => {
					resolvePromise = resolve;
				}),
			);

			const workflowId = ref<string | null>('wf-1');
			const { isLoading } = useDynamicCredentialsStatus(workflowId);

			await nextTick();
			expect(isLoading.value).toBe(true);

			resolvePromise!(createExecutionStatus());
			await vi.waitFor(() => {
				expect(isLoading.value).toBe(false);
			});
		});

		it('should clear credentials on fetch error', async () => {
			mockFetchWorkflowExecutionStatus.mockRejectedValue(new Error('Network error'));

			const workflowId = ref<string | null>('wf-1');
			const { credentials, isLoading } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(0);
				expect(isLoading.value).toBe(false);
			});
		});
	});

	describe('pollUntilConfigured', () => {
		it('should stop polling once credential becomes configured', async () => {
			vi.useFakeTimers();

			const workflowId = ref<string | null>('wf-1');
			const { credentials, authorize } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			// Authorize returns a valid URL, popup opens
			mockAuthorizeDynamicCredential.mockResolvedValue('https://accounts.google.com/oauth');
			const mockPopup = { closed: false, close: vi.fn(), location: { href: '' } };
			vi.stubGlobal(
				'open',
				vi.fn(() => mockPopup),
			);

			const authorizePromise = authorize('cred-1');

			// The popup reads as closed (either really closed or COOP severed the
			// opener relationship) — the flow must keep verifying with the backend.
			mockPopup.closed = true;

			// First verification: still missing
			mockFetchWorkflowExecutionStatus.mockResolvedValue(createExecutionStatus());
			await vi.advanceTimersByTimeAsync(500); // popup-closed poll fires

			// Second verification after the verify interval: now configured
			mockFetchWorkflowExecutionStatus.mockResolvedValue(
				createExecutionStatus({
					credentials: [
						{
							credentialId: 'cred-1',
							credentialName: 'Google Sheets',
							credentialType: 'googleSheetsOAuth2Api',
							credentialStatus: 'configured',
							authorizationUrl:
								'https://n8n.example.com/rest/credentials/cred-1/authorize?resolverId=resolver-1',
							revokeUrl:
								'https://n8n.example.com/rest/credentials/cred-1/revoke?resolverId=resolver-1',
						},
						{
							credentialId: 'cred-2',
							credentialName: 'Gmail',
							credentialType: 'gmailOAuth2',
							credentialStatus: 'configured',
							authorizationUrl:
								'https://n8n.example.com/rest/credentials/cred-2/authorize?resolverId=resolver-2',
							revokeUrl:
								'https://n8n.example.com/rest/credentials/cred-2/revoke?resolverId=resolver-2',
						},
					],
					readyToExecute: true,
				}),
			);
			await vi.advanceTimersByTimeAsync(2000); // verification interval

			await authorizePromise;

			expect(credentials.value[0].credentialStatus).toBe('configured');
			expect(credentials.value[0].isConnecting).toBe(false);

			vi.useRealTimers();
			vi.unstubAllGlobals();
		});

		it('should keep isConnecting while backend verification refreshes the status', async () => {
			vi.useFakeTimers();

			const workflowId = ref<string | null>('wf-1');
			const { credentials, authorize } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			mockAuthorizeDynamicCredential.mockResolvedValue('https://accounts.google.com/oauth');
			const mockPopup = { closed: false, close: vi.fn(), location: { href: '' } };
			vi.stubGlobal(
				'open',
				vi.fn(() => mockPopup),
			);

			const authorizePromise = authorize('cred-1');
			mockPopup.closed = true;

			// Several verification rounds while the flow is pending: the refreshed
			// status must not reset the credential back to a connectable state.
			mockFetchWorkflowExecutionStatus.mockResolvedValue(createExecutionStatus());
			await vi.advanceTimersByTimeAsync(500 + 2 * 2000);
			expect(credentials.value[0].isConnecting).toBe(true);

			mockFetchWorkflowExecutionStatus.mockResolvedValue(
				createExecutionStatus({
					credentials: [
						{
							credentialId: 'cred-1',
							credentialName: 'Google Sheets',
							credentialType: 'googleSheetsOAuth2Api',
							credentialStatus: 'configured',
						},
					],
				}),
			);
			await vi.advanceTimersByTimeAsync(2000);
			await authorizePromise;

			expect(credentials.value[0].isConnecting).toBe(false);

			vi.useRealTimers();
			vi.unstubAllGlobals();
		});

		it('should stop waiting at the flow timeout if never configured', async () => {
			vi.useFakeTimers();

			const workflowId = ref<string | null>('wf-1');
			const { credentials, authorize } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			mockAuthorizeDynamicCredential.mockResolvedValue('https://accounts.google.com/oauth');
			const mockPopup = { closed: false, close: vi.fn(), location: { href: '' } };
			vi.stubGlobal(
				'open',
				vi.fn(() => mockPopup),
			);

			const authorizePromise = authorize('cred-1');

			// Popup closes
			mockPopup.closed = true;

			// All verifications return missing — never becomes configured
			mockFetchWorkflowExecutionStatus.mockResolvedValue(createExecutionStatus());

			// Advance past the overall flow timeout
			await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 500);
			await authorizePromise;

			// Should have stopped and set isConnecting to false
			expect(credentials.value[0].credentialStatus).toBe('missing');
			expect(credentials.value[0].isConnecting).toBe(false);
			expect(mockPopup.close).toHaveBeenCalledOnce();

			vi.useRealTimers();
			vi.unstubAllGlobals();
		});
	});

	describe('authorize', () => {
		let mockPopup: { closed: boolean; close: ReturnType<typeof vi.fn>; location: { href: string } };

		beforeEach(() => {
			mockPopup = { closed: false, close: vi.fn(), location: { href: '' } };
			vi.stubGlobal('open', vi.fn().mockReturnValue(mockPopup));
		});

		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it.each([
			{ browser: 'desktop', requiresUserActivation: false },
			{ browser: 'mobile', requiresUserActivation: true },
		])(
			'should connect Gmail on $browser when the authorization URL arrives after the click',
			async ({ requiresUserActivation }) => {
				const gmailCredential = {
					credentialId: 'cred-gmail',
					credentialName: 'Gmail',
					credentialType: 'gmailOAuth2',
					credentialStatus: 'missing',
					authorizationUrl:
						'https://n8n.example.com/rest/credentials/cred-gmail/authorize?resolverId=resolver-gmail',
				} satisfies NonNullable<WorkflowExecutionStatus['credentials']>[number];
				mockFetchWorkflowExecutionStatus.mockResolvedValue(
					createExecutionStatus({ credentials: [gmailCredential] }),
				);
				const { credentials, authorize } = useDynamicCredentialsStatus(ref('wf-1'));
				await nextTick();
				expect(credentials.value).toHaveLength(1);

				const authorizationUrl = createDeferredPromise<string>();
				const oauthUrl = 'https://accounts.google.com/o/oauth2/v2/auth';
				mockAuthorizeDynamicCredential.mockReturnValueOnce(authorizationUrl.promise);
				const mockPopup = { closed: false, close: vi.fn(), location: { href: '' } };
				let hasUserActivation = true;
				const mockOpen = vi.fn((url: string) => {
					// Mobile browsers block window.open once the click's user activation ends.
					if (requiresUserActivation && !hasUserActivation) return null;
					mockPopup.location.href = url;
					return mockPopup;
				});
				vi.stubGlobal('open', mockOpen);

				vi.useFakeTimers();
				try {
					const authorizePromise = authorize('cred-gmail');
					hasUserActivation = false;
					authorizationUrl.resolve(oauthUrl);
					await vi.advanceTimersByTimeAsync(0);

					mockFetchWorkflowExecutionStatus.mockResolvedValue(
						createExecutionStatus({
							credentials: [{ ...gmailCredential, credentialStatus: 'configured' }],
							readyToExecute: true,
						}),
					);
					window.dispatchEvent(
						new MessageEvent('message', { origin: window.location.origin, data: 'success' }),
					);
					await authorizePromise;

					expect(mockAuthorizeDynamicCredential).toHaveBeenCalledWith(
						{ baseUrl: '/rest' },
						'cred-gmail',
						'resolver-gmail',
					);
					expect(mockOpen).toHaveBeenCalledOnce();
					expect(credentials.value[0].error).toBeNull();
					expect(mockPopup.location.href).toBe(oauthUrl);
					expect(credentials.value[0].credentialStatus).toBe('configured');
					expect(credentials.value[0].isConnecting).toBe(false);
					expect(mockPopup.close).toHaveBeenCalledOnce();
				} finally {
					vi.useRealTimers();
					vi.unstubAllGlobals();
				}
			},
		);

		it('should reject invalid URL protocols', async () => {
			mockAuthorizeDynamicCredential.mockResolvedValue('javascript:alert(1)');

			const workflowId = ref<string | null>('wf-1');
			const { credentials, authorize } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			await authorize('cred-1');

			expect(credentials.value[0].error).toBe('Invalid authorization URL');
			expect(credentials.value[0].isConnecting).toBe(false);
			expect(mockPopup.location.href).toBe('');
			expect(mockPopup.close).toHaveBeenCalledOnce();
		});

		it('should open popup with valid OAuth URL', async () => {
			mockAuthorizeDynamicCredential.mockResolvedValue('https://accounts.google.com/oauth');

			const workflowId = ref<string | null>('wf-1');
			const { credentials, authorize } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			vi.useFakeTimers();
			try {
				const authorizePromise = authorize('cred-1');
				await vi.advanceTimersByTimeAsync(0);

				expect(window.open).toHaveBeenCalledExactlyOnceWith(
					'about:blank',
					'OAuth Authorization',
					expect.any(String),
				);
				expect(mockPopup.location.href).toBe('https://accounts.google.com/oauth');

				// Settle the flow: popup closes and the backend reports configured.
				mockPopup.closed = true;
				mockFetchWorkflowExecutionStatus.mockResolvedValue(
					createExecutionStatus({
						credentials: [
							{
								credentialId: 'cred-1',
								credentialName: 'Google Sheets',
								credentialType: 'googleSheetsOAuth2Api',
								credentialStatus: 'configured',
							},
						],
					}),
				);
				await vi.advanceTimersByTimeAsync(1000);
				await authorizePromise;
				expect(mockPopup.close).toHaveBeenCalledOnce();
			} finally {
				vi.useRealTimers();
				vi.unstubAllGlobals();
			}
		});

		it('should surface the categorized OAuth error message when the callback fails with an error code', async () => {
			mockAuthorizeDynamicCredential.mockResolvedValue('https://accounts.google.com/oauth');

			const workflowId = ref<string | null>('wf-1');
			const { credentials, authorize } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			vi.useFakeTimers();
			try {
				const authorizePromise = authorize('cred-1');
				await vi.advanceTimersByTimeAsync(0);

				window.dispatchEvent(
					new MessageEvent('message', {
						origin: window.location.origin,
						data: { status: 'error', errorCode: 'invalid_client' },
					}),
				);
				await authorizePromise;

				expect(credentials.value[0].error).toBe(
					"The OAuth app setup isn't valid. Check the credential settings or contact your administrator. (Error: invalid_client)",
				);
				expect(credentials.value[0].isConnecting).toBe(false);
				expect(mockPopup.close).toHaveBeenCalledOnce();
			} finally {
				vi.useRealTimers();
			}
		});

		it('should fall back to the generic failure message when the callback fails without an error code', async () => {
			mockAuthorizeDynamicCredential.mockResolvedValue('https://accounts.google.com/oauth');

			const workflowId = ref<string | null>('wf-1');
			const { credentials, authorize } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			vi.useFakeTimers();
			try {
				const authorizePromise = authorize('cred-1');
				await vi.advanceTimersByTimeAsync(0);

				window.dispatchEvent(
					new MessageEvent('message', {
						origin: window.location.origin,
						data: 'error',
					}),
				);
				await authorizePromise;

				expect(credentials.value[0].error).toBe('Account connection failed');
				expect(credentials.value[0].isConnecting).toBe(false);
			} finally {
				vi.useRealTimers();
			}
		});

		it('should keep the callback error when an in-flight popup-close verification finishes late', async () => {
			mockAuthorizeDynamicCredential.mockResolvedValue('https://accounts.google.com/oauth');

			const workflowId = ref<string | null>('wf-1');
			const { credentials, isLoading, authorize } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			vi.useFakeTimers();
			try {
				const authorizePromise = authorize('cred-1');
				await vi.advanceTimersByTimeAsync(0);

				// Start a slow popup-close verification refresh.
				const lateVerificationFetch = createDeferredPromise<WorkflowExecutionStatus>();
				mockFetchWorkflowExecutionStatus.mockReturnValueOnce(lateVerificationFetch.promise);
				mockPopup.closed = true;
				await vi.advanceTimersByTimeAsync(500);

				// Callback error arrives while the verification refresh is still in flight;
				// the post-error refresh finishes first.
				mockFetchWorkflowExecutionStatus.mockResolvedValueOnce(createExecutionStatus());
				window.dispatchEvent(
					new MessageEvent('message', {
						origin: window.location.origin,
						data: { status: 'error', errorCode: 'invalid_client' },
					}),
				);
				await authorizePromise;

				const expectedError =
					"The OAuth app setup isn't valid. Check the credential settings or contact your administrator. (Error: invalid_client)";
				expect(credentials.value[0].error).toBe(expectedError);
				expect(credentials.value[0].isConnecting).toBe(false);
				expect(isLoading.value).toBe(false);

				// Resolving the stale verification request must not overwrite the published error.
				lateVerificationFetch.resolve(createExecutionStatus());
				await Promise.resolve();
				await nextTick();

				expect(credentials.value[0].error).toBe(expectedError);
				expect(credentials.value[0].isConnecting).toBe(false);
				expect(isLoading.value).toBe(false);
			} finally {
				vi.useRealTimers();
			}
		});

		it('should ignore a stale popup-close verification rejection after publishing the callback error', async () => {
			mockAuthorizeDynamicCredential.mockResolvedValue('https://accounts.google.com/oauth');

			const workflowId = ref<string | null>('wf-1');
			const { credentials, authorize } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			vi.useFakeTimers();
			try {
				const authorizePromise = authorize('cred-1');
				await vi.advanceTimersByTimeAsync(0);

				const lateVerificationFetch = createDeferredPromise<WorkflowExecutionStatus>();
				mockFetchWorkflowExecutionStatus.mockReturnValueOnce(lateVerificationFetch.promise);
				mockPopup.closed = true;
				await vi.advanceTimersByTimeAsync(500);

				mockFetchWorkflowExecutionStatus.mockResolvedValueOnce(createExecutionStatus());
				window.dispatchEvent(
					new MessageEvent('message', {
						origin: window.location.origin,
						data: { status: 'error', errorCode: 'invalid_client' },
					}),
				);
				await authorizePromise;

				lateVerificationFetch.reject(new Error('Network timeout'));
				await Promise.resolve();
				await nextTick();

				expect(credentials.value).toHaveLength(2);
				expect(credentials.value[0].error).toBe(
					"The OAuth app setup isn't valid. Check the credential settings or contact your administrator. (Error: invalid_client)",
				);
			} finally {
				vi.useRealTimers();
			}
		});

		it('should set error when authorize API fails', async () => {
			mockAuthorizeDynamicCredential.mockRejectedValue(new Error('Server error'));

			const workflowId = ref<string | null>('wf-1');
			const { credentials, authorize } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			await authorize('cred-1');

			expect(credentials.value[0].error).toBe('Failed to start authorization');
			expect(credentials.value[0].isConnecting).toBe(false);
			expect(mockPopup.close).toHaveBeenCalledOnce();
		});

		it('should skip the authorization request when the popup is blocked', async () => {
			vi.mocked(window.open).mockReturnValue(null);
			const { credentials, authorize } = useDynamicCredentialsStatus(ref('wf-1'));
			await nextTick();

			await authorize('cred-1');

			expect(mockAuthorizeDynamicCredential).not.toHaveBeenCalled();
			expect(credentials.value[0].error).toBe('Failed to start authorization');
			expect(credentials.value[0].isConnecting).toBe(false);
		});

		it('should do nothing for unknown credentialId', async () => {
			const workflowId = ref<string | null>('wf-1');
			const { authorize } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(mockFetchWorkflowExecutionStatus).toHaveBeenCalled();
			});

			await authorize('unknown-id');
			expect(mockAuthorizeDynamicCredential).not.toHaveBeenCalled();
		});
	});

	describe('revoke', () => {
		it('should call revoke API and re-fetch status', async () => {
			mockRevokeDynamicCredential.mockResolvedValue(undefined);

			const workflowId = ref<string | null>('wf-1');
			const { credentials, revoke } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			mockFetchWorkflowExecutionStatus.mockClear();
			await revoke('cred-2');

			expect(mockRevokeDynamicCredential).toHaveBeenCalledWith(
				{ baseUrl: '/rest' },
				'cred-2',
				'resolver-2',
			);
			expect(mockFetchWorkflowExecutionStatus).toHaveBeenCalled();
		});

		it('should set error when revoke fails', async () => {
			mockRevokeDynamicCredential.mockRejectedValue(new Error('Server error'));

			const workflowId = ref<string | null>('wf-1');
			const { credentials, revoke } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(credentials.value).toHaveLength(2);
			});

			await revoke('cred-2');

			expect(credentials.value[1].error).toBe('Failed to disconnect credential');
			expect(credentials.value[1].isConnecting).toBe(false);
		});

		it('should do nothing for unknown credentialId', async () => {
			const workflowId = ref<string | null>('wf-1');
			const { revoke } = useDynamicCredentialsStatus(workflowId);

			await vi.waitFor(() => {
				expect(mockFetchWorkflowExecutionStatus).toHaveBeenCalled();
			});

			await revoke('unknown-id');
			expect(mockRevokeDynamicCredential).not.toHaveBeenCalled();
		});
	});
});

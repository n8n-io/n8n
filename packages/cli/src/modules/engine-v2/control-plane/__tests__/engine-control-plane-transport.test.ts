import type { HttpRequestClient, HttpRequestClientOptions } from '@n8n/backend-network';
import type { EngineConfig } from '@n8n/config';
import { InvalidActionTokenError, verifyActionToken } from '@n8n/engine';
import { mock } from 'vitest-mock-extended';

import { EngineCredentialsClient } from '../../credentials/engine-credentials-client';
import { EngineWorkflowResolveClient } from '../../workflow-resolve/engine-workflow-resolve-client';
import { EngineControlPlaneTransport } from '../engine-control-plane-transport';
import type { EngineMtls } from '../../engine-mtls';

const authSecret = 'a'.repeat(32);

describe('EngineControlPlaneTransport', () => {
	let http: HttpRequestClient;
	let clientOptions: HttpRequestClientOptions | undefined;

	let engineConfig: EngineConfig;

	/** Rebuilds the transport so each test can vary the config. */
	const newTransport = (overrides: Partial<EngineConfig> = {}) => {
		http = mock<HttpRequestClient>();
		const mtls = mock<EngineMtls>({
			requests: vi.fn((options?: HttpRequestClientOptions) => {
				clientOptions = options;
				return http;
			}),
		});
		engineConfig = mock<EngineConfig>({
			controlPlaneBaseUrl: '',
			authSecret,
			controlPlanePort: 3001,
			...overrides,
		});

		return new EngineControlPlaneTransport(engineConfig, mtls);
	};

	/** Resolves the authorization header the way the HTTP client does per request. */
	const mintedToken = () => {
		const headers = clientOptions?.headers;
		const resolved = typeof headers === 'function' ? headers() : headers;
		const authorization = resolved?.authorization ?? '';

		expect(authorization).toMatch(/^Bearer .+/);

		return authorization.replace('Bearer ', '');
	};

	describe('forScope', () => {
		it('dials the control plane server on the loopback, not n8n main', () => {
			newTransport().forScope('credentials:read');

			expect(clientOptions?.baseURL).toBe('http://127.0.0.1:3001');
		});

		it('dials the configured base URL when the control plane answers elsewhere', () => {
			newTransport({ controlPlaneBaseUrl: 'https://cp.internal:8443' }).forScope(
				'credentials:read',
			);

			expect(clientOptions?.baseURL).toBe('https://cp.internal:8443');
		});

		it('opts out of SSRF protection for the n8n-controlled host', () => {
			newTransport().forScope('credentials:read');

			expect(clientOptions?.useDefaultSsrfPolicy).toBe('unsafe');
		});

		it('sets no client timeout, so the caller owns the deadline', () => {
			newTransport().forScope('credentials:read');

			expect(clientOptions?.timeout).toBeUndefined();
		});

		it('mints a fresh token per request', () => {
			newTransport().forScope('credentials:read');

			expect(typeof clientOptions?.headers).toBe('function');
		});

		it('mints a token with the requested scope', () => {
			newTransport().forScope('credentials:read');

			expect(() => verifyActionToken(authSecret, mintedToken(), 'credentials:read')).not.toThrow();
		});

		it('signs the token with the configured secret', () => {
			newTransport().forScope('credentials:read');
			const token = mintedToken();

			expect(() => verifyActionToken('b'.repeat(32), token, 'credentials:read')).toThrow(
				InvalidActionTokenError,
			);
		});

		it('reads the secret at request time, after the module generated it', () => {
			newTransport({ authSecret: '' }).forScope('credentials:read');

			engineConfig.authSecret = authSecret;

			expect(() => verifyActionToken(authSecret, mintedToken(), 'credentials:read')).not.toThrow();
		});

		it('sends binding headers and binds the minted token when ActionTokenBinding is provided', () => {
			newTransport().forScope('credentials:read', {
				executionId: 'exec-1',
				projectId: 'proj-1',
			});

			const headers = clientOptions?.headers;
			const resolved = typeof headers === 'function' ? headers() : headers;
			expect(resolved?.['x-n8n-execution-id']).toBe('exec-1');
			expect(resolved?.['x-n8n-project-id']).toBe('proj-1');
			expect(() =>
				verifyActionToken(authSecret, mintedToken(), 'credentials:read', {
					executionId: 'exec-1',
					projectId: 'proj-1',
				}),
			).not.toThrow();
		});

		it('production EngineCredentialsClient and EngineWorkflowResolveClient mint bound tokens that reject cross-execution replay', async () => {
			const transport = newTransport();
			vi.mocked(http.request).mockResolvedValueOnce({
				statusCode: 200,
				body: { data: { token: 'ok' } },
			} as never);

			const credsClient = new EngineCredentialsClient(transport);
			await credsClient.resolve(
				{
					credential: { id: 'cred-1', name: 'Stripe', type: 'stripeApi' },
					execution: { executionId: 'exec-prod-1', workflowId: 'wf-1', mode: 'webhook' },
					context: { userId: 'u-1', projectId: 'proj-prod-1' },
					consumer: { nodeType: 'n8n-nodes-base.httpRequest' },
				},
				new AbortController().signal,
			);

			const credToken = mintedToken();
			expect(() =>
				verifyActionToken(authSecret, credToken, 'credentials:read', {
					executionId: 'exec-prod-1',
					projectId: 'proj-prod-1',
				}),
			).not.toThrow();
			expect(() =>
				verifyActionToken(authSecret, credToken, 'credentials:read', {
					executionId: 'exec-other',
					projectId: 'proj-prod-1',
				}),
			).toThrow(InvalidActionTokenError);
			expect(() =>
				verifyActionToken(authSecret, credToken, 'credentials:read', {
					executionId: 'exec-prod-1',
					projectId: 'proj-other',
				}),
			).toThrow(InvalidActionTokenError);

			vi.mocked(http.request).mockResolvedValueOnce({
				statusCode: 403,
				body: { message: 'denied' },
			} as never);

			const wfClient = new EngineWorkflowResolveClient(transport);
			await expect(
				wfClient.resolve(
					{
						kind: 'sub-workflow',
						workflowId: 'wf-child',
						executionId: '00000000-0000-4000-8000-000000000001',
						parent: {
							executionId: '00000000-0000-4000-8000-000000000000',
							workflowId: 'wf-parent',
							mode: 'webhook',
							node: {
								id: 'n1',
								name: 'Execute Workflow',
								type: 'n8n-nodes-base.executeWorkflow',
								typeVersion: 1,
							},
						},
						context: { userId: 'u-1', projectId: 'proj-wf-1' },
						items: [],
					},
					new AbortController().signal,
				),
			).rejects.toThrow();

			const wfToken = mintedToken();
			expect(() =>
				verifyActionToken(authSecret, wfToken, 'workflows:resolve', {
					executionId: '00000000-0000-4000-8000-000000000001',
					projectId: 'proj-wf-1',
				}),
			).not.toThrow();
			expect(() =>
				verifyActionToken(authSecret, wfToken, 'workflows:resolve', {
					executionId: '00000000-0000-4000-8000-000000000099',
					projectId: 'proj-wf-1',
				}),
			).toThrow(InvalidActionTokenError);
		});
	});
});

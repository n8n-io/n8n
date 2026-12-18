import type { HttpRequestClient, HttpRequestClientOptions } from '@n8n/backend-network';
import type { EngineConfig } from '@n8n/config';
import { mintApprovalCallback, SharedSecretIdentityVerifier } from '@n8n/engine';
import type { StartExecutionRequest } from '@n8n/engine';
import type { InstanceSettings } from 'n8n-core';
import { OperationalError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { ExecutionIdV2 } from '@/executions/execution-id';
import {
	EngineDidNotAdmitError,
	EngineRejectedWorkflowError,
	isStartRefusedBeforeSave,
} from '@/services/engine-data-plane-proxy.service';

import { EngineDataPlaneClient } from '../engine-data-plane-client';
import type { EngineMtls } from '../engine-mtls';

const authSecret = 'a'.repeat(32);
const EXECUTION_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa' as ExecutionIdV2;

describe('EngineDataPlaneClient', () => {
	const request: StartExecutionRequest = {
		workflowId: 'wf-1',
		graph: { nodes: [], edges: [] },
		workflow: {},
		executionId: EXECUTION_ID,
		callerContext: { hostMode: 'trigger' },
	};

	let http: HttpRequestClient;
	let clientOptions: HttpRequestClientOptions | undefined;
	let client: EngineDataPlaneClient;

	const respondWith = (statusCode: number, body: unknown) => {
		vi.mocked(http.request).mockResolvedValue({ statusCode, body, headers: {} });
	};

	/** Returns the error `startExecution` threw, so tests can assert its class too. */
	const startExecutionError = async (): Promise<unknown> =>
		await client.startExecution(request).then(
			() => expect.unreachable('startExecution should have rejected'),
			(error: unknown) => error,
		);

	/** Rebuilds the client so each test can vary the engine config. */
	const newClient = (config: Partial<EngineConfig> = {}) => {
		http = mock<HttpRequestClient>();
		const mtls = mock<EngineMtls>({
			requests: vi.fn((options?: HttpRequestClientOptions) => {
				clientOptions = options;
				return http;
			}),
		});

		return new EngineDataPlaneClient(
			mock<EngineConfig>({ port: 3000, host: '0.0.0.0', baseUrl: '', authSecret, ...config }),
			mock<InstanceSettings>({ instanceId: 'instance-1' }),
			mtls,
		);
	};

	beforeEach(() => {
		client = newClient();
	});

	it('posts search filters without following redirects', async () => {
		const body = { workflowIds: ['wf'], hostMode: 'webhook', includeTotal: true, limit: 20 };
		const result = { items: [], hasMore: false, total: 0 };
		respondWith(200, result);
		await expect(client.searchExecutions(body)).resolves.toEqual(result);
		expect(http.request).toHaveBeenCalledWith(
			expect.objectContaining({
				url: '/api/workflow-executions/search',
				method: 'POST',
				body,
				disableFollowRedirect: true,
			}),
		);
	});

	it('propagates search failures', async () => {
		respondWith(503, {});
		await expect(client.searchExecutions({ workflowIds: 'all', limit: 20 })).rejects.toThrow(
			OperationalError,
		);
	});

	describe('startExecution', () => {
		it('posts the request to the engine and returns the execution id', async () => {
			respondWith(201, { executionId: 'exec-1' });

			await expect(client.startExecution(request)).resolves.toEqual({ executionId: 'exec-1' });

			expect(http.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: '/api/workflow-executions',
					method: 'POST',
					body: request,
				}),
			);
		});

		it('does not follow redirects, so the identity token reaches only the configured host', async () => {
			respondWith(201, { executionId: 'exec-1' });

			await client.startExecution(request);

			expect(http.request).toHaveBeenCalledWith(
				expect.objectContaining({ disableFollowRedirect: true }),
			);
		});

		it('dials the loopback, not the bind host', () => {
			expect(clientOptions?.baseURL).toBe('http://127.0.0.1:3000');
		});

		it('dials the configured base URL when the engine answers elsewhere', () => {
			newClient({ host: '10.0.0.5', baseUrl: 'http://10.0.0.5:3000' });

			expect(clientOptions?.baseURL).toBe('http://10.0.0.5:3000');
		});

		it('keeps the configured base URL even for a remote engine', () => {
			newClient({ baseUrl: 'https://engine.internal:8443' });

			expect(clientOptions?.baseURL).toBe('https://engine.internal:8443');
		});

		it('opts out of SSRF protection for the n8n-controlled engine host', () => {
			expect(clientOptions?.useDefaultSsrfPolicy).toBe('unsafe');
		});

		it('sends an identity token the engine accepts, proving the caller is the instance id', () => {
			const headers = clientOptions?.headers;
			const resolved = typeof headers === 'function' ? headers() : headers;
			const authorization = resolved?.authorization ?? '';

			expect(authorization).toMatch(/^Bearer .+/);

			const token = authorization.replace('Bearer ', '');
			const verifier = new SharedSecretIdentityVerifier(authSecret);

			expect(verifier.verify(token)).toEqual({ cpId: 'instance-1', tenantId: 'instance-1' });
		});

		it.each([
			{
				case: 'a rejected graph',
				statusCode: 400,
				body: { error: 'invalid_graph', reason: 'cycle detected' },
				errorClass: EngineRejectedWorkflowError,
				refusedBeforeSave: true,
				message: 'Engine rejected the workflow: cycle detected',
			},
			{
				case: 'a refused admission',
				statusCode: 429,
				body: { error: 'admittance_rejected', reason: 'at capacity' },
				errorClass: EngineDidNotAdmitError,
				refusedBeforeSave: true,
				message: 'Engine did not admit the execution: at capacity',
			},
			{
				case: 'an unsupported workflow',
				statusCode: 501,
				body: { error: 'unimplemented', reason: 'wait steps' },
				errorClass: EngineRejectedWorkflowError,
				refusedBeforeSave: true,
				message: 'Engine does not support this workflow yet: wait steps',
			},
			{
				case: 'an error code with no reason',
				statusCode: 400,
				body: { error: 'invalid_request' },
				errorClass: EngineRejectedWorkflowError,
				refusedBeforeSave: true,
				message: 'Engine rejected the workflow: invalid_request',
			},
			{
				case: 'an unexpected engine failure',
				statusCode: 500,
				body: { error: 'boom' },
				errorClass: OperationalError,
				refusedBeforeSave: false,
				message: 'Engine responded with 500: boom',
			},
			{
				case: 'a redirect the client refused to follow',
				statusCode: 302,
				body: '',
				errorClass: OperationalError,
				refusedBeforeSave: false,
				message: 'Engine responded with 302',
			},
			{
				case: 'a body that is not the engine error shape',
				statusCode: 502,
				body: '<html>bad gateway</html>',
				errorClass: OperationalError,
				refusedBeforeSave: false,
				message: 'Engine responded with 502',
			},
		])(
			'maps $case to $errorClass.name',
			async ({ statusCode, body, errorClass, refusedBeforeSave, message }) => {
				respondWith(statusCode, body);

				const error = await startExecutionError();

				expect(error).toBeInstanceOf(errorClass);
				expect(error).toHaveProperty('message', message);
				// The dispatcher deletes the trigger files only when no execution was saved.
				expect(isStartRefusedBeforeSave(error)).toBe(refusedBeforeSave);
			},
		);
	});

	describe('getExecution', () => {
		it('reads the execution from the engine', async () => {
			const snapshot = { id: EXECUTION_ID, workflowId: 'wf-1', status: 'completed' };
			respondWith(200, snapshot);

			await expect(client.getExecution(EXECUTION_ID)).resolves.toEqual(snapshot);

			expect(http.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: `/api/workflow-executions/${EXECUTION_ID}`,
					method: 'GET',
					qs: undefined,
					disableFollowRedirect: true,
				}),
			);
		});

		it('asks for the steps on the same request, so a read is one round trip', async () => {
			const snapshot = { id: EXECUTION_ID, workflowId: 'wf-1', steps: [] };
			respondWith(200, snapshot);

			await expect(client.getExecution(EXECUTION_ID, { includeSteps: true })).resolves.toEqual(
				snapshot,
			);

			expect(http.request).toHaveBeenCalledWith(
				expect.objectContaining({ qs: { includeSteps: 'true' } }),
			);
		});

		it('returns undefined for an execution the engine does not have', async () => {
			respondWith(404, { error: 'not_found' });

			await expect(client.getExecution(EXECUTION_ID)).resolves.toBeUndefined();
		});

		it('throws on any other engine failure', async () => {
			respondWith(500, { error: 'internal' });

			await expect(client.getExecution(EXECUTION_ID)).rejects.toThrow(OperationalError);
		});
	});

	describe('getExecutionProgress', () => {
		it('reads the progress of the execution', async () => {
			const snapshot = { id: EXECUTION_ID, workflowId: 'wf-1', status: 'running', steps: [] };
			respondWith(200, snapshot);

			await expect(client.getExecutionProgress(EXECUTION_ID)).resolves.toEqual(snapshot);

			expect(http.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: `/api/workflow-executions/${EXECUTION_ID}/progress`,
					method: 'GET',
					json: true,
					returnFullResponse: true,
					ignoreHttpStatusErrors: true,
					disableFollowRedirect: true,
				}),
			);
		});

		it('returns undefined for an execution the engine does not have', async () => {
			respondWith(404, { error: 'not_found' });

			await expect(client.getExecutionProgress(EXECUTION_ID)).resolves.toBeUndefined();
		});

		it('throws on any other engine failure', async () => {
			respondWith(500, { error: 'internal' });

			await expect(client.getExecutionProgress(EXECUTION_ID)).rejects.toThrow(OperationalError);
		});

		it('throws on a redirect, which it does not follow', async () => {
			respondWith(300, {});

			await expect(client.getExecutionProgress(EXECUTION_ID)).rejects.toThrow(OperationalError);
		});
	});

	describe('getStep', () => {
		const STEP_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfb';

		it('reads one step of the execution from the engine', async () => {
			const step = { id: STEP_ID, nodeId: 'agent', status: 'completed' };
			respondWith(200, step);

			await expect(client.getStep(EXECUTION_ID, STEP_ID)).resolves.toEqual(step);

			expect(http.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: `/api/workflow-executions/${EXECUTION_ID}/steps/${STEP_ID}`,
					method: 'GET',
					json: true,
					returnFullResponse: true,
					ignoreHttpStatusErrors: true,
					disableFollowRedirect: true,
				}),
			);
		});

		it('encodes the step id in the path', async () => {
			respondWith(200, {});

			await client.getStep(EXECUTION_ID, 'a/b');

			expect(http.request).toHaveBeenCalledWith(
				expect.objectContaining({ url: `/api/workflow-executions/${EXECUTION_ID}/steps/a%2Fb` }),
			);
		});

		it('returns undefined for a step the execution does not have', async () => {
			respondWith(404, { error: 'not_found' });

			await expect(client.getStep(EXECUTION_ID, STEP_ID)).resolves.toBeUndefined();
		});

		it('throws on any other engine failure', async () => {
			respondWith(500, { error: 'internal' });

			await expect(client.getStep(EXECUTION_ID, STEP_ID)).rejects.toThrow(OperationalError);
		});
	});

	describe('getStepJournal', () => {
		const STEP_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfb';
		const entries = [
			{
				id: 'entry-1',
				stepId: STEP_ID,
				attempt: 1,
				round: 2,
				payload: { call: 1 },
				createdAt: '2026-12-18T10:00:00.000Z',
			},
		];

		it('reads the entries of one attempt and round, with the numbers as query strings', async () => {
			respondWith(200, { entries });

			await expect(
				client.getStepJournal(EXECUTION_ID, STEP_ID, { attempt: 1, round: 2 }),
			).resolves.toEqual(entries);

			expect(http.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: `/api/workflow-executions/${EXECUTION_ID}/steps/${STEP_ID}/journal`,
					method: 'GET',
					qs: { attempt: '1', round: '2' },
					json: true,
					returnFullResponse: true,
					ignoreHttpStatusErrors: true,
					disableFollowRedirect: true,
				}),
			);
		});

		it('asks for all rounds of the attempt when the filter has no round', async () => {
			respondWith(200, { entries: [] });

			await expect(client.getStepJournal(EXECUTION_ID, STEP_ID, { attempt: 3 })).resolves.toEqual(
				[],
			);

			expect(http.request).toHaveBeenCalledWith(expect.objectContaining({ qs: { attempt: '3' } }));
		});

		it('throws on an engine failure, a 404 included', async () => {
			respondWith(404, { error: 'not_found' });

			await expect(client.getStepJournal(EXECUTION_ID, STEP_ID, { attempt: 1 })).rejects.toThrow(
				OperationalError,
			);
		});
	});

	describe('findLatestExecution', () => {
		const filter = { workflowIds: ['wf-1'], status: ['completed' as const] };

		it('posts the filter and returns the newest execution with its steps', async () => {
			const snapshot = { id: EXECUTION_ID, workflowId: 'wf-1', status: 'completed', steps: [] };
			respondWith(200, snapshot);

			await expect(client.findLatestExecution(filter)).resolves.toEqual(snapshot);

			expect(http.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: '/api/workflow-executions/search/latest',
					method: 'POST',
					body: filter,
					disableFollowRedirect: true,
				}),
			);
		});

		it('returns undefined when no execution matches', async () => {
			respondWith(404, { error: 'not_found' });

			await expect(client.findLatestExecution(filter)).resolves.toBeUndefined();
		});

		it('throws on any other engine failure', async () => {
			respondWith(500, { error: 'internal' });

			await expect(client.findLatestExecution(filter)).rejects.toThrow(OperationalError);
		});
	});

	describe('cancelExecution', () => {
		it('reports a cancelled execution', async () => {
			respondWith(200, {
				executionId: EXECUTION_ID,
				status: 'cancelled',
				finishedAt: '2026-10-02T09:00:00.000Z',
			});

			await expect(client.cancelExecution(EXECUTION_ID)).resolves.toEqual({
				cancelled: true,
				finishedAt: new Date('2026-10-02T09:00:00.000Z'),
			});

			expect(http.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: `/api/workflow-executions/${EXECUTION_ID}/cancel`,
					method: 'POST',
					disableFollowRedirect: true,
				}),
			);
		});

		it('reports the status of an execution that had already ended', async () => {
			respondWith(409, {
				error: 'not_cancellable',
				reason: 'The execution has already completed',
				details: { status: 'completed' },
			});

			await expect(client.cancelExecution(EXECUTION_ID)).resolves.toEqual({
				cancelled: false,
				status: 'completed',
			});
		});

		it.each([
			['no details', { error: 'not_cancellable' }],
			['no status', { error: 'not_cancellable', details: {} }],
			['an unknown status', { error: 'not_cancellable', details: { status: 'paused' } }],
		])('throws on a refusal that names %s', async (_case, body) => {
			respondWith(409, body);

			await expect(client.cancelExecution(EXECUTION_ID)).rejects.toThrow(OperationalError);
		});

		it('returns undefined for an execution the engine does not have', async () => {
			respondWith(404, { error: 'not_found' });

			await expect(client.cancelExecution(EXECUTION_ID)).resolves.toBeUndefined();
		});

		it('throws on any other engine failure', async () => {
			respondWith(500, { error: 'internal' });

			await expect(client.cancelExecution(EXECUTION_ID)).rejects.toThrow(OperationalError);
		});
	});

	describe('resume requests', () => {
		it('reads the step id of an approval callback, and nothing from another reference', () => {
			const stepId = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfb';

			expect(client.readApprovalCallback(mintApprovalCallback('secret', stepId, 'a'))).toBe(stepId);
			expect(client.readApprovalCallback('nhitl1|e1|a|mac')).toBeUndefined();
		});

		it("posts `locateResume` to the engine's locate route", async () => {
			const value = {
				execution: { id: EXECUTION_ID },
				target: { stepId: 'step-1', nodeId: 'wait' },
			};
			respondWith(200, value);

			await expect(client.locateResume({ id: EXECUTION_ID, token: 't' })).resolves.toEqual({
				ok: true,
				value,
			});
			expect(http.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: '/api/resume-requests/locate',
					method: 'POST',
					body: { id: EXECUTION_ID, token: 't' },
					returnFullResponse: true,
					ignoreHttpStatusErrors: true,
					disableFollowRedirect: true,
				}),
			);
		});

		it("posts `resolveStep` to the step's resolve route", async () => {
			respondWith(200, { executionId: EXECUTION_ID, stepId: 'step-1' });

			await expect(client.resolveStep('step-1', { token: 't', outputs: [[]] })).resolves.toEqual({
				ok: true,
				value: { executionId: EXECUTION_ID, stepId: 'step-1' },
			});
			expect(http.request).toHaveBeenCalledWith(
				expect.objectContaining({
					url: '/api/step-executions/step-1/resolve',
					body: { token: 't', outputs: [[]] },
				}),
			);
		});

		it.each([
			[401, 'invalid_token'],
			[404, 'not_found'],
			[409, 'not_waiting'],
			[501, 'unimplemented'],
		])("relays a %s refusal with the engine's reason", async (status, error) => {
			respondWith(status, { error });

			await expect(client.locateResume({ id: EXECUTION_ID, token: 't' })).resolves.toEqual({
				ok: false,
				status,
				error,
			});
		});

		it('relays a 300 without a reason as an engine error', async () => {
			respondWith(300, {});

			await expect(client.locateResume({ id: EXECUTION_ID, token: 't' })).resolves.toEqual({
				ok: false,
				status: 300,
				error: 'engine_error',
			});
		});

		it("throws on a 401 for this plane's own identity, which is a failure and not a refusal", async () => {
			respondWith(401, { error: 'unauthenticated' });

			await expect(client.locateResume({ id: EXECUTION_ID, token: 't' })).rejects.toThrow(
				'Engine responded with 401',
			);
		});

		it('throws on a 500, which is a failure and not a refusal', async () => {
			respondWith(500, { error: 'internal' });

			await expect(client.resolveStep('step-1', { token: 't', outputs: [[]] })).rejects.toThrow(
				'Engine responded with 500',
			);
		});
	});
});

import { node, trigger, workflow } from '@n8n/workflow-sdk';
import flatted from 'flatted';
import type { ProxyServer } from 'n8n-containers/services/proxy';
import type { INode, IWorkflowBase } from 'n8n-workflow';
import { nanoid } from 'nanoid';

import { test, expect } from '../../../fixtures/base';
import type { ApiHelpers } from '../../../services/api-helper';

const TRIGGER_NAME = 'When clicking ‘Execute workflow’';
const SUBJECT_NAME = 'Subject';
const WAIT_BETWEEN_TRIES_MS = 1000;
/** The shortest wait. Both engines read 0 as "not set", and wait 1000 ms. */
const SHORTEST_WAIT_MS = 1;

type Run = {
	executionStatus?: string;
	executionTime: number;
	error?: { message: string };
	data?: { main: Array<Array<{ json: Record<string, unknown> }>> };
};

/** The node settings of the node under test, as the editor writes them. */
type NodeSettings = Pick<
	INode,
	'retryOnFail' | 'maxTries' | 'waitBetweenTries' | 'onError' | 'continueOnFail'
>;

/** A manual trigger, then the node under test with the given node settings. */
function workflowWith(subject: ReturnType<typeof node>, settings: NodeSettings): IWorkflowBase {
	const manualTrigger = trigger({
		type: 'n8n-nodes-base.manualTrigger',
		version: 1,
		config: { name: TRIGGER_NAME, parameters: {} },
	});

	const json = workflow(nanoid(), `Retry On Fail ${nanoid()}`)
		.add(manualTrigger.to(subject))
		.toJSON() as IWorkflowBase;
	json.nodes = json.nodes.map((n) => (n.name === SUBJECT_NAME ? { ...n, ...settings } : n));
	return json;
}

function flakyRequestWorkflow(path: string, settings: NodeSettings): IWorkflowBase {
	const request = node({
		type: 'n8n-nodes-base.httpRequest',
		version: 4.2,
		config: {
			name: SUBJECT_NAME,
			parameters: { method: 'GET', url: `http://e2e-retry-test.local${path}`, options: {} },
		},
	});
	return workflowWith(request, settings);
}

/**
 * The HTTP Request node handles continue-on-failure for each item itself, so
 * it never throws then. This node always throws, so the engine decides.
 */
function alwaysThrowsWorkflow(settings: NodeSettings): IWorkflowBase {
	const stop = node({
		type: 'n8n-nodes-base.stopAndError',
		version: 1,
		config: {
			name: SUBJECT_NAME,
			parameters: { errorType: 'errorMessage', errorMessage: 'still down' },
		},
	});
	return workflowWith(stop, settings);
}

async function respond(
	proxy: ProxyServer,
	path: string,
	statusCode: number,
	times: { remainingTimes?: number; unlimited?: boolean },
) {
	await proxy.createExpectation({
		httpRequest: { method: 'GET', path },
		httpResponse: {
			statusCode,
			headers: { 'Content-Type': ['application/json'] },
			body: JSON.stringify(statusCode === 200 ? { ok: true } : { error: 'unavailable' }),
		},
		times,
	});
}

async function runAndRead(api: ApiHelpers, wf: IWorkflowBase) {
	const { workflowId } = await api.workflows.createWorkflowFromDefinition(wf);
	const { executionId } = await api.workflows.runManually(workflowId, TRIGGER_NAME);
	const execution = await api.workflows.waitForExecutionById(executionId, 30_000);
	const { resultData } = flatted.parse(execution.data);
	const runs = (resultData.runData as Record<string, Run[]>)[SUBJECT_NAME];
	return { execution, runs, error: resultData.error as { message: string } | undefined };
}

test.use({ capability: 'proxy' });

test.describe(
	'Retry On Fail',
	{
		annotation: [{ type: 'owner', description: 'Core Execution' }],
	},
	() => {
		test.beforeEach(async ({ services }) => {
			await services.proxy.clearAllExpectations();
		});

		// v1 runs every try inside one run of the node, so the execution shows
		// one run, with the result of the last try only.
		test('should run the node again after a failure, and show one successful run @engine:v2', async ({
			api,
			services,
		}) => {
			const path = `/${nanoid()}`;
			await respond(services.proxy, path, 500, { remainingTimes: 1, unlimited: false });
			await respond(services.proxy, path, 200, { unlimited: true });

			const { execution, runs } = await runAndRead(
				api,
				flakyRequestWorkflow(path, {
					retryOnFail: true,
					maxTries: 3,
					waitBetweenTries: WAIT_BETWEEN_TRIES_MS,
				}),
			);

			expect(execution.status).toBe('success');
			expect(runs).toHaveLength(1);
			expect(runs[0].error).toBeUndefined();
			expect(runs[0].data?.main[0].map(({ json }) => json)).toEqual([{ ok: true }]);
			// The run spans both tries and the wait between them.
			expect(runs[0].executionTime).toBeGreaterThanOrEqual(WAIT_BETWEEN_TRIES_MS);
			expect(await services.proxy.wasRequestMade({ method: 'GET', path }, 2)).toBe(true);
		});

		test('should fail the execution with the error of the last try @engine:v2', async ({
			api,
			services,
		}) => {
			const path = `/${nanoid()}`;
			// A different error on each try, so the test can tell which one stands.
			await respond(services.proxy, path, 500, { remainingTimes: 1, unlimited: false });
			await respond(services.proxy, path, 503, { unlimited: true });

			const { execution, runs, error } = await runAndRead(
				api,
				flakyRequestWorkflow(path, {
					retryOnFail: true,
					maxTries: 2,
					waitBetweenTries: SHORTEST_WAIT_MS,
				}),
			);

			expect(execution.status).toBe('error');
			expect(runs).toHaveLength(1);
			// The 503 of the second try, not the 500 of the first.
			expect(runs[0].error?.message).toContain('Service unavailable');
			expect(error).toBeDefined();
			expect(await services.proxy.wasRequestMade({ method: 'GET', path }, 2)).toBe(true);
		});

		// A node that continues on failure for each item returns an error item
		// instead of throwing. v1 runs it again when its first item is an error.
		test('should run the node again when its first item is an error @engine:v2', async ({
			api,
			services,
		}) => {
			const path = `/${nanoid()}`;
			await respond(services.proxy, path, 500, { remainingTimes: 1, unlimited: false });
			await respond(services.proxy, path, 200, { unlimited: true });

			const { execution, runs } = await runAndRead(
				api,
				flakyRequestWorkflow(path, {
					retryOnFail: true,
					maxTries: 3,
					waitBetweenTries: SHORTEST_WAIT_MS,
					onError: 'continueRegularOutput',
				}),
			);

			expect(execution.status).toBe('success');
			expect(runs).toHaveLength(1);
			expect(runs[0].executionStatus).toBe('success');
			expect(runs[0].data?.main[0].map(({ json }) => json)).toEqual([{ ok: true }]);
			expect(await services.proxy.wasRequestMade({ method: 'GET', path }, 2)).toBe(true);
		});

		// The API answers 200 with an error field, so the node returns an error
		// item without any On Error setting. v1 tries again, then keeps the
		// output of the last try and goes on.
		test('should keep the error item of the last try and go on @engine:v2', async ({
			api,
			services,
		}) => {
			const path = `/${nanoid()}`;
			await services.proxy.createExpectation({
				httpRequest: { method: 'GET', path },
				httpResponse: {
					statusCode: 200,
					headers: { 'Content-Type': ['application/json'] },
					body: JSON.stringify({ error: 'channel_not_found' }),
				},
				times: { unlimited: true },
			});

			const { execution, runs } = await runAndRead(
				api,
				flakyRequestWorkflow(path, {
					retryOnFail: true,
					maxTries: 2,
					waitBetweenTries: SHORTEST_WAIT_MS,
				}),
			);

			expect(execution.status).toBe('success');
			expect(runs).toHaveLength(1);
			expect(runs[0].executionStatus).toBe('success');
			expect(runs[0].data?.main[0].map(({ json }) => json)).toEqual([
				{ error: 'channel_not_found' },
			]);
			expect(await services.proxy.wasRequestMade({ method: 'GET', path }, 2)).toBe(true);
		});

		test('should go on past the node after the last try when it continues on failure @engine:v2', async ({
			api,
		}) => {
			const { execution, runs, error } = await runAndRead(
				api,
				alwaysThrowsWorkflow({
					retryOnFail: true,
					maxTries: 2,
					waitBetweenTries: WAIT_BETWEEN_TRIES_MS,
					onError: 'continueRegularOutput',
				}),
			);

			expect(execution.status).toBe('success');
			expect(error).toBeUndefined();
			expect(runs).toHaveLength(1);
			// The run spans both tries and the wait between them, so the node ran again.
			expect(runs[0].executionTime).toBeGreaterThanOrEqual(WAIT_BETWEEN_TRIES_MS);
			// The node keeps its error, and passes its input through.
			expect(runs[0].executionStatus).toBe('error');
			expect(runs[0].error).toMatchObject({ message: 'still down' });
			expect(runs[0].data?.main[0]).toHaveLength(1);
		});
	},
);

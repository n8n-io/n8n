import { expect, test as base } from '@playwright/test';

import {
	below,
	chain,
	enqueuedIds,
	FILES,
	includes,
	is,
	nodes,
	signal,
	scenarioFixture,
	type ScenarioFixtures,
	waitForExit,
	waitForLog,
	webhookPath,
} from '@n8n/fault-harness';

const GRACE_S = 10;

const test = base.extend<ScenarioFixtures>({ scenario: scenarioFixture });

test(
	'worker drain: a worker does not wait on the error workflow it enqueued',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	async ({ scenario }) => {
		const { s, harness } = await scenario('worker-drain-own-error-workflow', {
			workers: 1,
			runners: 'internal',
			scale: 3,
			hooks: [
				{
					point: 'node-before-run',
					file: FILES.workflowExecute,
					target: 'WorkflowExecute.prototype',
					method: 'runNode',
					where: [{ path: 'args.1.node.name', equals: 'Pause' }],
					detail: { executionId: 'args.4.executionId' },
				},
			],
		});

		await harness.api.signIn();
		const errorWorkflowId = await harness.api.createWorkflow(
			chain('error handler', [nodes.errorTrigger(), nodes.noOp('Handled')]),
			{ activate: 'try' },
		);
		const path = webhookPath('own-error');
		await harness.api.createWorkflow(
			chain(
				'fails on purpose',
				[
					nodes.webhook(path),
					nodes.noOp('Pause'),
					nodes.stopAndError('Fail', 'failing on purpose'),
				],
				{ errorWorkflow: errorWorkflowId },
			),
		);

		const worker = harness.worker(1);
		const point = harness.hook('node-before-run', [worker]);
		await s.step('armed', async () => await point.arm());
		const hit = point.waitHit(30_000);
		const response = await s.step('webhook', async () => await harness.api.webhook(path));
		expect(response.status, `webhook response: ${response.body}`).toBe(200);
		const failingExecutionId = String((await hit).detail.executionId);
		s.mark('hit', failingExecutionId);

		const drainWaits = waitForLog([worker], `(execution IDs: ${failingExecutionId})`, 30_000);
		const sigtermAt = await signal(worker, 'SIGTERM');
		s.mark('sigterm');
		await drainWaits;
		s.mark('drain-waits');
		const enqueued = waitForLog([worker], 'Enqueued execution', 30_000);
		await s.step('released', async () => await point.release(worker));
		const { line } = await enqueued;
		const { executionId: errorExecutionId, jobId: errorJobId } = enqueuedIds(line);
		s.mark('error-workflow-enqueued', { errorExecutionId, errorJobId });

		const exit = await waitForExit(worker, (GRACE_S + 15) * 1000);
		s.mark('exited', exit);
		const failing = await harness.db.execution(failingExecutionId);
		const errorExecution = await harness.db.execution(errorExecutionId);
		const bull = await harness.redis.bull(errorJobId);
		const logs = await s.collectLogs();

		s.set({
			failingExecutionId,
			errorExecutionId,
			errorJobId,
			failing,
			errorExecution,
			bull,
			heldInProcess: /Waiting for \d+ active executions to finish\.\.\.(?! \(execution IDs)/.test(
				logs['worker-1'],
			),
			shutdownTimedOut: logs['worker-1'].includes('Shutdown timed out after'),
			exitCode: exit?.exitCode ?? null,
			exitAfterSigtermMs: exit ? exit.exitedAt - sigtermAt : null,
		});

		expect(errorExecutionId, 'error workflow enqueued').not.toBe('');
		expect.soft(failing.status, 'failing execution status').toBe('error');
		s.verify({
			after: [
				['worker exit code', exit?.exitCode, is(0)],
				['exit inside the window', s.result.exitAfterSigtermMs, below(GRACE_S * 1000)],
				['shutdown timed out', s.result.shutdownTimedOut, is(false)],
				['error workflow job waits for another worker', bull.wait, includes(errorJobId)],
				['error workflow execution status', errorExecution.status, is('new')],
			],
			before: [
				['worker waits on the error workflow it enqueued', s.result.heldInProcess, is(true)],
				['shutdown timed out', s.result.shutdownTimedOut, is(true)],
				['worker exit code', exit?.exitCode, is(1)],
			],
		});
	},
);

import { expect, test as base } from '@playwright/test';

import {
	chain,
	enqueuedIds,
	excludes,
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
	'worker drain: an error workflow enqueued during the drain stays queued',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	async ({ scenario }) => {
		const { s, harness } = await scenario('worker-drain-enqueued-error-workflow', {
			workers: 1,
			runners: 'internal',
			scale: 3,
			hooks: [
				{
					point: 'enqueue-before-add',
					file: FILES.scalingService,
					target: 'ScalingService.prototype',
					method: 'addJob',
					detail: { executionId: 'args.0.executionId', workflowId: 'args.0.workflowId' },
				},
			],
		});

		await harness.api.signIn();
		const errorWorkflowId = await harness.api.createWorkflow(
			chain('error handler', [nodes.errorTrigger(), nodes.noOp('Handled')]),
			{ activate: 'try' },
		);
		const path = webhookPath('enqueued-error');
		await harness.api.createWorkflow(
			chain(
				'throws on purpose',
				[nodes.webhook(path), nodes.code('Throw', "throw new Error('failing on purpose');")],
				{ errorWorkflow: errorWorkflowId },
			),
		);

		const worker = harness.worker(1);
		const point = harness.hook('enqueue-before-add', [worker]);
		await s.step('armed', async () => await point.arm());
		const hit = point.waitHit(30_000);
		const response = await s.step('webhook', async () => await harness.api.webhook(path));
		expect(response.status, `webhook response: ${response.body}`).toBe(200);
		const { detail } = await hit;
		s.mark('hit', detail);
		const errorExecutionId = String(detail.executionId);
		expect(String(detail.workflowId), 'paused enqueue is the error workflow').toBe(errorWorkflowId);

		const drainWaits = waitForLog([worker], `(execution IDs: ${errorExecutionId})`, 30_000);
		const sigtermAt = await signal(worker, 'SIGTERM');
		s.mark('sigterm');
		await drainWaits;
		s.mark('drain-waits');
		const enqueued = waitForLog([worker], `Enqueued execution ${errorExecutionId} `, 30_000);
		await s.step('released', async () => await point.release(worker));
		const { line } = await enqueued;
		const { jobId: errorJobId } = enqueuedIds(line);
		s.mark('enqueued', errorJobId);

		const exit = await waitForExit(worker, (GRACE_S + 15) * 1000);
		s.mark('exited', exit);
		const errorExecution = await harness.db.execution(errorExecutionId);
		const bull = await harness.redis.bull(errorJobId);
		const logs = await s.collectLogs();
		const cancelled = logs['worker-1'].includes(
			`in-process executions that could not finish before shutdown (execution IDs: ${errorExecutionId})`,
		);

		s.set({
			errorExecutionId,
			errorJobId,
			errorExecution,
			bull,
			cancelled,
			exitCode: exit?.exitCode ?? null,
			exitAfterSigtermMs: exit ? exit.exitedAt - sigtermAt : null,
		});

		expect(errorJobId, 'error workflow enqueued').not.toBe('');
		s.verify({
			always: [['worker exit code', exit?.exitCode, is(0)]],
			after: [
				['drain cancels the error workflow', cancelled, is(false)],
				['error workflow job waits for another worker', bull.wait, includes(errorJobId)],
				['error workflow execution status', errorExecution.status, is('new')],
			],
			before: [
				['drain cancels the error workflow', cancelled, is(true)],
				['error workflow job removed', bull.wait, excludes(errorJobId)],
				['error workflow job key removed', bull.job?.exists, is(false)],
			],
		});
	},
);

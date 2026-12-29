import { expect, test as base } from '@playwright/test';

import {
	below,
	chain,
	FILES,
	is,
	nodes,
	signal,
	scenarioFixture,
	type ScenarioFixtures,
	waitForExit,
	waitForLog,
	webhookPath,
} from '@n8n/fault-harness';

const GRACE_S = 5;

const test = base.extend<ScenarioFixtures>({ scenario: scenarioFixture });

test(
	'worker drain: a job whose run rejects no longer holds the drain',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	async ({ scenario }) => {
		const { s, harness } = await scenario('worker-drain-rejected-run', {
			workers: 1,
			runners: 'internal',
			scale: 6,
			hooks: [
				{
					point: 'run-reject',
					file: FILES.workflowExecute,
					target: 'WorkflowExecute.prototype',
					method: 'processRunExecutionData',
					kind: 'fault',
					phase: 'after',
					preserve: ['cancel'],
					detail: { executionId: 'this.additionalData.executionId' },
				},
			],
		});

		await harness.api.signIn();
		const path = webhookPath('rejected');
		await harness.api.createWorkflow(
			chain('rejected run', [nodes.webhook(path), nodes.noOp('Done')]),
		);

		const worker = harness.worker(1);
		const point = harness.hook('run-reject', [worker]);
		await s.step('armed', async () => await point.arm());
		const hit = point.waitHit(30_000);
		const errored = waitForLog([worker], 'Worker errored while running execution ', 30_000);
		await s.step('webhook', async () => await harness.api.webhook(path));
		const executionId = String((await hit).detail.executionId);
		s.mark('hit', executionId);
		expect((await errored).line).toContain(
			`Worker errored while running execution ${executionId} `,
		);
		s.mark('run-rejected');

		const sigtermAt = await signal(worker, 'SIGTERM');
		s.mark('sigterm');
		const exit = await waitForExit(worker, (GRACE_S + 15) * 1000);
		s.mark('exited', exit);
		const logs = await s.collectLogs();

		s.set({
			executionId,
			drainWaited: logs['worker-1'].includes('Waiting for 1 active executions to finish'),
			shutdownTimedOut: logs['worker-1'].includes('Shutdown timed out after'),
			exitCode: exit?.exitCode ?? null,
			exitAfterSigtermMs: exit ? exit.exitedAt - sigtermAt : null,
		});

		s.verify({
			after: [
				['drain waits on the rejected job', s.result.drainWaited, is(false)],
				['shutdown timed out', s.result.shutdownTimedOut, is(false)],
				['worker exit code', exit?.exitCode, is(0)],
				['exit inside the window', s.result.exitAfterSigtermMs, below(GRACE_S * 1000)],
			],
			before: [
				['drain waits on the rejected job', s.result.drainWaited, is(true)],
				['shutdown timed out', s.result.shutdownTimedOut, is(true)],
				['worker exit code', exit?.exitCode, is(1)],
			],
		});
	},
);

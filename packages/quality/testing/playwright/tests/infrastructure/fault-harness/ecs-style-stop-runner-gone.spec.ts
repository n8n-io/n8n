import { expect, test as base } from '@playwright/test';

import {
	chain,
	exitOrKill,
	FILES,
	is,
	nodes,
	signal,
	scenarioFixture,
	type ScenarioFixtures,
	startAgain,
	waitForExit,
	waitForLog,
	webhookPath,
} from '@n8n/fault-harness';

const STOP_TIMEOUT_S = 30;
/** A runner that drains with its worker stays up until the paused node is released. */
const RUNNER_EXIT_TIMEOUT_S = 5;

const test = base.extend<ScenarioFixtures>({ scenario: scenarioFixture });

test(
	'ECS-style stop: a node needs a runner after the worker and runner sidecar got SIGTERM',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	async ({ scenario }) => {
		test.setTimeout(400_000);

		const { s, harness } = await scenario('ecs-style-stop-runner-gone', {
			workers: 1,
			runners: 'external',
			scale: 6,
			env: {
				N8N_GRACEFUL_SHUTDOWN_TIMEOUT: '25',
				N8N_RUNNERS_TASK_REQUEST_TIMEOUT: '60',
			},
			hooks: [
				{
					point: 'node-before-run',
					file: FILES.workflowExecute,
					target: 'WorkflowExecute.prototype',
					method: 'runNode',
					where: [{ path: 'args.1.node.name', equals: 'Next Task' }],
					detail: { executionId: 'args.4.executionId' },
				},
			],
		});

		await harness.api.signIn();
		const path = webhookPath('ecs-gone');
		await harness.api.createWorkflow(
			chain('ecs runner gone', [
				nodes.webhook(path),
				nodes.code('First Task', 'return [{ json: { first: true } }];'),
				nodes.code('Next Task', 'return [{ json: { second: true } }];'),
			]),
		);

		const worker = harness.worker(1);
		const runner = harness.runner();
		const point = harness.hook('node-before-run', [worker]);
		await point.arm();
		const hit = point.waitHit(30_000);
		const response = await s.step('webhook', async () => await harness.api.webhook(path));
		expect(response.status, `webhook response: ${response.body}`).toBe(200);
		const executionId = String((await hit).detail.executionId);
		s.mark('before-next-task', executionId);

		const drainWaits = waitForLog([worker], `(execution IDs: ${executionId})`, 30_000);
		const sigtermAt = Date.now();
		await Promise.all([signal(worker, 'SIGTERM'), signal(runner, 'SIGTERM')]);
		s.mark('sigterm-both');
		const runnerExited = waitForExit(runner, RUNNER_EXIT_TIMEOUT_S * 1000);
		await drainWaits;
		s.mark('drain-waits');
		const runnerExit = await runnerExited;
		await s.step('released', async () => await point.release(worker));

		const remainingMs = Math.max(1000, STOP_TIMEOUT_S * 1000 - (Date.now() - sigtermAt));
		const { killed, exit: workerExit } = await exitOrKill(worker, remainingMs);
		s.mark('worker-exited', { killed, workerExit });
		const atStop = await harness.db.execution(executionId);
		const bullAtStop = await harness.redis.bull();
		const logsAtStop = await s.collectLogs();

		await s.step('replaced', async () => {
			await startAgain(runner);
			await startAgain(worker);
		});
		const final = await harness.db.waitForExecution(executionId, 90_000);
		const logs = await s.collectLogs();

		s.set({
			executionId,
			runnerExitCode: runnerExit?.exitCode ?? null,
			runnerExitAfterSigtermMs: runnerExit ? runnerExit.exitedAt - sigtermAt : null,
			workerKilled: killed,
			workerExitCode: workerExit?.exitCode ?? null,
			workerExitAfterSigtermMs: workerExit ? workerExit.exitedAt - sigtermAt : null,
			atStop,
			activeAtStop: bullAtStop.active,
			final,
			requestTimedOut: await harness.db.executionDataContains(
				executionId,
				'Task request timed out',
			),
			stallLogged: logs.main.includes('stalled more than maxStalledCount'),
			workerShutdownTimedOut: logsAtStop['worker-1'].includes('Shutdown timed out after'),
		});

		s.verify({
			after: [
				['worker still up at the stop timeout', killed, is(false)],
				['worker exit code', workerExit?.exitCode, is(0)],
				['job left active after the stop', bullAtStop.active, is([])],
				['main logs a stalled job', s.result.stallLogged, is(false)],
				['execution failed as stalled', final.stalledError, is(false)],
				['execution status', final.status, is('success')],
			],
			before: [
				['runner exit code on SIGTERM', runnerExit?.exitCode, is(143)],
				['worker exit code', workerExit?.exitCode, is(1)],
				['execution status', final.status, is('crashed')],
			],
		});
	},
);

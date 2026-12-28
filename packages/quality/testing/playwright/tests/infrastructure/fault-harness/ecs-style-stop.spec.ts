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
	webhookPath,
} from '@n8n/fault-harness';

const STOP_TIMEOUT_S = 30;

const test = base.extend<ScenarioFixtures>({ scenario: scenarioFixture });

test(
	'ECS-style stop: worker and runner get SIGTERM together, then SIGKILL at the stop timeout',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	async ({ scenario }) => {
		test.setTimeout(400_000);

		const { s, harness } = await scenario('ecs-style-stop', {
			workers: 1,
			runners: 'external',
			scale: 6,
			env: { N8N_GRACEFUL_SHUTDOWN_TIMEOUT: '25' },
			hooks: [
				{
					point: 'task-in-flight',
					file: FILES.taskBroker,
					target: 'TaskBroker.prototype',
					method: 'sendTaskSettings',
					kind: 'observe',
					phase: 'after',
					detail: { taskId: 'args.0' },
				},
			],
		});

		await harness.api.signIn();
		const path = webhookPath('ecs-stop');
		const workflowId = await harness.api.createWorkflow(
			chain('ecs stop', [
				nodes.webhook(path),
				nodes.code(
					'Slow Task',
					'await new Promise((resolve) => setTimeout(resolve, 3000));\nreturn [{ json: { first: true } }];',
				),
				nodes.code('Next Task', 'return [{ json: { second: true } }];'),
			]),
		);

		const worker = harness.worker(1);
		const runner = harness.runner();
		const firstTask = harness.hook('task-in-flight', [worker]).waitHit(30_000);
		const response = await s.step('webhook', async () => await harness.api.webhook(path));
		expect(response.status, `webhook response: ${response.body}`).toBe(200);
		s.mark('first-task-in-flight', (await firstTask).detail);
		const [executionId] = await harness.db.executionsOf(workflowId);

		const sigtermAt = Date.now();
		await Promise.all([signal(worker, 'SIGTERM'), signal(runner, 'SIGTERM')]);
		s.mark('sigterm-both');

		const [workerStop, runnerStop] = await Promise.all([
			exitOrKill(worker, STOP_TIMEOUT_S * 1000),
			exitOrKill(runner, STOP_TIMEOUT_S * 1000),
		]);
		s.mark('exited', { workerStop, runnerStop });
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
			workerKilled: workerStop.killed,
			runnerKilled: runnerStop.killed,
			workerExitCode: workerStop.exit?.exitCode ?? null,
			workerExitAfterSigtermMs: workerStop.exit ? workerStop.exit.exitedAt - sigtermAt : null,
			runnerExitCode: runnerStop.exit?.exitCode ?? null,
			runnerExitAfterSigtermMs: runnerStop.exit ? runnerStop.exit.exitedAt - sigtermAt : null,
			atStop,
			activeAtStop: bullAtStop.active,
			final,
			requestTimedOut: await harness.db.executionDataContains(
				executionId,
				'Task request timed out',
			),
			abortedByShutdown: await harness.db.executionDataContains(
				executionId,
				'Task aborted because',
			),
			stallLogged: logs.main.includes('stalled more than maxStalledCount'),
			workerShutdownTimedOut: logsAtStop['worker-1'].includes('Shutdown timed out after'),
		});

		s.verify({
			after: [
				['worker still up at the stop timeout', workerStop.killed, is(false)],
				['runner still up at the stop timeout', runnerStop.killed, is(false)],
				['worker exit code', workerStop.exit?.exitCode, is(0)],
				['main logs a stalled job', s.result.stallLogged, is(false)],
				['execution failed as stalled', final.stalledError, is(false)],
				['execution status', final.status, is('success')],
				['job left active after the stop', bullAtStop.active, is([])],
			],
			before: [
				['runner exit code on SIGTERM', runnerStop.exit?.exitCode, is(143)],
				['execution status', final.status, is('error')],
			],
		});
	},
);

import { test as base } from '@playwright/test';

import {
	chain,
	FILES,
	is,
	isNot,
	nodes,
	signal,
	scenarioFixture,
	type ScenarioFixtures,
	waitForExit,
	waitForLog,
	webhookPath,
} from '@n8n/fault-harness';

const EXTERNAL = process.env.FAULT_HARNESS_RUNNERS === 'external';
const RUNNERS = EXTERNAL ? 'external' : 'internal';
const NAME = `worker-drain-detached-subworkflow${EXTERNAL ? '-external' : ''}`;

const test = base.extend<ScenarioFixtures>({ scenario: scenarioFixture });

test(
	'worker drain: detached sub-workflow finishes before the worker exits',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	async ({ scenario }) => {
		const { s, harness } = await scenario(NAME, {
			workers: 1,
			runners: RUNNERS,
			scale: 3,
			hooks: [
				{
					point: 'task-before-request',
					file: FILES.taskRequester,
					target: 'TaskRequester.prototype',
					method: 'startTask',
					detail: { executionId: 'args.0.executionId', node: 'args.5.name' },
				},
			],
		});

		await harness.api.signIn();
		const childId = await harness.api.createWorkflow(
			chain('detached child', [
				nodes.subWorkflowTrigger(),
				nodes.code('Child Code', 'return [{ json: { child: true } }];'),
			]),
			{ activate: 'try' },
		);
		const path = webhookPath('detached');
		const parentId = await harness.api.createWorkflow(
			chain('detached parent', [
				nodes.webhook(path),
				nodes.executeWorkflow('Start Child', childId, false),
			]),
		);

		const worker = harness.worker(1);
		const point = harness.hook('task-before-request', [worker]);
		await s.step('armed', async () => await point.arm());

		const hit = point.waitHit(30_000);
		await s.step('webhook', async () => await harness.api.webhook(path));
		const { detail } = await hit;
		s.mark('hit', detail);
		const childExecutionId = String(detail.executionId);

		const [parentExecutionId] = await harness.db.executionsOf(parentId);
		const parent = await s.step(
			'parent-done',
			async () => await harness.db.waitForExecution(parentExecutionId, 30_000),
		);

		const stopWatching = new AbortController();
		const drainWaits = waitForLog(
			[worker],
			`(execution IDs: ${childExecutionId})`,
			60_000,
			stopWatching.signal,
		);
		const stopping = waitForLog([worker], 'Stopping worker...', 60_000, stopWatching.signal);
		const sigtermAt = await signal(worker, 'SIGTERM');
		s.mark('sigterm');
		const exited = waitForExit(worker, 60_000);
		const anchor = await s.race('anchor', { 'drain-waits': drainWaits, stopping, exited });
		stopWatching.abort();
		const releaseRttMs = await s.step('released', async () => await point.release(worker));

		const exit = await exited;
		s.mark('exited', exit);
		const child = await harness.db.waitForExecution(childExecutionId, 30_000);
		const taskTimedOut = await harness.db.executionDataContains(
			childExecutionId,
			'Task request timed out',
		);
		await s.collectLogs();

		s.set({
			parentExecutionId,
			childExecutionId,
			parent,
			child,
			taskTimedOut,
			anchor,
			releaseDelivered: releaseRttMs !== undefined,
			exitCode: exit?.exitCode ?? null,
			exitAfterSigtermMs: exit ? exit.exitedAt - sigtermAt : null,
		});

		s.verify({
			always: [['parent execution status', parent.status, is('success')]],
			after: [
				['drain waits for the child', anchor, is('drain-waits')],
				['child execution status', child.status, is('success')],
				['child failed on its task request', taskTimedOut, is(false)],
				['worker exit code', exit?.exitCode, is(0)],
			],
			before: [
				['worker stops without waiting for the child', anchor, isNot('drain-waits')],
				['child execution status', child.status, is('error')],
				['child failed on its task request', taskTimedOut, is(true)],
			],
		});
	},
);

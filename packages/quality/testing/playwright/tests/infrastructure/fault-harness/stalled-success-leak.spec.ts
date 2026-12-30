import { expect, test as base } from '@playwright/test';

import {
	chain,
	FILES,
	includes,
	is,
	nodes,
	signal,
	until,
	scenarioFixture,
	type ScenarioFixtures,
	waitForExit,
	webhookPath,
} from '@n8n/fault-harness';

const GRACE_S = 5;

const test = base.extend<ScenarioFixtures>({ scenario: scenarioFixture });

test(
	'stalled job that succeeded: main settles the execution and shuts down cleanly',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	async ({ scenario }) => {
		const { s, harness } = await scenario('stalled-success-leak', {
			workers: 1,
			runners: 'internal',
			scale: 6,
			hooks: [
				{
					point: 'lock-renew-drop',
					file: FILES.bullScripts,
					target: '',
					method: 'extendLock',
					kind: 'drop',
					returns: 0,
					detail: { jobId: 'args.1' },
				},
				{
					point: 'job-before-complete',
					file: FILES.bullJob,
					target: 'prototype',
					method: 'moveToCompleted',
					detail: { jobId: 'this.id', executionId: 'this.data.executionId' },
				},
			],
		});

		await harness.api.signIn();
		const path = webhookPath('stalled-success');
		const marker = `marker-${Date.now()}`;
		await harness.api.createWorkflow(
			chain('stalled success', [
				nodes.webhook(path, 'lastNode'),
				nodes.code('Reply', `return [{ json: { marker: '${marker}' } }];`),
			]),
		);

		const worker = harness.worker(1);
		const drop = harness.hook('lock-renew-drop', [worker]);
		const complete = harness.hook('job-before-complete', [worker]);
		await s.step('armed', async () => {
			await drop.arm();
			await complete.arm();
		});

		await harness.api.waitForWebhook(path);
		const hit = complete.waitHit(30_000);
		const request = harness.api.webhookInBackground(path);
		const { detail } = await hit;
		s.mark('hit', detail);
		const jobId = String(detail.jobId);
		const executionId = String(detail.executionId);
		const rowBeforeStall = await harness.db.execution(executionId);

		await until('lock expired', async () => !(await harness.redis.bullJob(jobId)).lock, 60_000);
		s.mark('lock-expired');
		await until(
			'stall sweep failed the job',
			async () => !(await harness.redis.bull()).active.includes(jobId),
			60_000,
		);
		s.mark('job-failed-by-sweep');
		await drop.disarm();
		await s.step('released', async () => await complete.release(worker));

		const abortTimer = setTimeout(() => request.abort(), 20_000);
		const response = await request.result;
		clearTimeout(abortTimer);
		s.mark('webhook-settled', response.status);

		const main = harness.main();
		const sigtermAt = await signal(main, 'SIGTERM');
		s.mark('main-sigterm');
		const exit = await waitForExit(main, (GRACE_S + 15) * 1000);
		s.mark('main-exited', exit);
		const logs = await s.collectLogs();

		s.set({
			jobId,
			executionId,
			rowBeforeStall,
			execution: await harness.db.execution(executionId),
			webhook: {
				status: response.status,
				hasMarker: response.body.includes(marker),
				ms: response.ms,
			},
			mainWaited: logs.main.includes('Waiting for 1 active executions to finish'),
			mainTimedOut: logs.main.includes('Shutdown timed out after'),
			mainExitCode: exit?.exitCode ?? null,
			mainExitAfterSigtermMs: exit ? exit.exitedAt - sigtermAt : null,
		});

		expect(rowBeforeStall.status, 'execution succeeded before the stall').toBe('success');
		s.verify({
			after: [
				['webhook response status', response.status, is(200)],
				['webhook response body', response.body, includes(marker)],
				['main shutdown timed out', s.result.mainTimedOut, is(false)],
				['main exit code', exit?.exitCode, is(0)],
			],
			before: [
				['webhook never answered', response.status, is(0)],
				['main shutdown timed out', s.result.mainTimedOut, is(true)],
				['main exit code', exit?.exitCode, is(1)],
			],
		});
	},
);

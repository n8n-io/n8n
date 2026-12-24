import { expect, test } from '@playwright/test';

import {
	chain,
	FILES,
	hook,
	is,
	nodes,
	HarnessStack,
	Scenario,
	stopAllStacks,
	waitForLog,
	webhookPath,
} from '@n8n/fault-harness';

test.afterEach(async () => await stopAllStacks());

test(
	'job moved to active before the worker takes its lock is not failed as stalled',
	{ annotation: [{ type: 'owner', description: 'Core Execution' }] },
	async () => {
		const harness = await HarnessStack.start({
			name: 'before-lock',
			workers: 1,
			runners: 'internal',
			scale: 6,
			hooks: [
				{
					point: 'fetched-before-lock',
					file: FILES.bullQueue,
					target: 'prototype',
					method: 'moveToActive',
					// The call for a fetched job passes arguments, except on 2.46.x, where this hook cannot fire.
					where: [{ path: 'args.length', truthy: true }],
				},
			],
		});
		const s = new Scenario('fetched-before-lock', harness, test.info().outputPath());

		await s.run(test.info(), async () => {
			await harness.api.signIn();
			const path = webhookPath('before-lock');
			await harness.api.createWorkflow(
				chain('before lock', [
					nodes.webhook(path),
					nodes.code('Code', 'return [{ json: { ok: true } }];'),
				]),
			);

			const worker = harness.worker(1);
			const point = hook([worker], 'fetched-before-lock');
			await s.step('armed', async () => await point.arm());
			const hit = point.waitHit(30_000);
			const enqueued = waitForLog([harness.main()], 'Enqueued execution', 30_000);
			const response = await s.step('webhook', async () => await harness.api.webhook(path));
			expect(response.status, `webhook response: ${response.body}`).toBe(200);
			await hit;
			const match = /Enqueued execution (\d+) \(job (\d+)\)/.exec((await enqueued).line);
			const executionId = match?.[1] ?? '';
			const jobId = match?.[2] ?? '';
			s.mark('hit', { jobId, executionId });

			const execution = await s.step(
				'execution-settled',
				async () => await harness.db.waitForExecution(executionId, 90_000),
			);
			const bull = await harness.redis.bull(jobId);
			await point.release(worker);
			const logs = await s.collectLogs();

			s.set({
				jobId,
				executionId,
				execution,
				bull,
				stallLogged: logs.main.includes('stalled more than maxStalledCount'),
			});

			const failed = s.verify({
				after: [
					['execution status', execution.status, is('success')],
					['execution failed as stalled', execution.stalledError, is(false)],
					['main logs a stalled job', s.result.stallLogged, is(false)],
				],
				before: [
					['execution failed as stalled', execution.stalledError, is(true)],
					['main logs a stalled job', s.result.stallLogged, is(true)],
				],
			});
			expect(failed).toEqual([]);
		});
	},
);

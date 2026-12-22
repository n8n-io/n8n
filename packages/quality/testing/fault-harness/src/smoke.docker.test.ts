import { hook } from './hooks/control';
import { FILES } from './hooks/spec';
import { docker, freeze, logs, signal, startAgain, waitForExit, waitForLog } from './process';
import { HarnessStack, stopAllStacks } from './stack';
import { chain, nodes, webhookPath } from './workflows';

const FAKE_LICENCE = 'fault-harness-fake-licence';

afterEach(async () => await stopAllStacks());

describe('harness smoke', () => {
	it('pauses, releases, signals, restarts and probes a stack without leaking the licence', async () => {
		const harness = await HarnessStack.start({
			name: 'smoke',
			workers: 1,
			runners: 'internal',
			scale: 6,
			hooks: [
				{
					point: 'job-start',
					file: FILES.jobProcessor,
					target: 'JobProcessor.prototype',
					method: 'processJob',
					detail: { jobId: 'args.0.id', executionId: 'args.0.data.executionId' },
				},
			],
		});
		await harness.api.signIn();
		const path = webhookPath('smoke');
		const workflowId = await harness.api.createWorkflow(
			chain('smoke', [
				nodes.webhook(path),
				nodes.code('Code', 'return [{ json: { codeRan: true } }];'),
			]),
		);
		const worker = harness.worker(1);
		const point = hook([worker], 'job-start');
		await point.arm();
		const hit = point.waitHit(30_000);
		expect((await harness.api.webhook(path)).status).toBe(200);
		const { detail } = await hit;
		const executionId = String(detail.executionId);
		expect(await harness.db.executionsOf(workflowId)).toEqual([executionId]);
		expect((await harness.redis.bull()).active).toContain(String(detail.jobId));
		expect(await point.release(worker)).toBeGreaterThan(0);
		expect((await harness.db.waitForExecution(executionId, 60_000)).status).toBe('success');
		expect(await harness.db.executionDataContains(executionId, 'codeRan')).toBe(true);
		expect(await harness.db.statusesOf(workflowId)).toEqual({ [executionId]: 'success' });

		await freeze(worker, true);
		expect(await docker('inspect', '--format', '{{.State.Paused}}', worker.getId())).toBe('true');
		await freeze(worker, false);

		const stopping = waitForLog([worker], 'Stopping worker', 30_000);
		await signal(worker, 'SIGTERM');
		await stopping;
		expect((await waitForExit(worker, 60_000))?.exitCode).toBe(0);
		await startAgain(worker);
		await waitForLog([worker], 'n8n worker is now ready', 120_000);
		expect(await docker('inspect', '--format', '{{.State.Running}}', worker.getId())).toBe('true');

		for (const { container } of harness.n8nContainers()) {
			const env = await docker('inspect', '--format', '{{json .Config.Env}}', container.getId());
			expect(JSON.parse(env)).toEqual(
				expect.arrayContaining(['N8N_LICENSE_CERT=', 'N8N_LICENSE_ACTIVATION_KEY=']),
			);
			expect(env).not.toContain(FAKE_LICENCE);
			expect(await logs(container)).not.toContain(FAKE_LICENCE);
		}
	});
});

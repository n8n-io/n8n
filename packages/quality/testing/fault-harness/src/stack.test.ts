import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { N8NStack } from 'n8n-containers/stack';
import { createN8NStack } from 'n8n-containers/stack';

import type { Container } from './process';
import { logs, waitForLog } from './process';
import { HarnessStack, stopAllStacks } from './stack';

vi.mock('n8n-containers/stack', () => ({
	createN8NStack: vi.fn().mockRejectedValue(new Error('createN8NStack called')),
}));

vi.mock('./process', async (importOriginal) => ({
	...(await importOriginal<typeof import('./process')>()),
	logs: vi.fn(),
	waitForLog: vi.fn(),
}));

const HOOK = { point: 'claim', file: 'a.js', target: '', method: 'run' };

const stackWith = (names: string[], stop: () => Promise<void> = async () => {}): N8NStack => {
	const containers = names.map((name) => {
		const exec = vi.fn(async () => ({ exitCode: 0, output: '' }));
		return { getName: () => name, getId: () => name, exec } as unknown as Container;
	});
	return {
		baseUrl: 'http://localhost:5678',
		findContainers: (pattern: RegExp) => containers.filter((c) => pattern.test(c.getName())),
		stop,
	} as unknown as N8NStack;
};

const hookLine = (event: string, point: string) =>
	`[fault-harness] 2026-12-22T10:00:00.000Z pid=1 ${event} ${point}`;

describe('HarnessStack.start', () => {
	let tmp: string;

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), 'stack-test-'));
		vi.stubEnv('TMPDIR', tmp);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(tmp, { recursive: true, force: true });
	});

	test('rejects external runners with more than one worker', async () => {
		await expect(
			HarnessStack.start({ name: 'runners', workers: 2, runners: 'external', scale: 1 }),
		).rejects.toThrow('external runners serve only worker 1');
	});

	test('passes the scaled timeouts to the containers', async () => {
		vi.mocked(createN8NStack).mockResolvedValueOnce(stackWith([]));

		await HarnessStack.start({ name: 'scale', workers: 1, runners: 'internal', scale: 6 });
		await stopAllStacks();

		expect(createN8NStack).toHaveBeenLastCalledWith(
			expect.objectContaining({
				env: expect.objectContaining({ QUEUE_WORKER_LOCK_DURATION: '10000' }),
			}),
		);
	});

	test('fails the start when an n8n container exits during startup', async () => {
		vi.mocked(createN8NStack).mockResolvedValueOnce(stackWith([]));

		await HarnessStack.start({ name: 'exit', workers: 1, runners: 'internal', scale: 1 });
		await stopAllStacks();

		expect(createN8NStack).toHaveBeenLastCalledWith(
			expect.objectContaining({ abortOnContainerExit: true }),
		);
	});

	test('keeps container names within a host name for a long scenario name', async () => {
		vi.mocked(createN8NStack).mockResolvedValueOnce(stackWith([]));

		await HarnessStack.start({ name: 'a'.repeat(80), workers: 1, runners: 'external', scale: 1 });
		await stopAllStacks();

		const projectName = vi.mocked(createN8NStack).mock.lastCall?.[0]?.projectName ?? '';
		expect(projectName).toMatch(/^harness-a+-\d+-\w+$/);
		expect(`${projectName}-n8n-engine-orchestrator`.length).toBeLessThanOrEqual(63);
	});

	test('stops the stack when a hook did not install', async () => {
		const stop = vi.fn(async () => {});
		vi.mocked(createN8NStack).mockResolvedValueOnce(stackWith([], stop));

		await expect(
			HarnessStack.start({
				name: 'hooks',
				workers: 1,
				runners: 'internal',
				scale: 1,
				hooks: [HOOK],
			}),
		).rejects.toThrow('hook claim has no container');
		expect(stop).toHaveBeenCalledTimes(1);
	});

	test('reports the hook and the stop failure when both fail', async () => {
		const stop = async () => {
			throw new Error('container still running');
		};
		vi.mocked(createN8NStack).mockResolvedValueOnce(stackWith([], stop));

		await expect(
			HarnessStack.start({
				name: 'both',
				workers: 1,
				runners: 'internal',
				scale: 1,
				hooks: [HOOK],
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining('hook claim has no container'),
			errors: [expect.any(Error), new Error('container still running')],
		});
	});

	describe('when a hook did not install', () => {
		const start = async () =>
			await HarnessStack.start({
				name: 'logs',
				workers: 1,
				runners: 'internal',
				scale: 1,
				hooks: [HOOK],
			});

		test('saves the log of every n8n container and names the folder', async () => {
			vi.mocked(createN8NStack).mockResolvedValueOnce(stackWith(['x-n8n', 'x-n8n-worker-1']));
			vi.mocked(logs).mockImplementation(
				async (c) => `${hookLine('missing', 'claim')}\nlog of ${c.getName()}`,
			);

			const message = await start().then(String, String);

			const [folder] = readdirSync(tmp);
			const dir = join(tmp, folder);
			expect(message).toContain(dir);
			expect(readFileSync(join(dir, 'main.log'), 'utf8')).toContain('log of x-n8n');
			expect(readFileSync(join(dir, 'worker-1.log'), 'utf8')).toContain('log of x-n8n-worker-1');
		});

		test('still stops the stack when the logs cannot be saved', async () => {
			vi.stubEnv('TMPDIR', join(tmp, 'absent'));
			const stop = vi.fn(async () => {});
			vi.mocked(createN8NStack).mockResolvedValueOnce(stackWith([], stop));

			await expect(start()).rejects.toThrow('hook claim has no container');
			expect(stop).toHaveBeenCalledTimes(1);
		});
	});
});

describe('HarnessStack.hook', () => {
	const MAIN_HOOK = { ...HOOK, point: 'lead', roles: ['main' as const] };
	const SET_HOOK = {
		point: 'fast',
		kind: 'set' as const,
		file: 'a.js',
		target: '',
		values: { a: 1 },
	};

	const start = async () => {
		const stack = stackWith(['x-n8n', 'x-n8n-worker-1', 'x-n8n-worker-2']);
		vi.mocked(createN8NStack).mockResolvedValueOnce(stack);
		vi.mocked(logs).mockResolvedValue(
			['claim', 'lead', 'fast'].map((point) => hookLine('installed', point)).join('\n'),
		);
		return await HarnessStack.start({
			name: 'hook',
			workers: 2,
			runners: 'internal',
			scale: 1,
			hooks: [HOOK, MAIN_HOOK, SET_HOOK],
		});
	};

	const armedIn = (harness: HarnessStack) =>
		harness
			.n8nContainers()
			.filter(({ container }) => vi.mocked(container.exec).mock.calls.length > 0)
			.map(({ name }) => name);

	afterEach(async () => await stopAllStacks());

	test.each([
		['claim', ['worker-1', 'worker-2']],
		['lead', ['main']],
	])('controls %s in the containers of its roles', async (point, names) => {
		const harness = await start();
		await harness.hook(point).arm();
		expect(armedIn(harness)).toEqual(names);
	});

	test('controls only the given containers', async () => {
		const harness = await start();
		await harness.hook('claim', [harness.worker(2)]).arm();
		expect(armedIn(harness)).toEqual(['worker-2']);
	});

	test('returns each hit once across separate calls', async () => {
		const harness = await start();
		const worker = harness.worker(1);
		const lines = ['1', '2'].map((jobId) => `${hookLine('hit', 'claim')} {"jobId":"${jobId}"}`);
		vi.mocked(waitForLog).mockImplementation(async (_containers, _snippet, _ms, _abort, skip) => {
			const line = lines.find((text) => !skip?.(worker, text));
			if (!line) throw new Error('no new hit');
			return { container: worker, line, at: 0 };
		});

		const first = await harness.hook('claim').waitHit(1);
		const second = await harness.hook('claim', [worker]).waitHit(1);

		expect([first.detail, second.detail]).toEqual([{ jobId: '1' }, { jobId: '2' }]);
	});

	test('rejects a hook that has no container', async () => {
		vi.mocked(createN8NStack).mockResolvedValueOnce(stackWith(['x-n8n']));
		const harness = await HarnessStack.start({
			name: 'optional',
			workers: 0,
			runners: 'internal',
			scale: 1,
			hooks: [{ ...HOOK, optional: true }],
		});
		expect(() => harness.hook('claim')).toThrow(
			'hook claim has no container; its roles are worker',
		);
	});

	test('rejects a point that no hook declares', async () => {
		const harness = await start();
		expect(() => harness.hook('cliam')).toThrow('hook cliam is not declared; use claim, lead');
	});

	test('rejects a set hook', async () => {
		const harness = await start();
		expect(() => harness.hook('fast')).toThrow('hook fast is not declared; use claim, lead');
	});
});

describe('stopAllStacks', () => {
	test('reports a stack that fails to stop once and then forgets it', async () => {
		const stack = stackWith([], async () => {
			throw new Error('container still running');
		});
		vi.mocked(createN8NStack).mockResolvedValueOnce(stack);
		await HarnessStack.start({ name: 'stop', workers: 1, runners: 'internal', scale: 1 });

		await expect(stopAllStacks()).rejects.toThrow('failed to stop every stack');
		await expect(stopAllStacks()).resolves.toBeUndefined();
	});
});

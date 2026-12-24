import { afterEach, expect, it, vi } from 'vitest';
import { planRun, schedulerClient, verifyRun } from './devhub-scheduler.mjs';

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

function setup() {
	vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_URL', 'https://oidc.invalid/token');
	vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'job-token');
	return vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ value: 'first' }));
}

it('fails a green runner set when the broker still has outstanding work', async () => {
	setup().mockResolvedValueOnce(Response.json({ complete: false, leases: [] }));
	await expect(verifyRun({ run: 'run', attempt: process.env.GITHUB_RUN_ATTEMPT })).rejects.toThrow(
		'incomplete',
	);
});

it('accepts a complete run without requiring DevHub to store test results', async () => {
	setup().mockResolvedValueOnce(Response.json({ complete: true, leases: [] }));
	await verifyRun({ run: 'run', attempt: process.env.GITHUB_RUN_ATTEMPT });
});

it.each(['connection reset', 'truncated body'])(
	'retries the same exchange after a %s and refreshes expired credentials',
	async (failure) => {
		const request = setup();
		if (failure === 'connection reset') request.mockRejectedValueOnce(Error(failure));
		else request.mockResolvedValueOnce(new Response('{'));
		request
			.mockResolvedValueOnce(Response.json({ batch: null }))
			.mockResolvedValueOnce(Response.json({ value: 'second' }))
			.mockResolvedValueOnce(Response.json({ complete: true }));
		vi.useFakeTimers({ toFake: ['Date'] });
		const send = schedulerClient();
		const ack = { run: 'run', runner: '1', completed: { id: 'last' } };
		await send('next', ack);
		vi.setSystemTime(Date.now() + 300_000);
		await send('status', { run: 'run' });
		const requests = request.mock.calls
			.filter(([, options]) => options.body)
			.map(([, options]) => [options.headers.authorization, JSON.parse(options.body)]);
		expect(requests).toEqual([
			['Bearer first', ack],
			['Bearer first', ack],
			['Bearer second', { run: 'run' }],
		]);
	},
);

const spec = { path: 'one.spec.ts', fixturePools: ['default'] };

it.each([{ run: ['24457436-2d7a-4dd6-a6b5-0ffef1264345'] }, { run: '-'.repeat(36) }])(
	'rejects an invalid run ID: $run',
	async ({ run }) => {
		setup().mockResolvedValueOnce(
			Response.json({ strategy: 'dynamic', shardCount: 1, specs: [spec.path], run }),
		);
		await expect(planRun([spec], 1, {})).rejects.toThrow('does not match');
	},
);

it('falls back without logging a malformed plan response', async () => {
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	setup().mockResolvedValueOnce(new Response('private-response'));
	await expect(planRun([spec], 1, {})).resolves.toBeUndefined();
	expect(log.mock.calls.flat().join(' ')).not.toContain('private-response');
});

it('checks a previous plan against recorded files, not an expired DevHub run', async () => {
	vi.stubEnv('GITHUB_RUN_ATTEMPT', '2');
	const plan = { run: 'old', attempt: '1', specs: ['a', 'b'] };
	const original = { specs: ['a', 'b'], failed: ['b'] };
	await expect(verifyRun(plan, [])).rejects.toThrow('incomplete');
	await expect(verifyRun(plan, [original])).rejects.toThrow('incomplete');
	await verifyRun(plan, [original, { specs: ['b'], failed: [] }]);
});

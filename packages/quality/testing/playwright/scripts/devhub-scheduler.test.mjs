import { afterEach, expect, it, vi } from 'vitest';
import { schedulerClient, verifyRun } from './devhub-scheduler.mjs';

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
	await expect(verifyRun('run')).rejects.toThrow('incomplete');
});

it('accepts a complete run without requiring DevHub to store test results', async () => {
	setup().mockResolvedValueOnce(Response.json({ complete: true, leases: [] }));
	await verifyRun('run');
});

it('retries the exact exchange after a lost reply and renews a long-lived job identity', async () => {
	const requests = [];
	let dropped = false;
	setup().mockImplementation(async (url, options) => {
		if (!options.body) return Response.json({ value: 'second' });
		requests.push([options.headers.authorization, JSON.parse(options.body)]);
		if (!dropped) {
			dropped = true;
			throw Error('connection reset');
		}
		return Response.json({ batch: null });
	});
	vi.useFakeTimers({ toFake: ['Date'] });
	const send = schedulerClient();
	const ack = { run: 'run', runner: '1', completed: { id: 'last' } };
	await send('next', ack);
	vi.setSystemTime(Date.now() + 300_000);
	await send('status', { run: 'run' });
	expect(requests).toEqual([
		['Bearer first', ack],
		['Bearer first', ack],
		['Bearer second', { run: 'run' }],
	]);
});

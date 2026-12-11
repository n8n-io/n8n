import {
	createAiGym,
	createWorkerAiGym,
	GymWorkerExitedError,
	type GymResponse,
	type WorkerGym,
	type WorkerTenant,
} from '../index';

/**
 * The worker runs the compiled entry in `dist/`, so these tests need `pnpm build` first. The
 * `test` task of turbo builds the package before it runs the tests.
 */
const GENERAL = 'C01GENERAL1';
const UNBOUNDED = {
	maxBytesPerTenant: Number.POSITIVE_INFINITY,
	maxBytes: Number.POSITIVE_INFINITY,
	maxRecordsPerTenant: 10_000_000,
	maxSlackMessageBytes: 1_048_576,
};

describe('WorkerGym', () => {
	const gyms: WorkerGym[] = [];

	afterEach(async () => {
		for (const gym of gyms.splice(0)) {
			gym.close();
			await gym.whenStopped();
		}
	});

	async function open(options: Parameters<typeof createWorkerAiGym>[0] = {}) {
		const gym = await createWorkerAiGym({ idleTimeoutMs: 0, ...options });
		gyms.push(gym);
		return gym;
	}

	async function slackOf(tenant: WorkerTenant) {
		const { token } = await tenant.mintCredential('slack');
		const handler = tenant.requestHandler({ services: ['slack'] });
		return async (method: string, body?: unknown, query = '') =>
			await handler({
				method: body === undefined ? 'GET' : 'POST',
				url: `https://slack.com/api/${method}${query}`,
				headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
				body,
			});
	}

	const bodyOf = (reply: GymResponse | undefined) =>
		reply?.body as { ok: boolean; error?: string; messages?: Array<{ text: string }> };

	it('starts the worker with the first tenant, not on create or manifest', async () => {
		const gym = await open();

		const manifest = await gym.manifest();
		expect(manifest.vendors.map((vendor) => vendor.slug)).toEqual([
			'slack',
			'linear',
			'google-sheets',
			'google',
		]);
		expect(gym.isRunning).toBe(false);

		await gym.createTenant({ id: 'first' });
		expect(gym.isRunning).toBe(true);
		expect(gym.workerStarts).toBe(1);
	});

	it('serves calls as the in-process Gym does', async () => {
		const gym = await open();
		const tenant = await gym.createTenant({ id: 'calls' });
		const slack = await slackOf(tenant);

		await slack('chat.postMessage', { channel: GENERAL, text: 'from JSON' });
		await slack('chat.postMessage', Buffer.from(`{"channel":"${GENERAL}","text":"from a Buffer"}`));
		const history = await slack('conversations.history', undefined, `?channel=${GENERAL}`);

		expect(bodyOf(history).messages?.map((m) => m.text)).toEqual(['from a Buffer', 'from JSON']);
		let deep: unknown[] = [];
		for (let i = 0; i < 100_000; i++) deep = [deep];
		await expect(
			slack('chat.postMessage', { channel: GENERAL, text: 'x', blocks: deep }),
		).resolves.toMatchObject({ body: { ok: false, error: 'invalid_json' } });
		await expect(
			slack('chat.postMessage', {
				toJSON() {
					throw new Error('toJSON failed');
				},
			}),
		).rejects.toThrow('toJSON failed');
		await expect(
			tenant.requestHandler()({ method: 'GET', url: 'https://example.com/' }),
		).resolves.toBeUndefined();
	});

	it('exports a tenant, and imports it in another worker and in this thread', async () => {
		const gym = await open();
		const tenant = await gym.createTenant({ id: 'saved' });
		const slack = await slackOf(tenant);
		await slack('chat.postMessage', { channel: GENERAL, text: 'before the move' });

		// The snapshot travels as JSON text, as through a store that the mains share.
		const wire = JSON.stringify(await tenant.export());
		const snapshot = JSON.parse(wire) as unknown;
		await tenant.destroy();
		const other = await open();
		const imported = await other.importTenant(snapshot, { id: 'saved' });
		const inProcess = await createAiGym();
		const here = await inProcess.importTenant(snapshot, { id: 'saved' });

		for (const copy of [imported, here]) {
			const { token } = await copy.mintCredential('slack');
			const history = await copy.requestHandler({ services: ['slack'] })({
				method: 'GET',
				url: `https://slack.com/api/conversations.history?channel=${GENERAL}`,
				headers: { authorization: `Bearer ${token}` },
			});
			expect(bodyOf(history).messages?.map((m) => m.text)).toEqual(['before the move']);
		}
		await expect(other.importTenant({ format: 'nope' }, { id: 'bad' })).rejects.toThrow(
			'The value is not a tenant snapshot of this Gym',
		);
		inProcess.close();
	});

	it('keeps tenants apart and refuses the token of another tenant', async () => {
		const gym = await open();
		const one = await gym.createTenant({ id: 'one' });
		const other = await gym.createTenant({ id: 'other' });
		const { token } = await one.mintCredential('slack');

		const reply = await other.requestHandler()({
			method: 'POST',
			url: 'https://slack.com/api/auth.test',
			headers: { authorization: `Bearer ${token}` },
		});

		expect(reply).toMatchObject({ statusCode: 401, body: { error: 'unknown_tenant' } });
	});

	it('ends the worker when the last tenant is destroyed', async () => {
		const gym = await open();
		const one = await gym.createTenant({ id: 'one' });
		const other = await gym.createTenant({ id: 'other' });

		await one.destroy();
		expect(gym.isRunning).toBe(true);
		await other.destroy();
		await gym.whenStopped();

		expect(gym.isRunning).toBe(false);
		await gym.createTenant({ id: 'again' });
		expect(gym.workerStarts).toBe(2);
	});

	it('keeps the worker for the idle time, so a new tenant in that time reuses it', async () => {
		const gym = await open({ idleTimeoutMs: 100 });
		await (await gym.createTenant({ id: 'one' })).destroy();

		await gym.createTenant({ id: 'soon' });

		expect(gym.workerStarts).toBe(1);
		expect(gym.isRunning).toBe(true);
	});

	it('ends the worker after the idle time', async () => {
		const gym = await open({ idleTimeoutMs: 20 });
		await (await gym.createTenant({ id: 'one' })).destroy();

		await new Promise((resolve) => setTimeout(resolve, 100));
		await gym.whenStopped();

		expect(gym.isRunning).toBe(false);
	});

	it('answers a destroyed tenant as the in-process Gym does, without the worker', async () => {
		const gym = await open();
		const tenant = await gym.createTenant({ id: 'gone' });
		const { token } = await tenant.mintCredential('slack');
		const handler = tenant.requestHandler();

		await tenant.destroy();
		await gym.whenStopped();

		await expect(
			handler({
				method: 'POST',
				url: 'https://slack.com/api/auth.test',
				headers: { authorization: `Bearer ${token}` },
			}),
		).resolves.toMatchObject({ statusCode: 200, body: { ok: false, error: 'invalid_auth' } });
		expect(gym.isRunning).toBe(false);
	});

	it('answers the tenants of a closed Gym and refuses a new tenant', async () => {
		const gym = await open();
		const tenant = await gym.createTenant({ id: 'closed' });
		const handler = tenant.requestHandler();

		gym.close();
		await gym.whenStopped();

		await expect(
			handler({ method: 'POST', url: 'https://mcp.linear.app/mcp', body: {} }),
		).resolves.toMatchObject({ statusCode: 401, body: { error: 'unknown_tenant' } });
		await expect(gym.createTenant({ id: 'later' })).rejects.toThrow('The Gym is closed.');
	});

	it('ends only the worker when a tenant exceeds the heap cap, and starts a new one', async () => {
		const gym = await open({ maxHeapMb: 32, limits: UNBOUNDED });
		const greedy = await gym.createTenant({ id: 'greedy' });
		const bystander = await gym.createTenant({ id: 'bystander' });
		const slack = await slackOf(greedy);
		const text = 'z'.repeat(64 * 1024);

		let failure: unknown;
		try {
			for (let i = 0; i < 10_000; i++) {
				const reply = await slack('chat.postMessage', { channel: GENERAL, text: `${i}${text}` });
				expect(bodyOf(reply).ok).toBe(true);
			}
		} catch (error) {
			failure = error;
		}

		expect(failure).toBeInstanceOf(GymWorkerExitedError);
		expect(String(failure)).toContain('heap cap of 32 MB');
		await gym.whenStopped();
		await expect(bystander.mintCredential('slack')).rejects.toBeInstanceOf(GymWorkerExitedError);

		const fresh = await gym.createTenant({ id: 'fresh' });
		const freshSlack = await slackOf(fresh);
		await expect(freshSlack('auth.test', {})).resolves.toMatchObject({ body: { ok: true } });
		expect(gym.workerStarts).toBe(2);
		await greedy.destroy();
		await bystander.destroy();
	}, 60_000);

	it('frees the memory of an ended worker for the next worker', async () => {
		const gym = await open({ limits: UNBOUNDED });
		const text = 'z'.repeat(8 * 1024);
		const rssAfter: number[] = [];
		let heldBytes = 0;

		for (let cycle = 0; cycle < 3; cycle++) {
			const tenant = await gym.createTenant({ id: `cycle-${cycle}` });
			const slack = await slackOf(tenant);
			// About 40 MB of messages in the worker heap.
			for (let i = 0; i < 5_000; i++) {
				const reply = await slack('chat.postMessage', { channel: GENERAL, text: `${i}${text}` });
				expect(bodyOf(reply).ok).toBe(true);
			}
			if (cycle === 0) heldBytes = await gym.workerHeapUsed();
			await tenant.destroy();
			await gym.whenStopped();
			rssAfter.push(process.memoryUsage().rss);
		}

		// The process keeps the pages of an ended worker for the next one, so the memory of each
		// cycle does not add up. A worker that kept its heap would add about 40 MB per cycle.
		expect(heldBytes / 1_048_576).toBeGreaterThan(30);
		const growth = (rssAfter[2] - rssAfter[0]) / 1_048_576;
		expect(growth).toBeLessThan(20);
		await expect(gym.workerHeapUsed()).resolves.toBe(0);
		expect(gym.workerStarts).toBe(3);
	}, 120_000);
});

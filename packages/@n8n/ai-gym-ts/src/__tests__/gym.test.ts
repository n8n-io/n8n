import { createAiGym, type Gym, ServiceRegistry, type Tenant } from '../index';
import { slack } from '../providers/slack/service';

const GENERAL = 'C01GENERAL1';

describe('Gym', () => {
	let gym: Gym;

	beforeEach(async () => {
		gym = await createAiGym();
	});

	afterEach(() => gym.close());

	async function post(tenant: Tenant, text: string) {
		const { token } = await tenant.mintCredential('slack');
		return await tenant.requestHandler({ services: ['slack'] })({
			method: 'POST',
			url: 'https://slack.com/api/chat.postMessage',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: { channel: GENERAL, text },
		});
	}

	async function history(tenant: Tenant) {
		const { token } = await tenant.mintCredential('slack');
		const reply = await tenant.requestHandler({ services: ['slack'] })({
			method: 'GET',
			url: `https://slack.com/api/conversations.history?channel=${GENERAL}`,
			headers: { authorization: `Bearer ${token}` },
		});
		return reply?.body as { messages: Array<{ text: string }> };
	}

	it('lists each service and its hosts in the manifest', async () => {
		const manifest = await gym.manifest();

		expect(manifest.vendors.slice(0, 2)).toEqual([
			{ slug: 'slack', hosts: ['slack.com', 'hooks.slack.com', 'files.slack.com'] },
			{ slug: 'linear', hosts: ['mcp.linear.app', 'api.linear.app'] },
		]);
		expect(manifest.vendors.map((vendor) => vendor.slug)).toEqual([
			'slack',
			'linear',
			'google-sheets',
			'google',
		]);
	});

	it('gives no reply for a host of a service that the handler does not select', async () => {
		const tenant = await gym.createTenant({ id: 'hosts' });

		const reply = await tenant.requestHandler({ services: ['slack'] })({
			method: 'POST',
			url: 'https://mcp.linear.app/mcp',
		});

		expect(reply).toBeUndefined();
		await expect(
			tenant.requestHandler()({ method: 'GET', url: 'https://example.com/' }),
		).resolves.toBeUndefined();
	});

	it('keeps the state of two tenants apart', async () => {
		const one = await gym.createTenant({ id: 'one' });
		const other = await gym.createTenant({ id: 'other' });

		await post(one, 'only in one');

		expect((await history(one)).messages.map((m) => m.text)).toEqual(['only in one']);
		expect((await history(other)).messages).toEqual([]);
	});

	it('refuses the token of another tenant as the reference Gym does', async () => {
		const one = await gym.createTenant({ id: 'one' });
		const other = await gym.createTenant({ id: 'other' });
		const slackToken = (await one.mintCredential('slack')).token;
		const linearToken = (await one.mintCredential('linear')).token;

		const slackReply = await other.requestHandler()({
			method: 'POST',
			url: 'https://slack.com/api/auth.test',
			headers: { authorization: `Bearer ${slackToken}` },
		});
		const linearReply = await other.requestHandler()({
			method: 'POST',
			url: 'https://mcp.linear.app/mcp',
			headers: { authorization: `Bearer ${linearToken}` },
			body: { jsonrpc: '2.0', id: 1, method: 'ping' },
		});

		for (const reply of [slackReply, linearReply]) {
			expect(reply).toEqual({
				statusCode: 401,
				headers: { 'content-type': 'application/json' },
				body: { error: 'unknown_tenant' },
			});
		}
	});

	it('refuses the token of a destroyed tenant on a new tenant with the same ID', async () => {
		const first = await gym.createTenant({ id: 'again' });
		const { token } = await first.mintCredential('slack');
		await first.destroy();
		const second = await gym.createTenant({ id: 'again' });

		const reply = await second.requestHandler()({
			method: 'POST',
			url: 'https://slack.com/api/auth.test',
			headers: { authorization: `Bearer ${token}` },
		});

		expect(reply).toMatchObject({ statusCode: 401, body: { error: 'unknown_tenant' } });
	});

	it('still answers a made-up token as the vendor does', async () => {
		const tenant = await gym.createTenant({ id: 'made-up' });

		const reply = await tenant.requestHandler()({
			method: 'POST',
			url: 'https://slack.com/api/auth.test',
			headers: { authorization: 'Bearer xoxb-made-up' },
		});

		expect(reply).toMatchObject({ statusCode: 200, body: { ok: false, error: 'invalid_auth' } });
	});

	it('signs with one secret for each tenant', async () => {
		const one = await gym.createTenant({ id: 'one' });
		const other = await gym.createTenant({ id: 'other' });

		const first = await one.mintCredential('slack');
		const again = await one.mintCredential('slack');
		const elsewhere = await other.mintCredential('slack');

		expect(first.signing_secret).toEqual(expect.any(String));
		expect(again.signing_secret).toBe(first.signing_secret);
		expect(again.token).not.toBe(first.token);
		expect(elsewhere.signing_secret).not.toBe(first.signing_secret);
	});

	it('resets a tenant to its seed and keeps its event log', async () => {
		const tenant = await gym.createTenant({ id: 'reset' });
		await post(tenant, 'before the reset');
		const before = await tenant.events();

		await tenant.reset();

		expect((await history(tenant)).messages).toEqual([]);
		const after = await tenant.events({ since: before.events[before.events.length - 1].seq });
		expect(after.events.map((event) => event.type)).toEqual([
			'tenant.reset',
			'chat_message.listed',
		]);
	});

	it('shows the state of a service', async () => {
		const tenant = await gym.createTenant({ id: 'state' });
		await post(tenant, 'in the state');

		const state = await tenant.state('slack');

		expect(state.messages).toEqual([
			expect.objectContaining({ channel: GENERAL, text: 'in the state' }),
		]);
	});

	it('logs each request and each change', async () => {
		const tenant = await gym.createTenant({ id: 'events' });

		await post(tenant, 'logged');

		const { events } = await tenant.events();
		expect(events).toEqual([
			expect.objectContaining({ kind: 'state_change', type: 'chat_message.sent' }),
			expect.objectContaining({
				kind: 'request',
				type: 'chat_message.sent',
				service: 'slack',
				outcome: 'success',
				request: expect.objectContaining({
					method: 'POST',
					path: '/api/chat.postMessage',
					status: 200,
				}),
			}),
		]);
	});

	it('keeps the newest 1,000 events, with their sequence numbers', async () => {
		const tenant = await gym.createTenant({ id: 'ring' });
		const { token } = await tenant.mintCredential('slack');
		const call = tenant.requestHandler({ services: ['slack'] });
		for (let i = 0; i < 1_234; i++) {
			await call({
				method: 'POST',
				url: 'https://slack.com/api/auth.test',
				headers: { authorization: `Bearer ${token}` },
			});
		}

		const { events } = await tenant.events();
		expect(events).toHaveLength(1_000);
		expect(events[0].seq).toBe(235);
		expect(events.at(-1)?.seq).toBe(1_234);
		expect((await tenant.events({ since: 1_230 })).events.map((e) => e.seq)).toEqual([
			1_231, 1_232, 1_233, 1_234,
		]);
		expect(events.at(-1)).toMatchObject({
			kind: 'request',
			type: 'person.read',
			tenant: 'ring',
			request: { method: 'POST', host: 'slack.com', path: '/api/auth.test', status: 200 },
		});

		await tenant.reset();
		expect((await tenant.events()).events.map((e) => e.seq)).toHaveLength(1_000);
	});

	it('answers 507 when the tenant is full', async () => {
		// The seed of Slack has 4 records: 2 users and 2 channels.
		const small = await createAiGym({ services: [slack], limits: { maxRecordsPerTenant: 4 } });
		const tenant = await small.createTenant({ id: 'full' });

		const reply = await post(tenant, 'one record too many');

		expect(reply).toMatchObject({ statusCode: 507, body: { error: 'gym_capacity_exceeded' } });
		small.close();
	});

	it('answers 413 for a body that is too large', async () => {
		const small = await createAiGym({ limits: { maxBodyBytes: 10 } });
		const tenant = await small.createTenant({ id: 'large' });

		const reply = await post(tenant, 'a text longer than ten bytes');

		expect(reply).toMatchObject({ statusCode: 413 });
		small.close();
	});

	it('answers a request to a destroyed tenant as the reference Gym does, without a throw', async () => {
		const tenant = await gym.createTenant({ id: 'gone' });
		const slackToken = (await tenant.mintCredential('slack')).token;
		const linearToken = (await tenant.mintCredential('linear')).token;
		const handler = tenant.requestHandler();

		await tenant.destroy();

		await expect(
			handler({
				method: 'POST',
				url: 'https://slack.com/api/auth.test',
				headers: { authorization: `Bearer ${slackToken}` },
			}),
		).resolves.toMatchObject({ statusCode: 200, body: { ok: false, error: 'invalid_auth' } });
		await expect(
			handler({ method: 'POST', url: 'https://slack.com/api/auth.test' }),
		).resolves.toMatchObject({ statusCode: 200, body: { ok: false, error: 'not_authed' } });
		await expect(
			handler({
				method: 'POST',
				url: 'https://mcp.linear.app/mcp',
				headers: { authorization: `Bearer ${linearToken}` },
				body: { jsonrpc: '2.0', id: 1, method: 'ping' },
			}),
		).resolves.toMatchObject({ statusCode: 401, body: { error: 'unknown_tenant' } });
		await expect(handler({ method: 'GET', url: 'https://example.com/' })).resolves.toBeUndefined();
		await expect(gym.createTenant({ id: 'gone' })).resolves.toBeDefined();
	});

	it('answers a request to a tenant of a closed Gym without a throw', async () => {
		const tenant = await gym.createTenant({ id: 'closed' });
		const { token } = await tenant.mintCredential('slack');
		const handler = tenant.requestHandler();

		gym.close();

		await expect(
			handler({
				method: 'POST',
				url: 'https://slack.com/api/auth.test',
				headers: { authorization: `Bearer ${token}` },
			}),
		).resolves.toMatchObject({ statusCode: 200, body: { ok: false, error: 'invalid_auth' } });
		await expect(gym.createTenant({ id: 'later' })).rejects.toThrow('The Gym is closed.');
	});

	it('gives a tenant the seed of a service on its first call, and nothing before', async () => {
		const tenant = await gym.createTenant({ id: 'lazy' });
		expect(tenant.usedBytes).toBe(0);

		await post(tenant, 'x');
		const withSlack = tenant.usedBytes;
		expect(withSlack).toBeGreaterThan(0);

		await tenant.state('linear');
		expect(tenant.usedBytes).toBeGreaterThan(withSlack);
	});

	it('shares the seed records between tenants, and copies one on its first write', async () => {
		const one = await gym.createTenant({ id: 'one' });
		const other = await gym.createTenant({ id: 'other' });
		const { token } = await one.mintCredential('linear');
		const call = one.requestHandler({ services: ['linear'] });
		const tool = async (name: string, args: Record<string, unknown>) =>
			await call({
				method: 'POST',
				url: 'https://mcp.linear.app/mcp',
				headers: { authorization: `Bearer ${token}` },
				body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
			});

		// The first issue writes the team again, with its issue count.
		await tool('save_issue', { team: 'ENG', title: 'Only in one' });
		await tool('save_issue', { team: 'ENG', title: 'Second' });

		const teamsOf = async (tenant: Tenant) =>
			(await tenant.state('linear')).teams as Array<{ key: string; issueCount: number }>;
		expect(await teamsOf(one)).toEqual([expect.objectContaining({ key: 'ENG', issueCount: 2 })]);
		expect(await teamsOf(other)).toEqual([expect.objectContaining({ key: 'ENG', issueCount: 0 })]);
		const [seededTeam] = await teamsOf(other);
		expect(Object.isFrozen(seededTeam)).toBe(true);
	});

	it('hides a deleted seed record from its tenant only', async () => {
		const one = await gym.createTenant({ id: 'one' });
		const other = await gym.createTenant({ id: 'other' });
		await one.state('slack');
		await other.state('slack');
		// No Slack method deletes a channel, so the store does it here.
		const store = (one as unknown as { store: import('../core/store').TenantStore }).store;
		const before = one.usedBytes;

		expect(store.delete('slack.channel', GENERAL)).toBe(true);

		expect(store.get('slack.channel', GENERAL)).toBeUndefined();
		expect(store.list('slack.channel').map((c) => c.id)).toEqual(['C01RANDOM01']);
		expect(one.usedBytes).toBeLessThan(before);
		expect(((await other.state('slack')).channels as unknown[]).length).toBe(2);
	});

	it('loads a lazy service on its first use, and lists it before', async () => {
		const load = vi.fn(() => slack);
		const lazy = await createAiGym({
			services: [{ slug: 'slack', hosts: ['slack.com', '*.slack-edge.com'], load }],
		});

		expect((await lazy.manifest()).vendors).toEqual([
			{ slug: 'slack', hosts: ['slack.com', '*.slack-edge.com'] },
		]);
		const tenant = await lazy.createTenant({ id: 'lazy' });
		expect(load).not.toHaveBeenCalled();
		expect(lazy.loadedServiceCount).toBe(0);

		await expect(post(tenant, 'first')).resolves.toMatchObject({ body: { ok: true } });
		await post(tenant, 'second');
		expect(load).toHaveBeenCalledTimes(1);
		expect(lazy.loadedServiceCount).toBe(1);
		lazy.close();
	});

	it('routes an exact host before a wildcard host, and a longer wildcard first', async () => {
		const service = (slug: string, hosts: string[]) => ({ ...slack, slug, hosts });
		const registry = new ServiceRegistry(
			[],
			[
				service('wide', ['*.example.com']),
				service('narrow', ['*.api.example.com']),
				service('exact', ['eu.api.example.com']),
				service('shared-a', ['shared.test']),
				service('shared-b', ['shared.test']),
			],
		);

		expect(registry.slugForHost('eu.api.example.com')).toBe('exact');
		expect(registry.slugForHost('us.api.example.com')).toBe('narrow');
		expect(registry.slugForHost('www.example.com')).toBe('wide');
		expect(registry.slugForHost('example.com')).toBeUndefined();
		expect(registry.slugForHost('shared.test')).toBe('shared-a');
		expect(registry.slugForHost('shared.test', new Set(['shared-b']))).toBe('shared-b');
		expect(registry.slugForHost('eu.api.example.com', new Set(['wide']))).toBe('wide');
		await expect(registry.forHost('eu.api.example.com')).resolves.toMatchObject({ slug: 'exact' });
	});

	it('refuses a second tenant with the same ID', async () => {
		await gym.createTenant({ id: 'twice' });

		await expect(gym.createTenant({ id: 'twice' })).rejects.toThrow('already exists');
	});
});

import { isAdminPath, isDeeperThan } from '../core/http';
import {
	CapacityExceededError,
	createAiGym,
	Gym,
	type GymRequest,
	type LazyServiceDefinition,
	type ProviderDefinition,
	type ServiceDefinition,
	ServiceRegistry,
	type Tenant,
} from '../index';

/** A small service that keeps notes and echoes what it received. */
function notesService(slug = 'notes', hosts = [`${slug}.example.com`]): ServiceDefinition {
	return {
		slug,
		hosts,
		tokenPrefix: 'nt-',
		seedRecords: () => [[`${slug}.note`, 'welcome', { id: 'welcome', text: 'hello' }]],
		mintCredential: (_context, token, secret) => ({ service: slug, token, signing_secret: secret }),
		handle: (context, request) => {
			if (request.method === 'POST') {
				const note = { id: String(context.nextSeq()), text: request.rawBody };
				if (!context.store.put(`${slug}.note`, note.id, note)) throw new CapacityExceededError();
				context.recordChange('note.created', { type: 'note', id: note.id });
			}
			const echo = {
				slug,
				path: request.path,
				fields: request.fields,
				invalid: request.invalidJson,
			};
			return {
				response: { statusCode: 200, headers: {}, body: echo },
				eventType: 'note',
				ok: true,
			};
		},
		replyWithoutTenant: () => ({ statusCode: 401, headers: {}, body: { error: 'unknown_tenant' } }),
		stateView: (context) => ({ notes: context.store.list(`${slug}.note`) }),
	};
}

const call = async (tenant: Tenant, request: GymRequest, services?: string[]) =>
	await tenant.requestHandler({ services })(request);

describe('Tenant request handler', () => {
	let gym: Gym;

	afterEach(() => gym?.close());

	it('answers a request to a host of a service, and logs it', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const tenant = await gym.createTenant();
		const reply = await call(tenant, {
			method: 'post',
			url: 'https://NOTES.example.com/v1/notes?x=1',
			body: 'buy milk',
		});
		expect(reply?.statusCode).toBe(200);
		expect(reply?.body).toMatchObject({ slug: 'notes', path: '/v1/notes' });
		expect(await tenant.state('notes')).toEqual({
			notes: [
				{ id: 'welcome', text: 'hello' },
				{ id: '1', text: 'buy milk' },
			],
		});
		const { events } = await tenant.events();
		expect(events.map((event) => [event.kind, event.type, event.request?.status])).toEqual([
			['state_change', 'note.created', undefined],
			['request', 'note', 200],
		]);
	});

	it('gives no reply for another host, an unselected service or a URL that does not parse', async () => {
		gym = await Gym.create({ services: [notesService(), notesService('memos')] });
		const tenant = await gym.createTenant();
		expect(await call(tenant, { url: 'https://other.example.com/' })).toBeUndefined();
		expect(await call(tenant, { url: 'not a url' })).toBeUndefined();
		expect(await call(tenant, {})).toBeUndefined();
		expect(await call(tenant, { url: 'https://notes.example.com/' }, ['memos'])).toBeUndefined();
		expect(await call(tenant, { url: 'https://memos.example.com/' }, ['memos'])).toBeDefined();
	});

	it('refuses the token of another tenant, and passes a made-up token to the service', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const one = await gym.createTenant();
		const two = await gym.createTenant();
		const { token } = await one.mintCredential('notes');
		const withToken = (value: string) => ({
			url: 'https://notes.example.com/',
			headers: { Authorization: `Bearer ${value}` },
		});
		expect((await call(two, withToken(token)))?.statusCode).toBe(401);
		expect((await call(two, withToken(token)))?.body).toEqual({ error: 'unknown_tenant' });
		expect((await call(one, withToken(token)))?.statusCode).toBe(200);
		expect((await call(two, withToken('made-up')))?.statusCode).toBe(200);
	});

	it('logs only the request line, not the headers, query or body', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const tenant = await gym.createTenant();
		await call(tenant, {
			method: 'POST',
			url: 'https://notes.example.com/v1?key=secret',
			headers: { authorization: 'Bearer secret' },
			body: 'secret',
		});
		const { events } = await tenant.events();
		expect(events.at(-1)?.request).toEqual({
			method: 'POST',
			host: 'notes.example.com',
			path: '/v1',
			status: 200,
		});
		expect(JSON.stringify(events)).not.toContain('secret');
	});

	it('reads the token from the header that the provider declares', async () => {
		const provider: ProviderDefinition = {
			id: 'keyed',
			title: 'Keyed',
			version: 1,
			services: [
				{ slug: 'keyed', hosts: ['keyed.example.com'], auth: { header: 'X-Api-Key', prefix: '' } },
			],
			storeNamespaces: ['keyed'],
			n8n: { nodeTypes: {}, credentialTypes: {} },
			load: async () => ({ keyed: { ...notesService('keyed'), tokenPrefix: 'KEY:' } }),
		};
		gym = await Gym.create({ providers: [provider] });
		const one = await gym.createTenant();
		const two = await gym.createTenant();
		const { token } = await one.mintCredential('keyed');
		const request = { url: 'https://keyed.example.com/', headers: { 'x-api-key': token } };
		expect((await call(two, request))?.statusCode).toBe(401);
		expect((await call(one, request))?.statusCode).toBe(200);
	});

	it('refuses a credential for a destroyed tenant', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const tenant = await gym.createTenant({ id: 'gone' });
		await tenant.destroy();
		await expect(tenant.mintCredential('notes')).rejects.toThrow('tenant gone was destroyed');
	});

	it('mints a token that names the tenant, and one secret for each tenant', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const one = await gym.createTenant();
		const two = await gym.createTenant();
		const first = await one.mintCredential('notes');
		const again = await one.mintCredential('notes');
		expect(first.token).toMatch(new RegExp(`^nt-gym_${one.key}_[0-9a-f]{32}$`));
		expect(first).toMatchObject({ header: 'authorization', prefix: 'Bearer ' });
		expect(again.signing_secret).toBe(first.signing_secret);
		expect((await two.mintCredential('notes')).signing_secret).not.toBe(first.signing_secret);
		await expect(one.mintCredential('nope')).rejects.toThrow('The Gym has no service nope.');
	});

	it('answers a destroyed tenant or a closed Gym as the reference Gym, without a throw', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const tenant = await gym.createTenant();
		const handler = tenant.requestHandler();
		await tenant.destroy();
		expect((await handler({ url: 'https://notes.example.com/' }))?.statusCode).toBe(401);
		const other = await gym.createTenant();
		gym.close();
		expect((await call(other, { url: 'https://notes.example.com/' }))?.statusCode).toBe(401);
	});

	it('answers 413 for a body that is too large, text or object', async () => {
		gym = await Gym.create({ services: [notesService()], limits: { maxBodyBytes: 100 } });
		const tenant = await gym.createTenant();
		const url = 'https://notes.example.com/';
		const text = `{"text":"${'x'.repeat(200)}"}`;
		for (const body of [text, Buffer.from(text), { text: 'x'.repeat(200) }]) {
			const reply = await call(tenant, { method: 'POST', url, body });
			expect(reply?.statusCode).toBe(413);
			expect(reply?.body).toMatchObject({ error: 'request_too_large' });
		}
		expect((await tenant.state('notes')).notes).toHaveLength(1);
	});

	it('reads a JSON body nested deeper than the limit as invalid JSON', async () => {
		gym = await Gym.create({ services: [notesService()], limits: { maxJsonDepth: 3 } });
		const tenant = await gym.createTenant();
		const url = 'https://notes.example.com/';
		const deep = { a: { b: { c: { d: 1 } } } };
		for (const body of [deep, JSON.stringify(deep)]) {
			const reply = await call(tenant, { url, body });
			expect(reply?.body).toMatchObject({ invalid: true, fields: undefined });
		}
		const flat = await call(tenant, { url, body: { a: { b: { c: 1 } } } });
		expect(flat?.body).toMatchObject({ invalid: false, fields: { a: { b: { c: 1 } } } });
		expect((await call(tenant, { url, body: '{"broken' }))?.body).toMatchObject({ invalid: true });
	});

	it('answers 507 when the tenant is full', async () => {
		gym = await Gym.create({ services: [notesService()], limits: { maxRecordsPerTenant: 1 } });
		const tenant = await gym.createTenant();
		const reply = await call(tenant, { method: 'POST', url: 'https://notes.example.com/' });
		expect(reply?.statusCode).toBe(507);
		expect(reply?.body).toEqual({ ok: false, error: 'gym_capacity_exceeded' });
	});

	it.each([
		'/_sim/tenants',
		'/_gym',
		'/_gym/',
		'/%5Fsim/tenants',
		'/%5fgym/tenants',
		'/%255Fsim/tenants',
		'/%25252525255Fgym/tenants',
		'/_SIM/tenants',
		'/_Gym/tenants',
		'//_sim/tenants',
		'///_gym',
		'/a/../_sim/tenants',
		'/%2e%2e/_gym/tenants',
		'/./_sim',
		'/a/%2e%2E/%5Fsim',
		'/%2F_sim/tenants',
		'/%5C_gym/tenants',
	])('refuses the admin path %s on a vendor host', async (path) => {
		gym = await Gym.create({ services: [notesService()] });
		const tenant = await gym.createTenant();
		const reply = await call(tenant, { url: `https://notes.example.com${path}` });
		expect(reply?.statusCode).toBe(404);
		expect(reply?.body).toMatchObject({ error: 'not_found' });
		expect(await tenant.state('notes')).toEqual({ notes: [{ id: 'welcome', text: 'hello' }] });
	});

	it('keeps the newest 1,000 events, with their sequence numbers', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const tenant = await gym.createTenant();
		for (let n = 1; n <= 1_005; n++) tenant.recordChange('note.created', { type: 'n', id: `${n}` });
		const { events } = await tenant.events();
		expect(events).toHaveLength(1_000);
		expect(events[0]).toMatchObject({ seq: 6, entity: { id: '6' } });
		expect(events[999]).toMatchObject({ seq: 1_005, entity: { id: '1005' } });
		const since = await tenant.events({ since: 1_003 });
		expect(since.events.map((event) => event.seq)).toEqual([1_004, 1_005]);
	});

	it('resets a tenant to its seed and keeps its event log', async () => {
		gym = await Gym.create({ services: [notesService()] });
		const tenant = await gym.createTenant();
		await call(tenant, { method: 'POST', url: 'https://notes.example.com/', body: 'x' });
		await tenant.reset();
		expect(await tenant.state('notes')).toEqual({ notes: [{ id: 'welcome', text: 'hello' }] });
		const types = (await tenant.events()).events.map((event) => event.type);
		expect(types).toEqual(['note.created', 'note', 'tenant.reset']);
	});
});

describe('isAdminPath', () => {
	it.each(['/', '/api/_sim', '/_simulate', '/x_sim', '/_gyms/x', '/%5Fsimx', '/%E0%A4%A'])(
		'lets %s through',
		(path) => {
			expect(isAdminPath(path)).toBe(false);
		},
	);

	it('reads a path with back slashes and dot segments', () => {
		expect(isAdminPath('\\_sim\\tenants')).toBe(true);
		expect(isAdminPath('/a/b/../../_gym')).toBe(true);
		expect(isAdminPath('/../../_sim')).toBe(true);
	});
});

describe('isDeeperThan', () => {
	it('walks a deep value without a stack overflow', () => {
		let value: unknown = 1;
		for (let n = 0; n < 100_000; n++) value = [value];
		expect(isDeeperThan(value, 32)).toBe(true);
		expect(isDeeperThan([[1]], 2)).toBe(false);
	});
});

describe('Service registry', () => {
	let gym: Gym;

	afterEach(() => gym?.close());

	it('lists each service and its hosts in the manifest, without a load', async () => {
		const load = vi.fn(() => notesService('lazy'));
		const lazy: LazyServiceDefinition = { slug: 'lazy', hosts: ['lazy.example.com'], load };
		gym = await Gym.create({ services: [notesService(), lazy] });
		const manifest = await gym.manifest();
		expect(manifest.vendors).toEqual([
			{ slug: 'notes', hosts: ['notes.example.com'] },
			{ slug: 'lazy', hosts: ['lazy.example.com'] },
		]);
		expect(manifest.providers.map((provider) => provider.id)).toEqual(['notes', 'lazy']);
		expect(manifest.providers[0]).not.toHaveProperty('load');
		expect(load).not.toHaveBeenCalled();
		expect(gym.loadedServiceCount).toBe(0);
	});

	it('loads a provider once, on the first use of a service by slug or by host', async () => {
		const loaded = vi.fn(async () => ({ a: notesService('a'), b: notesService('b') }));
		const provider: ProviderDefinition = {
			id: 'pair',
			title: 'Pair',
			version: 1,
			services: ['a', 'b'].map((slug) => ({
				slug,
				hosts: [`${slug}.example.com`],
				auth: { header: 'authorization', prefix: 'Bearer ' },
			})),
			storeNamespaces: ['a', 'b'],
			n8n: { nodeTypes: {}, credentialTypes: {} },
			load: loaded,
		};
		gym = await Gym.create({ providers: [provider] });
		const tenant = await gym.createTenant();
		await Promise.all([
			tenant.mintCredential('a'),
			call(tenant, { url: 'https://b.example.com/' }),
			tenant.state('b'),
		]);
		expect(loaded).toHaveBeenCalledTimes(1);
		expect(gym.loadedServiceCount).toBe(2);
	});

	it('routes an exact host before a wildcard host, and a longer wildcard first', async () => {
		gym = await Gym.create({
			services: [
				notesService('wide', ['*.example.com']),
				notesService('narrow', ['*.api.example.com']),
				notesService('exact', ['one.api.example.com']),
			],
		});
		const tenant = await gym.createTenant();
		const slugOf = async (host: string, services?: string[]) => {
			const reply = await call(tenant, { url: `https://${host}/` }, services);
			return (reply?.body as { slug?: string } | undefined)?.slug;
		};
		expect(await slugOf('one.api.example.com')).toBe('exact');
		expect(await slugOf('two.api.example.com')).toBe('narrow');
		expect(await slugOf('www.example.com')).toBe('wide');
		expect(await slugOf('example.com')).toBeUndefined();
		expect(await slugOf('one.api.example.com', ['wide'])).toBe('wide');
		const registry = new ServiceRegistry([], [notesService('exact', ['one.api.example.com'])]);
		expect(registry.slugForHost('ONE.API.example.com')).toBe('exact');
	});

	it('serves a shared host with the first selected service, in the order of the Gym', async () => {
		gym = await Gym.create({
			services: [
				notesService('first', ['shared.example.com']),
				notesService('second', ['shared.example.com']),
			],
		});
		const tenant = await gym.createTenant();
		const slugOf = async (services?: string[]) => {
			const reply = await call(tenant, { url: 'https://shared.example.com/' }, services);
			return (reply?.body as { slug?: string } | undefined)?.slug;
		};
		expect(await slugOf()).toBe('first');
		expect(await slugOf(['second'])).toBe('second');
	});

	it('refuses a provider that does not load a service it declares', async () => {
		const provider: ProviderDefinition = {
			id: 'broken',
			title: 'Broken',
			version: 1,
			services: [
				{ slug: 'broken', hosts: ['broken.example.com'], auth: { header: 'x', prefix: '' } },
			],
			storeNamespaces: ['broken'],
			n8n: { nodeTypes: {}, credentialTypes: {} },
			load: async () => ({}),
		};
		gym = await Gym.create({ providers: [provider] });
		const tenant = await gym.createTenant();
		await expect(tenant.mintCredential('broken')).rejects.toThrow(
			'The provider broken did not load the service broken.',
		);
	});

	it('publishes no service of a provider whose load fails, and loads it again on the next use', async () => {
		let attempt = 0;
		const load = vi.fn(async () => {
			attempt++;
			const b = attempt === 1 ? notesService('b', ['other.example.com']) : notesService('b');
			return { a: notesService('a'), b };
		});
		const provider: ProviderDefinition = {
			id: 'pair',
			title: 'Pair',
			version: 1,
			services: ['a', 'b'].map((slug) => ({
				slug,
				hosts: [`${slug}.example.com`],
				auth: { header: 'authorization', prefix: 'Bearer ' },
			})),
			storeNamespaces: ['a', 'b'],
			n8n: { nodeTypes: {}, credentialTypes: {} },
			load,
		};
		gym = await Gym.create({ providers: [provider] });
		const tenant = await gym.createTenant();
		await expect(tenant.mintCredential('a')).rejects.toThrow(
			'The provider pair loaded other hosts for the service b.',
		);
		expect(gym.loadedServiceCount).toBe(0);
		await expect(tenant.mintCredential('a')).resolves.toMatchObject({ service: 'a' });
		expect(gym.loadedServiceCount).toBe(2);
		expect(load).toHaveBeenCalledTimes(2);
	});

	it('refuses two providers with one ID, one slug or one store namespace', () => {
		expect(() => new Gym({ services: [notesService(), notesService()] })).toThrow(
			'The Gym has two providers with the ID notes.',
		);
		const sharing = (id: string, slug: string, namespace: string): ProviderDefinition => ({
			id,
			title: id,
			version: 1,
			services: [{ slug, hosts: [], auth: { header: 'authorization', prefix: '' } }],
			storeNamespaces: [namespace],
			n8n: { nodeTypes: {}, credentialTypes: {} },
			load: async () => ({}),
		});
		expect(() => new Gym({ providers: [sharing('a', 'x', 'a'), sharing('b', 'x', 'b')] })).toThrow(
			'The Gym has two services with the slug x.',
		);
		expect(() => new Gym({ providers: [sharing('a', 'x', 'n'), sharing('b', 'y', 'n')] })).toThrow(
			'The providers a and b share n.',
		);
		expect(() => new Gym({ providers: [sharing('', 'x', 'n'), sharing('b', 'y', 'n')] })).toThrow(
			'The providers  and b share n.',
		);
	});

	it.each([
		['a host of another service', 'https://other.example.com/mcp', 'mcp'],
		['a service of another provider', 'https://mcp.example.com/mcp', 'elsewhere'],
		['a URL that does not parse', 'not a url', 'mcp'],
		['a URL that is not HTTP', 'ftp://mcp.example.com/mcp', 'mcp'],
	])('refuses an MCP server on %s', (_name, url, slug) => {
		const provider: ProviderDefinition = {
			id: 'tools',
			title: 'Tools',
			version: 1,
			services: [{ slug: 'mcp', hosts: ['MCP.example.com'], auth: { header: 'x', prefix: '' } }],
			storeNamespaces: ['tools'],
			n8n: { nodeTypes: {}, credentialTypes: {}, mcpServers: { [url]: slug } },
			load: async () => ({}),
		};
		// Another provider has the service `elsewhere` on the same host.
		const other: ProviderDefinition = {
			id: 'other',
			title: 'Other',
			version: 1,
			services: [
				{ slug: 'elsewhere', hosts: ['mcp.example.com'], auth: { header: 'x', prefix: '' } },
			],
			storeNamespaces: ['other'],
			n8n: { nodeTypes: {}, credentialTypes: {} },
			load: async () => ({}),
		};
		const providers = [provider, other];
		expect(() => new Gym({ providers })).toThrow(
			`The MCP server ${url} of the provider tools is not on a host of its service ${slug}.`,
		);
		provider.n8n.mcpServers = { 'https://mcp.example.com/mcp': 'mcp' };
		expect(() => new Gym({ providers })).not.toThrow();
		// The router matches the host name without the port.
		provider.n8n.mcpServers = { 'https://mcp.example.com:8443/mcp': 'mcp' };
		expect(() => new Gym({ providers })).not.toThrow();
	});
});

describe('createAiGym', () => {
	it('creates a Gym with the given services', async () => {
		const gym = await createAiGym({ services: [notesService()] });
		expect((await gym.manifest()).vendors.map((vendor) => vendor.slug)).toEqual(['notes']);
		gym.close();
	});

	it('refuses a built-in provider that does not exist', async () => {
		await expect(createAiGym({ enabledProviders: ['nope'] })).rejects.toThrow(
			'The AI Gym has no provider nope.',
		);
	});
});

import { SeedTemplate, TenantStore } from '../core/store';
import {
	createAiGym,
	type Gym,
	type GymResponse,
	SnapshotFormatError,
	type Tenant,
	type TenantSnapshot,
} from '../index';

const GENERAL = 'C01GENERAL1';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';

/** Each call signs with the token that the tenant minted before the export. */
interface Client {
	slack(method: string, body?: unknown, query?: string): Promise<GymResponse | undefined>;
	linear(name: string, args?: Record<string, unknown>): Promise<unknown>;
	sheets(method: string, path: string, body?: unknown): Promise<GymResponse | undefined>;
}

interface Tokens {
	slack: string;
	linear: string;
	sheets: string;
}

function client(tenant: Tenant, tokens: Tokens): Client {
	const slack = tenant.requestHandler({ services: ['slack'] });
	const linear = tenant.requestHandler({ services: ['linear'] });
	const sheets = tenant.requestHandler({ services: ['google-sheets'] });
	return {
		slack: async (method, body, query = '') =>
			await slack({
				method: body === undefined ? 'GET' : 'POST',
				url: `https://slack.com/api/${method}${query}`,
				headers: { authorization: `Bearer ${tokens.slack}`, 'content-type': 'application/json' },
				body,
			}),
		linear: async (name, args = {}) => {
			const reply = await linear({
				method: 'POST',
				url: 'https://mcp.linear.app/mcp',
				headers: { authorization: `Bearer ${tokens.linear}`, 'content-type': 'application/json' },
				body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
			});
			const body = reply?.body as { result?: { content?: Array<{ text: string }> } } | undefined;
			const text = body?.result?.content?.[0]?.text ?? '';
			return JSON.parse(text) as unknown;
		},
		sheets: async (method, path, body) =>
			await sheets({
				method,
				url: `${SHEETS}${path}`,
				headers: { authorization: `Bearer ${tokens.sheets}`, 'content-type': 'application/json' },
				body,
			}),
	};
}

/** What a shared store does: the snapshot travels as a JSON string. */
function overTheWire(snapshot: unknown): unknown {
	const wire = JSON.stringify(snapshot);
	return JSON.parse(wire) as unknown;
}

describe('Tenant export and import', () => {
	let gymA: Gym;
	let gymB: Gym;
	let original: Tenant;
	let tokens: Tokens;
	let onA: Client;
	let sheetId: string;

	beforeEach(async () => {
		gymA = await createAiGym();
		gymB = await createAiGym();
		// Gym B has tenants of its own, so an import must not take the key of one of them.
		for (let n = 0; n < 3; n++) await gymB.createTenant();
		original = await gymA.createTenant({ id: 'chat-1' });
		tokens = {
			slack: (await original.mintCredential('slack')).token,
			linear: (await original.mintCredential('linear')).token,
			sheets: (await original.mintCredential('google-sheets')).token,
		};
		onA = client(original, tokens);

		for (const text of ['one', 'two', 'three']) {
			await onA.slack('chat.postMessage', { channel: GENERAL, text });
		}
		await onA.slack('conversations.create', { name: 'launch' });
		await onA.linear('save_issue', { team: 'ENG', title: 'First' });
		await onA.linear('save_issue', { team: 'ENG', title: 'Second' });
		await onA.linear('save_issue', { id: 'ENG-1', title: 'First, edited' });
		const created = await onA.sheets('POST', '', {
			properties: { title: 'Budget' },
			sheets: [{ properties: { title: 'Sheet1' } }],
		});
		sheetId = (created?.body as { spreadsheetId?: string } | undefined)?.spreadsheetId ?? '';
		await onA.sheets('PUT', `/${sheetId}/values/Sheet1!A1:B2?valueInputOption=RAW`, {
			values: [
				['a', 'b'],
				['c', 'd'],
			],
		});
	});

	afterEach(() => {
		gymA.close();
		gymB.close();
	});

	/** The reads of each service that a later turn makes. */
	async function reads(on: Client) {
		return {
			history: (await on.slack('conversations.history', undefined, `?channel=${GENERAL}`))?.body,
			channels: (await on.slack('conversations.list', undefined, ''))?.body,
			issues: await on.linear('list_issues', { team: 'ENG' }),
			issue: await on.linear('get_issue', { id: 'ENG-1' }),
			sheet: (await on.sheets('GET', `/${sheetId}/values/Sheet1!A1:B2`))?.body,
			spreadsheet: (await on.sheets('GET', `/${sheetId}`))?.body,
		};
	}

	async function moveToGymB(): Promise<Tenant> {
		const snapshot = overTheWire(await original.export());
		return await gymB.importTenant(snapshot, { id: 'chat-1' });
	}

	it('answers each read in another Gym as the original did, with the tokens it minted', async () => {
		const before = await reads(onA);

		const imported = await moveToGymB();

		expect(await reads(client(imported, tokens))).toEqual(before);
		expect((before.history as { messages: unknown[] }).messages).toHaveLength(3);
	});

	it('keeps the signing secrets, so the credentials n8n holds keep working', async () => {
		const secret = (await original.mintCredential('slack')).signing_secret;

		const imported = await moveToGymB();

		expect((await imported.mintCredential('slack')).signing_secret).toBe(secret);
	});

	it('does not reuse an ID or a timestamp on the next write', async () => {
		const imported = await moveToGymB();
		const onB = client(imported, tokens);

		const post = await onB.slack('chat.postMessage', { channel: GENERAL, text: 'four' });
		const channel = await onB.slack('conversations.create', { name: 'later' });
		const issue = await onB.linear('save_issue', { team: 'ENG', title: 'Third' });

		const history = (await onB.slack('conversations.history', undefined, `?channel=${GENERAL}`))
			?.body as { messages: Array<{ ts: string; text: string }> };
		expect(history.messages.map((message) => message.text)).toEqual([
			'four',
			'three',
			'two',
			'one',
		]);
		expect(new Set(history.messages.map((message) => message.ts)).size).toBe(4);
		expect(post?.body).toMatchObject({ ok: true });
		expect(channel?.body).toMatchObject({ ok: true, channel: { name: 'later' } });
		expect(issue).toMatchObject({ id: 'ENG-3', title: 'Third' });
		const issues = (await onB.linear('list_issues', { team: 'ENG' })) as {
			issues: Array<{ id: string }>;
		};
		expect(issues.issues.map((listed) => listed.id)).toEqual(['ENG-3', 'ENG-2', 'ENG-1']);
	});

	it('continues the event sequence with an empty log', async () => {
		const { events } = await original.events();
		const last = events[events.length - 1].seq;

		const imported = await moveToGymB();
		expect((await imported.events()).events).toEqual([]);
		await client(imported, tokens).slack('auth.test', {});

		expect((await imported.events()).events.map((event) => event.seq)).toEqual([last + 1]);
	});

	it('refuses a second live copy in one Gym, because the tokens name one tenant', async () => {
		const snapshot = overTheWire(await original.export());

		await expect(gymA.importTenant(snapshot, { id: 'copy' })).rejects.toThrow(
			'The Gym already has a tenant with the token key of tenant chat-1.',
		);
		await original.destroy();
		await expect(gymA.importTenant(snapshot)).resolves.toMatchObject({ id: 'chat-1' });
	});

	it('saves what the tenant wrote, by provider, not the shared seed records', async () => {
		const snapshot = await original.export();

		expect(snapshot.providers.map((provider) => [provider.id, provider.version])).toEqual([
			['slack', 1],
			['linear', 1],
			['google-sheets', 2],
		]);
		const slack = snapshot.providers.find((provider) => provider.id === 'slack');
		expect(slack?.seeded).toEqual(['slack']);
		expect(new Map(slack?.store.kinds).get('slack.message')).toHaveLength(3);
		expect(JSON.stringify(snapshot)).not.toContain('"random"');
	});

	it('restores the other providers and keeps the records of a provider it does not have', async () => {
		const snapshot = overTheWire(await original.export()) as TenantSnapshot;
		const linear = snapshot.providers.find((provider) => provider.id === 'linear');
		const withoutLinear = await createAiGym({ enabledProviders: ['slack', 'google-sheets'] });
		try {
			const imported = await withoutLinear.importTenant(snapshot, { id: 'chat-1' });
			const onB = client(imported, tokens);

			expect(imported.carriedProviders).toEqual(['linear']);
			const history = (await onB.slack('conversations.history', undefined, `?channel=${GENERAL}`))
				?.body as { messages: unknown[] };
			expect(history.messages).toHaveLength(3);
			await onB.slack('chat.postMessage', { channel: GENERAL, text: 'four' });

			const saved = await imported.export();
			expect(saved.providers.find((provider) => provider.id === 'linear')).toEqual(linear);
			// Back on a Gym with Linear, the issues are all there.
			const back = await gymB.importTenant(overTheWire(saved), { id: 'chat-1' });
			const issues = (await client(back, tokens).linear('list_issues', { team: 'ENG' })) as {
				issues: unknown[];
			};
			expect(issues.issues).toHaveLength(2);
		} finally {
			withoutLinear.close();
		}
	});

	it('does not serve, and keeps as they are, the records of another provider version', async () => {
		const snapshot = overTheWire(await original.export()) as TenantSnapshot;
		const slack = snapshot.providers.find((provider) => provider.id === 'slack');
		if (!slack) throw new Error('no Slack records');
		slack.version = 99;

		const imported = await gymB.importTenant(snapshot, { id: 'chat-1' });

		expect(imported.carriedProviders).toEqual(['slack']);
		await expect(client(imported, tokens).slack('auth.test', {})).resolves.toBeUndefined();
		expect((await imported.export()).providers.find((provider) => provider.id === 'slack')).toEqual(
			slack,
		);
	});

	it('fails with a clear error on another format or version', async () => {
		const snapshot = await original.export();

		const older = gymB.importTenant({ ...snapshot, version: 1 });
		await expect(older).rejects.toThrow(SnapshotFormatError);
		await expect(older).rejects.toThrow(
			'The tenant snapshot has version 1. This Gym reads version 2 only.',
		);
		await expect(gymB.importTenant({ format: 'ai-gym-tenant' })).rejects.toThrow(
			SnapshotFormatError,
		);
	});
});

describe('TenantStore snapshot', () => {
	it('keeps the deleted seed records, the write order and the counts', () => {
		const seed = new SeedTemplate([
			['channel', 'a', { name: 'a' }],
			['channel', 'b', { name: 'b' }],
			['channel', 'c', { name: 'c' }],
		]);
		const store = new TenantStore(100, 10_000);
		store.attach(seed);
		store.delete('channel', 'a');
		store.put('channel', 'b', { name: 'b2' });
		store.put('channel', 'd', { name: 'd' });
		store.delete('channel', 'c');
		store.put('channel', 'c', { name: 'c2' });

		const copy = new TenantStore(100, 10_000);
		const snapshot = overTheWire(store.snapshot()) as ReturnType<TenantStore['snapshot']>;
		expect(copy.restore(snapshot, [seed])).toBe(true);

		expect(copy.list('channel')).toEqual(store.list('channel'));
		expect(copy.get('channel', 'a')).toBeUndefined();
		expect(copy.size).toBe(store.size);
		expect(copy.byteSize).toBe(store.byteSize);
	});

	it('refuses a snapshot that does not fit, and stays empty', () => {
		const store = new TenantStore(100);
		for (let n = 0; n < 5; n++) store.put('kind', `k${n}`, { n });

		const small = new TenantStore(3);

		expect(small.restore(store.snapshot(), [])).toBe(false);
		expect(small.size).toBe(0);
	});
});

import {
	createAiGym,
	type Gym,
	type GymRequest,
	type GymResponse,
	type Tenant,
} from '../../../index';

const GENERAL = 'C01GENERAL1';

interface SlackBody {
	ok: boolean;
	ts: string;
	channel: { id: string; name: string };
	channels: Array<{ id: string; name: string }>;
	messages: Array<{ text: string; ts: string }>;
}

const bodyOf = (reply: GymResponse | undefined) => reply?.body as SlackBody;

/** Calls the Slack API of a tenant with a token that the tenant minted. */
async function slackClient(tenant: Tenant) {
	const { token } = await tenant.mintCredential('slack');
	const call = tenant.requestHandler({ services: ['slack'] });
	return async (method: string, body?: unknown, query = '') =>
		await call({
			method: body === undefined ? 'GET' : 'POST',
			url: `https://slack.com/api/${method}${query}`,
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body,
		} satisfies GymRequest);
}

describe('Slack export and import', () => {
	let source: Gym;
	let target: Gym;

	beforeEach(async () => {
		source = await createAiGym();
		target = await createAiGym();
	});

	afterEach(() => {
		source.close();
		target.close();
	});

	/** Writes to each kind of Slack record: messages, an edit, a delete and a channel. */
	async function busyTenant() {
		const tenant = await source.createTenant({ id: 'slack-export' });
		const api = await slackClient(tenant);
		const first = bodyOf(await api('chat.postMessage', { channel: GENERAL, text: 'first' }));
		const second = bodyOf(await api('chat.postMessage', { channel: GENERAL, text: 'second' }));
		await api('chat.postMessage', { channel: GENERAL, text: 'third' });
		await api('chat.update', { channel: GENERAL, ts: first.ts, text: 'first, edited' });
		await api('chat.delete', { channel: GENERAL, ts: second.ts });
		const created = bodyOf(await api('conversations.create', { name: 'releases' }));
		await api('chat.postMessage', { channel: created.channel.id, text: 'v1 is out' });
		return { tenant, api, releases: created.channel.id };
	}

	it('gives the same reads after a round trip through JSON', async () => {
		const { tenant, api, releases } = await busyTenant();
		const exported = await tenant.exportJson();

		const copy = await target.importTenant(JSON.parse(exported.json));
		const copyApi = await slackClient(copy);

		for (const [method, query] of [
			['conversations.history', `?channel=${GENERAL}`],
			['conversations.history', `?channel=${releases}`],
			['conversations.list', ''],
		] as const) {
			expect(bodyOf(await copyApi(method, undefined, query)), method).toEqual(
				bodyOf(await api(method, undefined, query)),
			);
		}
		expect(
			bodyOf(await copyApi('conversations.history', undefined, `?channel=${GENERAL}`)).messages.map(
				(message) => message.text,
			),
		).toEqual(['third', 'first, edited']);
	});

	it('answers the next writes as the original tenant does', async () => {
		const { tenant, api } = await busyTenant();
		const copy = await target.importTenant(JSON.parse((await tenant.exportJson()).json));
		const copyApi = await slackClient(copy);

		// Slack derives `ts` from the clock, so the two writes must see the same time.
		vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
		try {
			const original = bodyOf(await api('chat.postMessage', { channel: GENERAL, text: 'next' }));
			const restored = bodyOf(
				await copyApi('chat.postMessage', { channel: GENERAL, text: 'next' }),
			);

			expect(restored).toEqual(original);
		} finally {
			vi.useRealTimers();
		}
	});

	it('accepts the tokens and keeps the signing secret of the original tenant', async () => {
		const { tenant } = await busyTenant();
		const { token, signing_secret: secret } = await tenant.mintCredential('slack');
		const copy = await target.importTenant(JSON.parse((await tenant.exportJson()).json));

		const reply = await copy.requestHandler({ services: ['slack'] })({
			method: 'POST',
			url: 'https://slack.com/api/auth.test',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: {},
		});

		expect(reply?.body).toMatchObject({ ok: true });
		expect((await copy.mintCredential('slack')).signing_secret).toBe(secret);
	});

	it('exports the same JSON again after an import', async () => {
		const { tenant } = await busyTenant();
		const first = await tenant.exportJson();
		const copy = await target.importTenant(JSON.parse(first.json));

		expect((await copy.exportJson()).json).toBe(first.json);
	});
});

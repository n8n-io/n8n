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
	messages: Array<{ text: string }>;
	has_more: boolean;
	response_metadata: { next_cursor: string };
}

const bodyOf = (reply: GymResponse | undefined) => reply?.body as SlackBody;

describe('Slack', () => {
	let gym: Gym;
	let tenant: Tenant;
	let call: (request: GymRequest) => Promise<GymResponse | undefined>;
	let auth: Record<string, string>;

	beforeEach(async () => {
		gym = await createAiGym();
		tenant = await gym.createTenant({ id: 'slack' });
		const { token } = await tenant.mintCredential('slack');
		auth = { authorization: `Bearer ${token}` };
		call = tenant.requestHandler({ services: ['slack'] });
	});

	afterEach(() => gym.close());

	const api = async (method: string, body?: unknown, query = '') =>
		await call({
			method: body === undefined ? 'GET' : 'POST',
			url: `https://slack.com/api/${method}${query}`,
			headers: { ...auth, 'content-type': 'application/json' },
			body,
		});

	it('answers auth.test for the bot of the workspace', async () => {
		await expect(api('auth.test', {})).resolves.toMatchObject({
			statusCode: 200,
			body: {
				ok: true,
				url: 'https://acme.slack.com/',
				team: 'Acme',
				user: 'gymbot',
				team_id: 'T01ACME0001',
				user_id: 'U01GYMBOT01',
				bot_id: 'B01GYMBOT01',
				is_enterprise_install: false,
			},
		});
	});

	it('posts a message that a later read returns', async () => {
		const post = await api('chat.postMessage', { channel: GENERAL, text: 'Hello' });

		expect(post?.body).toMatchObject({
			ok: true,
			channel: GENERAL,
			ts: expect.stringMatching(/^\d+\.\d{6}$/),
			message: {
				type: 'message',
				text: 'Hello',
				user: 'U01GYMBOT01',
				bot_id: 'B01GYMBOT01',
				app_id: 'A01GYMAPP01',
				team: 'T01ACME0001',
				blocks: [{ type: 'rich_text', block_id: 'b0001' }],
			},
		});
		const history = await api('conversations.history', undefined, `?channel=${GENERAL}`);
		expect(history?.body).toMatchObject({
			ok: true,
			messages: [{ ts: bodyOf(post).ts, text: 'Hello' }],
			has_more: false,
			response_metadata: { next_cursor: '' },
		});
	});

	it('reads a channel by name and pages with a cursor, newest first', async () => {
		for (const text of ['one', 'two', 'three']) {
			await api('chat.postMessage', { channel: '#general', text });
		}

		const first = await api('conversations.history', undefined, `?channel=${GENERAL}&limit=2`);
		const second = await api(
			'conversations.history',
			undefined,
			`?channel=${GENERAL}&limit=2&cursor=${encodeURIComponent(bodyOf(first).response_metadata.next_cursor)}`,
		);

		expect(bodyOf(first).messages.map((m) => m.text)).toEqual(['three', 'two']);
		expect(bodyOf(first).has_more).toBe(true);
		expect(bodyOf(second).messages.map((m) => m.text)).toEqual(['one']);
		expect(bodyOf(second).has_more).toBe(false);
	});

	it('reads a form body', async () => {
		const reply = await call({
			method: 'POST',
			url: 'https://slack.com/api/chat.postMessage',
			headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded' },
			body: `channel=${GENERAL}&text=From+a+form`,
		});

		expect(reply?.body).toMatchObject({ ok: true, message: { text: 'From a form' } });
	});

	it('updates and deletes a message', async () => {
		const post = await api('chat.postMessage', { channel: GENERAL, text: 'Draft' });
		const { ts } = bodyOf(post);

		const update = await api('chat.update', { channel: GENERAL, ts, text: 'Final' });
		expect(update?.body).toMatchObject({ ok: true, text: 'Final', message: { text: 'Final' } });

		const remove = await api('chat.delete', { channel: GENERAL, ts });
		expect(remove?.body).toEqual({ ok: true, channel: GENERAL, ts });
		const history = await api('conversations.history', undefined, `?channel=${GENERAL}`);
		expect(bodyOf(history).messages).toEqual([]);
	});

	it.each([
		[{ channel: 'C0NOPE', text: 'x' }, 'channel_not_found'],
		[{ channel: GENERAL }, 'no_text'],
		[{ channel: GENERAL, text: 'x', blocks: 'not json' }, 'invalid_blocks_format'],
	])('reports the Slack error for %j', async (body, error) => {
		await expect(api('chat.postMessage', body)).resolves.toMatchObject({
			statusCode: 200,
			body: { ok: false, error },
		});
	});

	it('reports a missing or unknown token as Slack does', async () => {
		await expect(
			call({ method: 'POST', url: 'https://slack.com/api/auth.test' }),
		).resolves.toMatchObject({ body: { ok: false, error: 'not_authed' } });
		await expect(
			call({
				method: 'POST',
				url: 'https://slack.com/api/auth.test',
				headers: { authorization: 'Bearer xoxb-made-up' },
			}),
		).resolves.toMatchObject({ body: { ok: false, error: 'invalid_auth' } });
	});

	it('answers 501 for a method that the Gym does not implement yet', async () => {
		await expect(api('reactions.add', { name: 'tada' })).resolves.toMatchObject({
			statusCode: 501,
			body: { ok: false, error: 'not_implemented' },
		});
		await expect(
			call({ method: 'POST', url: 'https://hooks.slack.com/other', body: {} }),
		).resolves.toMatchObject({ statusCode: 501 });
	});

	it('creates a channel that the channel list shows, newest first', async () => {
		const created = await api('conversations.create', { name: 'launch' });

		expect(created?.body).toMatchObject({
			ok: true,
			channel: {
				id: expect.stringMatching(/^C0[0-9A-Z]{9}$/),
				name: 'launch',
				is_channel: true,
				is_private: false,
				is_member: true,
				creator: 'U01GYMBOT01',
			},
		});
		const list = await api('conversations.list', undefined, '?limit=2');
		expect(list?.body).toMatchObject({
			ok: true,
			channels: [{ name: 'launch', num_members: 1 }, { name: 'random' }],
			response_metadata: { next_cursor: Buffer.from('channel:2').toString('base64') },
		});
		const next = await api('conversations.list', undefined, '?cursor=Y2hhbm5lbDoy');
		expect(next?.body).toMatchObject({ channels: [{ name: 'general' }] });
	});

	it.each([
		[{ name: 'general' }, 'name_taken'],
		[{ name: 'Bad Name' }, 'invalid_name_specials'],
		[{}, 'invalid_name_required'],
	])('refuses conversations.create with %j as the reference Gym does', async (body, error) => {
		await expect(api('conversations.create', body)).resolves.toMatchObject({
			body: { ok: false, error },
		});
	});

	it('lists a private channel only with its type, and only to a member', async () => {
		await api('conversations.create', { name: 'secret', is_private: true });

		const publicOnly = await api('conversations.list', undefined, '');
		expect(JSON.stringify(publicOnly?.body)).not.toContain('secret');
		const both = await api('conversations.list', undefined, '?types=private_channel');
		expect(both?.body).toMatchObject({
			channels: [{ name: 'secret', is_group: true, is_private: true }],
		});
	});

	it('answers users.info for a user of the workspace', async () => {
		await expect(api('users.info', undefined, '?user=U01GYMBOT01')).resolves.toMatchObject({
			body: {
				ok: true,
				user: {
					id: 'U01GYMBOT01',
					name: 'gymbot',
					is_bot: true,
					profile: { real_name: 'Gym Bot' },
				},
			},
		});
		await expect(api('users.info', undefined, '?user=UNOPE')).resolves.toMatchObject({
			body: { ok: false, error: 'user_not_found' },
		});
	});

	describe('incoming webhook', () => {
		const hookUrl = async () =>
			((await tenant.state('slack')).incoming_webhooks as Array<{ url: string }>)[0].url;
		const hook = async (body: unknown, url?: string, contentType = 'application/json') =>
			await call({
				method: 'POST',
				url: url ?? (await hookUrl()),
				headers: { 'content-type': contentType },
				body,
			});

		it('posts to #general as the app and answers in plain text', async () => {
			const reply = await hook({ text: 'From a hook' });

			expect(reply).toEqual({
				statusCode: 200,
				headers: { 'content-type': 'text/plain; charset=utf-8' },
				body: 'ok',
			});
			const history = await api('conversations.history', undefined, `?channel=${GENERAL}`);
			expect(history?.body).toMatchObject({
				messages: [{ text: 'From a hook', subtype: 'bot_message', bot_id: 'B01GYMBOT01' }],
			});
		});

		it('reads the JSON of a form `payload` field', async () => {
			const payload = `payload=${encodeURIComponent(JSON.stringify({ text: 'From a form' }))}`;

			await expect(
				hook(payload, undefined, 'application/x-www-form-urlencoded'),
			).resolves.toMatchObject({ statusCode: 200, body: 'ok' });
		});

		it.each([
			[{}, 400, 'no_text'],
			['{bad', 400, 'invalid_payload'],
		])('answers %j with %i %s', async (body, status, text) => {
			await expect(hook(body)).resolves.toMatchObject({ statusCode: status, body: text });
		});

		it('answers 404 no_service for a URL that is not the webhook of the tenant', async () => {
			const other = await (await gym.createTenant({ id: 'other' })).state('slack');
			const otherUrl = (other.incoming_webhooks as Array<{ url: string }>)[0].url;

			await expect(hook({ text: 'x' }, otherUrl)).resolves.toMatchObject({
				statusCode: 404,
				body: 'no_service',
			});
			await expect(
				hook({ text: 'x' }, 'https://hooks.slack.com/services/T01ACME0001/B01HOOK0001/x'),
			).resolves.toMatchObject({ statusCode: 404, body: 'no_service' });
		});
	});

	it('answers unknown_method for a method of no Slack family', async () => {
		await expect(api('nothing.here', {})).resolves.toMatchObject({
			statusCode: 404,
			body: { ok: false, error: 'unknown_method' },
		});
	});
});

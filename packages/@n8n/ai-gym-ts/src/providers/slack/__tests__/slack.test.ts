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
	error?: string;
	ts: string;
	messages: Array<{ text: string; ts: string }>;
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
		await expect(api('api.test', {})).resolves.toMatchObject({ statusCode: 501 });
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
			[{ text: 'x'.repeat(8_193) }, 400, 'msg_too_long'],
			[{ blocks: 'not blocks' }, 400, 'invalid_blocks'],
			[
				{ text: 'x', blocks: Array.from({ length: 51 }, () => ({ type: 'divider' })) },
				400,
				'invalid_blocks',
			],
		])('answers %j with %i %s', async (body, status, text) => {
			await expect(hook(body)).resolves.toMatchObject({ statusCode: status, body: text });
		});

		it('stores no message for a payload that it refuses', async () => {
			await hook({ text: 'x'.repeat(8_193) });
			await hook({ blocks: 'not blocks' });

			const history = await api('conversations.history', undefined, `?channel=${GENERAL}`);
			expect(bodyOf(history).messages).toEqual([]);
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

	describe('long histories', () => {
		const RANDOM = 'C01RANDOM01';

		const history = async (query: string) =>
			bodyOf(await api('conversations.history', undefined, `?${query}`));

		/** Posts `count` messages to each channel, in turns, and gives the ts of each post. */
		const postInTurns = async (count: number, channels: string[]) => {
			const posted: Record<string, string[]> = Object.fromEntries(channels.map((c) => [c, []]));
			for (let at = 0; at < count; at++) {
				for (const channel of channels) {
					const post = await api('chat.postMessage', { channel, text: `${channel} ${at}` });
					posted[channel].push(bodyOf(post).ts);
				}
			}
			return posted;
		};

		/** Reads the whole history of a channel, page by page. */
		const readAll = async (channel: string, limit: number) => {
			const pages: string[][] = [];
			let cursor = '';
			do {
				const page = await history(
					`channel=${channel}&limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
				);
				expect(page.ok).toBe(true);
				pages.push(page.messages.map((message) => message.ts));
				cursor = page.response_metadata.next_cursor;
				expect(page.has_more).toBe(cursor !== '');
			} while (cursor);
			return pages;
		};

		it('pages through each channel in time order, newest first, with no message of another channel', async () => {
			const posted = await postInTurns(1_250, [GENERAL, RANDOM]);

			for (const channel of [GENERAL, RANDOM]) {
				const pages = await readAll(channel, 999);
				expect(pages.map((page) => page.length)).toEqual([999, 251]);
				expect(pages.flat()).toEqual([...posted[channel]].reverse());
			}
		});

		it('pages past 10,000 messages to the end of the history', async () => {
			const posted = (await postInTurns(10_050, [GENERAL]))[GENERAL];

			const pages = await readAll(GENERAL, 999);

			expect(pages).toHaveLength(11);
			expect(pages.at(-1)).toHaveLength(60);
			expect(pages.flat()).toEqual([...posted].reverse());
		});

		it('gives an empty last page for a cursor past the end', async () => {
			await postInTurns(3, [GENERAL]);
			const cursor = Buffer.from('next_ts:20000').toString('base64');

			expect(await history(`channel=${GENERAL}&cursor=${cursor}`)).toMatchObject({
				ok: true,
				messages: [],
				has_more: false,
			});
		});

		it('gives each ts once, in strictly rising order of the writes', async () => {
			const posted = await postInTurns(500, [GENERAL, RANDOM]);
			const all = [...posted[GENERAL], ...posted[RANDOM]];

			expect(new Set(all).size).toBe(all.length);
			for (const list of Object.values(posted)) {
				const micros = list.map((ts) => Number(ts.replace('.', '')));
				expect(micros.every((value, at) => at === 0 || value > micros[at - 1])).toBe(true);
			}
		});

		it('caps a page at 999 messages and uses 100 for no limit or a limit below 1', async () => {
			await postInTurns(1_100, [GENERAL]);

			expect((await history(`channel=${GENERAL}&limit=5000`)).messages).toHaveLength(999);
			expect((await history(`channel=${GENERAL}`)).messages).toHaveLength(100);
			expect((await history(`channel=${GENERAL}&limit=0`)).messages).toHaveLength(100);
		});

		it('reads a window between oldest and latest, with and without the bounds', async () => {
			const ts = (await postInTurns(10, [GENERAL]))[GENERAL];
			const texts = async (query: string) =>
				(await history(`channel=${GENERAL}&${query}`)).messages.map((m) => m.text);

			expect(await texts(`oldest=${ts[2]}&latest=${ts[6]}`)).toEqual([
				`${GENERAL} 5`,
				`${GENERAL} 4`,
				`${GENERAL} 3`,
			]);
			expect(await texts(`oldest=${ts[2]}&latest=${ts[6]}&inclusive=true`)).toEqual([
				`${GENERAL} 6`,
				`${GENERAL} 5`,
				`${GENERAL} 4`,
				`${GENERAL} 3`,
				`${GENERAL} 2`,
			]);
			expect(await texts(`oldest=${ts[7]}`)).toEqual([`${GENERAL} 9`, `${GENERAL} 8`]);
			expect(await texts(`latest=${ts[1]}`)).toEqual([`${GENERAL} 0`]);
		});

		it('pages a window with a cursor and stops at its end', async () => {
			const ts = (await postInTurns(30, [GENERAL]))[GENERAL];
			const window = `channel=${GENERAL}&oldest=${ts[4]}&latest=${ts[25]}&limit=8`;

			const first = await history(window);
			const second = await history(
				`${window}&cursor=${encodeURIComponent(first.response_metadata.next_cursor)}`,
			);
			const third = await history(
				`${window}&cursor=${encodeURIComponent(second.response_metadata.next_cursor)}`,
			);

			expect([...first.messages, ...second.messages, ...third.messages].map((m) => m.ts)).toEqual(
				ts.slice(5, 25).reverse(),
			);
			expect(third.messages).toHaveLength(4);
			expect(third.has_more).toBe(false);
		});

		it('leaves thread replies and deleted messages out of the history', async () => {
			const ts = (await postInTurns(5, [GENERAL]))[GENERAL];
			await api('chat.postMessage', { channel: GENERAL, text: 'reply', thread_ts: ts[0] });
			await api('chat.delete', { channel: GENERAL, ts: ts[2] });

			const pages = await readAll(GENERAL, 2);

			expect(pages).toEqual([
				[ts[4], ts[3]],
				[ts[1], ts[0]],
			]);
		});

		it.each([
			['cursor=nope', 'invalid_cursor'],
			['oldest=yesterday', 'invalid_ts_oldest'],
			['latest=1.2.3', 'invalid_ts_latest'],
		])('reports %s as %s', async (query, error) => {
			expect(await history(`channel=${GENERAL}&${query}`)).toMatchObject({ ok: false, error });
		});

		it('reports channel_not_found for a channel that does not exist', async () => {
			expect(await history('channel=C0NOPE')).toMatchObject({
				ok: false,
				error: 'channel_not_found',
			});
		});
	});

	it('answers unknown_method for a method of no Slack family', async () => {
		await expect(api('nothing.here', {})).resolves.toMatchObject({
			statusCode: 404,
			body: { ok: false, error: 'unknown_method' },
		});
	});
});

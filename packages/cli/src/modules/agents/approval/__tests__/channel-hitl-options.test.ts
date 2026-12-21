import { mock } from 'vitest-mock-extended';
import type { HttpRequestClient } from '@n8n/backend-network';
import { slackHitl } from '../../integrations/platforms/slack/slack-hitl';
import { discordHitl } from '../../integrations/platforms/discord/discord-hitl';
import { listReviewRecipients } from '../../integrations/channel-hitl';

it('allocates the page limit and resumes an unstarted recipient list', async () => {
	const load = vi.fn().mockImplementation(async (kind: string) => ({
		options: [{ id: kind, name: kind }],
	}));
	const first = await listReviewRecipients(undefined, load, 1);
	expect(load.mock.calls).toEqual([['channel', undefined, 1]]);
	expect(first.options.map((entry) => entry.kind)).toEqual(['channel']);
	expect(first.nextCursor).toBeDefined();

	const second = await listReviewRecipients(first.nextCursor, load, 1);
	expect(load.mock.calls).toEqual([
		['channel', undefined, 1],
		['user', undefined, 1],
	]);
	expect(second.options.map((entry) => entry.kind)).toEqual(['user']);
	expect(second.nextCursor).toBeUndefined();
});

it('returns the rest of Discord channels on the next destination page', async () => {
	const httpClient = mock<HttpRequestClient>();
	const channels = Array.from({ length: 23 }, (_, index) => ({
		id: String(index + 1),
		name: `channel-${index + 1}`,
		type: 0,
	}));
	httpClient.request.mockImplementation(async ({ url }) =>
		String(url).includes('/channels?') ? channels : [],
	);
	const context = {
		httpClient,
		credential: { botToken: 'test' },
		query: {
			channel: 'discord',
			credentialId: 'credential',
			field: 'recipient',
			guildId: '42',
			query: '',
		},
	} as const;
	const first = await discordHitl.listOptions(context);
	const second = await discordHitl.listOptions({
		...context,
		query: { ...context.query, cursor: first.nextCursor },
	});
	expect(first.options).toHaveLength(10);
	expect([...first.options, ...second.options].map(({ id }) => id)).toEqual(
		channels.map(({ id }) => id),
	);
	expect(second.nextCursor).toBeUndefined();
});

it('fills a Slack destination page across sparse provider pages and resumes without skipping matches', async () => {
	const httpClient = mock<HttpRequestClient>();
	httpClient.request.mockImplementation(async (request) => {
		const url = String(request.url);
		if (url.includes('users.conversations'))
			return {
				ok: true,
				channels: [{ id: 'C1', name: 'approvals' }],
			};
		return url.includes('cursor=next')
			? {
					ok: true,
					members: [
						{ id: 'B1', name: 'Bot', is_bot: true },
						...Array.from({ length: 25 }, (_, index) => ({
							id: `U${index + 2}`,
							name: `Reviewer ${index + 2}`,
						})),
					],
				}
			: {
					ok: true,
					members: [{ id: 'U1', name: 'Reviewer' }],
					response_metadata: { next_cursor: 'next' },
				};
	});
	const context = {
		httpClient,
		credential: { accessToken: 'test' },
		query: { channel: 'slack', credentialId: 'credential', field: 'recipient', query: '' },
	} as const;
	const first = await slackHitl.listOptions(context);
	expect(first.options.map(({ id }) => id)).toEqual([
		'C1',
		...Array.from({ length: 19 }, (_, index) => `U${index + 1}`),
	]);
	expect(first.nextCursor).toBeDefined();
	expect(httpClient.request).toHaveBeenCalledTimes(3);
	httpClient.request.mockClear();

	const second = await slackHitl.listOptions({
		...context,
		query: { ...context.query, cursor: first.nextCursor },
	});
	expect(second.options.map(({ id }) => id)).toEqual(
		Array.from({ length: 7 }, (_, index) => `U${index + 20}`),
	);
	expect(second.nextCursor).toBeUndefined();
	expect(httpClient.request).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			url: expect.stringContaining('users.list?limit=200&cursor=next'),
			disableFollowRedirect: true,
		}),
	);
});

it.each(['approval', 'chat-access'] as const)(
	'only lists channels the Slack bot joined for %s',
	async (purpose) => {
		const httpClient = mock<HttpRequestClient>();
		httpClient.request.mockImplementation(async ({ url }) => {
			const request = new URL(String(url));
			if (request.pathname === '/api/users.list') return { ok: true, members: [] };
			if (request.pathname !== '/api/users.conversations') {
				return { ok: true, channels: [{ id: 'C3', name: 'unjoined', is_member: false }] };
			}
			expect(request.searchParams.get('types')).toBe('public_channel,private_channel');
			expect(request.searchParams.get('exclude_archived')).toBe('true');
			expect(request.searchParams.has('user')).toBe(false);
			return {
				ok: true,
				channels: [
					{ id: 'C1', name: 'testing' },
					{ id: 'C2', name: 'michael-d-testing', is_private: true },
				],
			};
		});
		const result = await slackHitl.listOptions({
			httpClient,
			credential: { accessToken: 'test' },
			query: { channel: 'slack', credentialId: 'credential', field: 'recipient', query: 'testing' },
			purpose,
		});

		expect(result.options).toEqual([
			{ id: 'C1', name: '#testing', kind: 'channel' },
			{ id: 'C2', name: '#michael-d-testing', kind: 'channel' },
		]);
		expect(httpClient.request).toHaveBeenCalledTimes(2);
	},
);

it('returns one Slack page per recipient kind for chat access and resumes at the next private channel page', async () => {
	const httpClient = mock<HttpRequestClient>();
	httpClient.request.mockImplementation(async ({ url }) => {
		const params = new URL(String(url));
		if (params.pathname.endsWith('/users.list')) return { ok: true, members: [] };
		expect(params.searchParams.get('types')).toBe('public_channel,private_channel');
		return params.searchParams.get('cursor') === 'next'
			? { ok: true, channels: [{ id: 'C2', name: 'private-testing', is_private: true }] }
			: {
					ok: true,
					channels: [],
					response_metadata: { next_cursor: 'next' },
				};
	});
	const context = {
		httpClient,
		credential: { accessToken: 'test' },
		query: { channel: 'slack', credentialId: 'credential', field: 'recipient', query: '' },
		purpose: 'chat-access',
	} as const;
	const first = await slackHitl.listOptions(context);
	expect(first).toEqual({ options: [], nextCursor: JSON.stringify({ channel: 'next' }) });
	expect(httpClient.request).toHaveBeenCalledTimes(2);
	expect(
		await slackHitl.listOptions({
			...context,
			query: { ...context.query, cursor: first.nextCursor },
		}),
	).toEqual({
		options: [{ id: 'C2', name: '#private-testing', kind: 'channel' }],
		nextCursor: undefined,
	});
	expect(httpClient.request).toHaveBeenCalledTimes(3);
});

it('reports an expired chat-access cursor so the picker can restart paging', async () => {
	const httpClient = mock<HttpRequestClient>();
	httpClient.request.mockResolvedValue({ ok: false, error: 'invalid_cursor' });
	await expect(
		slackHitl.listOptions({
			httpClient,
			credential: { accessToken: 'test' },
			query: {
				channel: 'slack',
				credentialId: 'credential',
				field: 'recipient',
				query: '',
				cursor: JSON.stringify({ channel: 'expired' }),
			},
			purpose: 'chat-access',
		}),
	).rejects.toMatchObject({ httpStatusCode: 409, meta: { slackCursorExpired: true } });
});

it.each([429, 403])('handles Slack HTTP %s while searching for recipients', async (status) => {
	const httpClient = mock<HttpRequestClient>();
	const error = Object.assign(new Error('Slack request failed'), { response: { status } });
	httpClient.request.mockRejectedValue(error);
	const result = slackHitl.listOptions({
		httpClient,
		credential: { accessToken: 'test' },
		query: { channel: 'slack', credentialId: 'credential', field: 'recipient', query: 'sam' },
	});
	if (status === 429) {
		await expect(result).rejects.toMatchObject({ httpStatusCode: 429 });
	} else {
		await expect(result).rejects.toBe(error);
	}
});

it('searches the next Slack page when the first has no matches', async () => {
	const httpClient = mock<HttpRequestClient>();
	httpClient.request.mockImplementation(async ({ url }) =>
		String(url).includes('cursor=page-two')
			? { ok: true, members: [{ id: 'U2', name: 'two' }] }
			: String(url).includes('users.list')
				? {
						ok: true,
						members: [{ id: 'U1', name: 'one' }],
						response_metadata: { next_cursor: 'page-two' },
					}
				: { ok: true, channels: [] },
	);
	expect(
		await slackHitl.listOptions({
			httpClient,
			credential: { accessToken: 'test' },
			query: { channel: 'slack', credentialId: 'credential', field: 'recipient', query: 'two' },
		}),
	).toEqual({ options: [{ id: 'U2', name: 'two', kind: 'user' }], nextCursor: undefined });
});

it('combines Discord text channels and people from the selected server', async () => {
	const httpClient = mock<HttpRequestClient>();
	httpClient.request.mockImplementation(async ({ url }) =>
		String(url).includes('/members?')
			? [
					{ user: { id: '1', username: 'reviewer' } },
					{ user: { id: '2', username: 'bot', bot: true } },
				]
			: String(url).includes('/channels?')
				? [
						{ id: '3', name: 'approvals', type: 0 },
						{ id: '4', name: 'voice', type: 2 },
					]
				: [{ id: '42', name: 'Server' }],
	);
	const context = {
		httpClient,
		credential: { botToken: 'test' },
		query: { channel: 'discord', credentialId: 'credential', field: 'guild', query: '' },
	} as const;
	expect(await discordHitl.listOptions(context)).toMatchObject({
		options: [{ id: '42', name: 'Server' }],
	});
	expect(
		await discordHitl.listOptions({
			...context,
			query: { ...context.query, field: 'recipient', guildId: '42' },
		}),
	).toEqual({
		options: [
			{ id: '3', name: '#approvals', kind: 'channel' },
			{ id: '1', name: 'reviewer', kind: 'user' },
		],
		nextCursor: undefined,
	});
});

it('rejects malformed destination cursors before contacting a platform', async () => {
	const httpClient = mock<HttpRequestClient>();
	await expect(
		slackHitl.listOptions({
			httpClient,
			credential: {},
			query: {
				channel: 'slack',
				credentialId: 'credential',
				field: 'recipient',
				query: '',
				cursor: 'invalid',
			},
		}),
	).rejects.toThrow('Invalid destination page');
	expect(httpClient.request).not.toHaveBeenCalled();
});

it('pages Discord servers after a full page of 20 rows', async () => {
	const httpClient = mock<HttpRequestClient>();
	const fullPage = Array.from({ length: 20 }, (_, index) => ({
		id: String(index + 1),
		name: `Server ${index + 1}`,
	}));
	httpClient.request.mockImplementation(async ({ url }) =>
		String(url).includes('after=20') ? [{ id: '21', name: 'Last server' }] : fullPage,
	);
	const context = {
		httpClient,
		credential: { botToken: 'test' },
		query: { channel: 'discord', credentialId: 'credential', field: 'guild', query: '' },
	} as const;

	const first = await discordHitl.listOptions(context);
	expect(first.options).toHaveLength(20);
	expect(first.nextCursor).toBe('20');

	const second = await discordHitl.listOptions({
		...context,
		query: { ...context.query, cursor: first.nextCursor },
	});
	expect(second).toEqual({ options: [{ id: '21', name: 'Last server' }], nextCursor: undefined });
	expect(httpClient.request).toHaveBeenLastCalledWith(
		expect.objectContaining({
			url: 'https://discord.com/api/v10/users/@me/guilds?limit=20&after=20',
		}),
	);
});

it.each([
	['server', { field: 'guild', cursor: 'next' }],
	['destination', { field: 'recipient', guildId: '42', cursor: JSON.stringify({ user: 'next' }) }],
] as const)('rejects a non-numeric Discord %s cursor before any request', async (_label, query) => {
	const httpClient = mock<HttpRequestClient>();
	await expect(
		discordHitl.listOptions({
			httpClient,
			credential: { botToken: 'test' },
			query: { channel: 'discord', credentialId: 'credential', query: '', ...query },
		}),
	).rejects.toThrow('Invalid Discord page');
	expect(httpClient.request).not.toHaveBeenCalled();
});

it('returns Discord channels when the bot cannot list server members', async () => {
	const httpClient = mock<HttpRequestClient>();
	httpClient.request.mockImplementation(async ({ url }) => {
		if (String(url).includes('/members?'))
			throw Object.assign(new Error('Missing Access'), { response: { status: 403 } });
		return [{ id: '3', name: 'approvals', type: 0 }];
	});

	expect(
		await discordHitl.listOptions({
			httpClient,
			credential: { botToken: 'test' },
			query: {
				channel: 'discord',
				credentialId: 'credential',
				field: 'recipient',
				guildId: '42',
				query: '',
			},
		}),
	).toEqual({ options: [{ id: '3', name: '#approvals', kind: 'channel' }], nextCursor: undefined });
});

it('searches Discord members by name without listing server members', async () => {
	const httpClient = mock<HttpRequestClient>();
	httpClient.request.mockImplementation(async ({ url }) => {
		const request = new URL(String(url));
		if (request.pathname.endsWith('/members'))
			throw Object.assign(new Error('Missing Access'), { response: { status: 403 } });
		if (request.pathname.endsWith('/members/search'))
			return [
				{ nick: 'On-call reviewer', user: { id: '1', username: 'alex' } },
				{ user: { id: '2', username: 'alex-bot', bot: true } },
			];
		return [{ id: '3', name: 'approvals', type: 0 }];
	});
	const context = {
		httpClient,
		credential: { botToken: 'test' },
		query: {
			channel: 'discord',
			credentialId: 'credential',
			field: 'recipient',
			guildId: '42',
			query: '',
		},
	} as const;

	expect(
		await discordHitl.listOptions({ ...context, query: { ...context.query, query: '@Alex' } }),
	).toEqual({
		options: [{ id: '1', name: 'On-call reviewer', kind: 'user' }],
		nextCursor: undefined,
	});
	expect(httpClient.request).toHaveBeenCalledWith(
		expect.objectContaining({
			url: 'https://discord.com/api/v10/guilds/42/members/search?limit=10&query=alex',
		}),
	);
	expect(httpClient.request).not.toHaveBeenCalledWith(
		expect.objectContaining({ url: expect.stringContaining('/members?') }),
	);
});

it('fails the Discord lookup on other member errors', async () => {
	const httpClient = mock<HttpRequestClient>();
	httpClient.request.mockImplementation(async ({ url }) => {
		if (String(url).includes('/members?'))
			throw Object.assign(new Error('Unauthorized'), { response: { status: 401 } });
		return [];
	});

	await expect(
		discordHitl.listOptions({
			httpClient,
			credential: { botToken: 'test' },
			query: {
				channel: 'discord',
				credentialId: 'credential',
				field: 'recipient',
				guildId: '42',
				query: '',
			},
		}),
	).rejects.toThrow('Unauthorized');
});

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { HttpGuardRouter, type HttpGuardRouterDeps } from '../http-router';
import { GOOGLE_SHEETS_PROFILE } from '../google-sheets-profile';
import { GMAIL_PROFILE, OUTLOOK_PROFILE, TELEGRAM_PROFILE } from '../http-profiles';
import type { McpCaller } from '../mcp-upstream';
import type { CapturedRequest } from '../network';
import { ReplayRecording, ReplaySession, readKey } from '../replay-store';
import { currentRequestContext } from '../request-context';

const result = (body: unknown, status = 200): CallToolResult => ({
	isError: status >= 400,
	content: [{ type: 'text', text: JSON.stringify(body) }],
	_meta: { status, contentType: 'application/json' },
});

const request = (method: string, path: string, body?: unknown, host = 'www.googleapis.com') =>
	({
		method,
		url: new URL(`https://${host}${path}`),
		headers: { authorization: 'Bearer real-token' },
		body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
	}) satisfies CapturedRequest;

const LIST = '/gmail/v1/users/me/messages';
const ID = '1a1f32cf20c4c2fb';

function setup(over: Partial<HttpGuardRouterDeps> = {}) {
	const upstream = {
		listTools: vi.fn(async () => []),
		callTool: vi.fn(async (..._a: unknown[]) => result({ messages: [{ id: 'real1' }] })),
	};
	const gym = {
		listTools: vi.fn(async () => []),
		callTool: vi.fn(async (..._a: unknown[]) => result({ messages: [{ id: ID }] })),
	};
	const hydrator = {
		hydrate: vi.fn(async (..._a: unknown[]) => {}),
		hydrateWrite: vi.fn(async (..._a: unknown[]) => {}),
		noteWrite: vi.fn(),
	};
	const router = new HttpGuardRouter({
		upstream: upstream as unknown as McpCaller,
		gym: gym as unknown as McpCaller,
		hydrator,
		profile: GMAIL_PROFILE,
		...over,
	});
	return { router, upstream, gym, hydrator };
}

describe('HttpGuardRouter', () => {
	it('refuses a host that has no vendor file, and calls nothing', async () => {
		const { router, upstream, gym } = setup();

		const res = await router.handle(request('GET', '/x', undefined, 'example.com'));

		expect(res.status).toBe(403);
		expect(upstream.callTool).not.toHaveBeenCalled();
		expect(gym.callTool).not.toHaveBeenCalled();
	});

	it('refuses another Google API on the same host', async () => {
		const { router, upstream, gym } = setup();

		const res = await router.handle(request('GET', '/tasks/v1/users/@me/lists'));

		expect(res.status).toBe(403);
		expect(upstream.callTool).not.toHaveBeenCalled();
		expect(gym.callTool).not.toHaveBeenCalled();
	});

	it('sends a write only to the gym and never to the real service', async () => {
		const { router, upstream, gym, hydrator } = setup();
		gym.callTool.mockResolvedValueOnce(result({ id: 'gym-sent', threadId: 'gym-sent' }));

		const res = await router.handle(request('POST', `${LIST}/send`, { raw: 'abc' }));

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ id: 'gym-sent', threadId: 'gym-sent' });
		expect(upstream.callTool).toHaveBeenCalledTimes(0);
		expect(gym.callTool).toHaveBeenCalledTimes(1);
		expect(gym.callTool.mock.calls[0][0]).toBe('write_post_messages_send');
		expect(hydrator.hydrateWrite).not.toHaveBeenCalled();
		expect(hydrator.noteWrite).toHaveBeenCalledTimes(1);
	});

	it.each([204, 205, 304])(
		'answers a write of the gym with status %i and no body',
		async (status) => {
			const { router, gym } = setup();
			gym.callTool.mockResolvedValueOnce({
				content: [{ type: 'text', text: '' }],
				_meta: { status, contentType: 'application/json' },
			});

			const res = await router.handle(request('DELETE', `${LIST}/${ID}`));

			expect(res.status).toBe(status);
			expect(await res.text()).toBe('');
		},
	);

	it.each(['PUT', 'PATCH', 'DELETE', 'POST'])(
		'never lets a %s reach the real service',
		async (method) => {
			const { router, upstream } = setup();

			await router.handle(request(method, `${LIST}/${ID}`, method === 'DELETE' ? undefined : {}));

			expect(upstream.callTool).not.toHaveBeenCalled();
		},
	);

	it('reads the real service, hydrates the gym, and answers from the gym', async () => {
		const { router, upstream, gym, hydrator } = setup();

		const res = await router.handle(request('GET', LIST));

		expect(upstream.callTool).toHaveBeenCalledTimes(1);
		expect(upstream.callTool.mock.calls[0][0]).toBe('read_list_messages');
		expect(hydrator.hydrate).toHaveBeenCalledTimes(1);
		expect(hydrator.hydrate.mock.calls[0][0]).toBe('read_list_messages');
		expect(gym.callTool).toHaveBeenCalledTimes(1);
		expect(await res.json()).toEqual({ messages: [{ id: ID }] });
	});

	it('hydrates before the gym answers', async () => {
		const order: string[] = [];
		const { router, gym, hydrator } = setup();
		hydrator.hydrate.mockImplementation(async () => {
			order.push('hydrate');
		});
		gym.callTool.mockImplementation(async () => {
			order.push('gym');
			return result({});
		});

		await router.handle(request('GET', LIST));

		expect(order).toEqual(['hydrate', 'gym']);
	});

	it('answers from the gym when the real read fails, without hydration', async () => {
		const { router, upstream, gym, hydrator } = setup();
		upstream.callTool.mockResolvedValueOnce(result({ error: 'not found' }, 404));

		const res = await router.handle(request('GET', `${LIST}/${ID}`));

		expect(hydrator.hydrate).not.toHaveBeenCalled();
		expect(gym.callTool).toHaveBeenCalledTimes(1);
		expect(res.status).toBe(200);
	});

	it('answers from the gym when the real read throws', async () => {
		const { router, upstream, gym } = setup();
		upstream.callTool.mockRejectedValueOnce(new Error('network down'));

		const res = await router.handle(request('GET', LIST));

		expect(gym.callTool).toHaveBeenCalledTimes(1);
		expect(res.status).toBe(200);
	});

	it('returns the error status of the gym as it is', async () => {
		const { router, gym } = setup();
		gym.callTool.mockResolvedValueOnce(result({ error: { code: 404 } }, 404));

		const res = await router.handle(request('GET', `${LIST}/${ID}`));

		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: { code: 404 } });
	});

	it('skips the real read for an id that the gym made', async () => {
		const { router, upstream, gym } = setup();
		await router.handle(request('GET', LIST));
		upstream.callTool.mockClear();

		await router.handle(request('GET', `${LIST}/${ID}`));

		expect(upstream.callTool).not.toHaveBeenCalled();
		expect(gym.callTool).toHaveBeenCalledTimes(2);
	});

	it('hydrates a write that names a message the gym did not make, before the gym call', async () => {
		const order: string[] = [];
		const { router, gym, hydrator } = setup();
		hydrator.hydrateWrite.mockImplementation(async () => {
			order.push('hydrateWrite');
		});
		gym.callTool.mockImplementation(async () => {
			order.push('gym');
			return result({});
		});

		await router.handle(
			request('POST', `${LIST}/1b2e43df31d5d3ac/modify`, { addLabelIds: ['STARRED'] }),
		);

		expect(order).toEqual(['hydrateWrite', 'gym']);
	});

	it('does not hydrate a write on a message that the gym made', async () => {
		const { router, hydrator } = setup();
		await router.handle(request('GET', LIST));

		await router.handle(request('POST', `${LIST}/${ID}/modify`, { addLabelIds: ['STARRED'] }));

		expect(hydrator.hydrateWrite).not.toHaveBeenCalled();
	});

	it('still calls the gym when the hydration of a write fails', async () => {
		const { router, gym, hydrator } = setup();
		hydrator.hydrateWrite.mockRejectedValueOnce(new Error('model failed'));

		await router.handle(request('POST', `${LIST}/1b2e43df31d5d3ac/modify`, {}));

		expect(gym.callTool).toHaveBeenCalledTimes(1);
	});

	it('still answers when the hydration of a read fails', async () => {
		const { router, hydrator } = setup();
		hydrator.hydrate.mockRejectedValueOnce(new Error('model failed'));

		const res = await router.handle(request('GET', LIST));

		expect(res.status).toBe(200);
	});

	it('does not hydrate a label list that has only system labels', async () => {
		const { router, upstream, hydrator } = setup();
		upstream.callTool.mockResolvedValueOnce(result({ labels: [{ id: 'INBOX', type: 'system' }] }));

		await router.handle(request('GET', '/gmail/v1/users/me/labels'));

		expect(hydrator.hydrate).not.toHaveBeenCalled();
	});

	it('returns 502 when the gym cannot be reached', async () => {
		const { router, gym } = setup();
		gym.callTool.mockRejectedValueOnce(new Error('connect refused'));

		const res = await router.handle(request('POST', `${LIST}/send`, {}));

		expect(res.status).toBe(502);
	});

	it('gives the real reads the credential and the host of the request', async () => {
		const { router, upstream, hydrator } = setup();
		const seen: unknown[] = [];
		hydrator.hydrate.mockImplementationOnce(async () => {
			seen.push(currentRequestContext());
		});
		upstream.callTool.mockImplementationOnce(async () => {
			seen.push(currentRequestContext());
			return result({ messages: [] });
		});

		await router.handle(request('GET', LIST, undefined, 'gmail.googleapis.com'));

		for (const context of seen) {
			expect(context).toEqual({
				authorization: 'Bearer real-token',
				origin: 'https://gmail.googleapis.com',
			});
		}
	});

	it('keeps the credential of each request when two requests run at the same time', async () => {
		const { router, hydrator } = setup();
		const seen: Record<string, string | undefined> = {};
		hydrator.hydrate.mockImplementation(async () => {
			const before = currentRequestContext().authorization ?? 'none';
			await new Promise((resolve) => setTimeout(resolve, before === 'Bearer a' ? 20 : 1));
			seen[before] = currentRequestContext().authorization;
		});
		const withToken = (token: string) => ({
			...request('GET', LIST),
			headers: { authorization: token },
		});

		await Promise.all([router.handle(withToken('Bearer a')), router.handle(withToken('Bearer b'))]);

		expect(seen).toEqual({ 'Bearer a': 'Bearer a', 'Bearer b': 'Bearer b' });
	});

	it('answers an error result without a status as 500 with a JSON content type', async () => {
		const bare: CallToolResult = { isError: true, content: [{ type: 'text', text: '{"e":1}' }] };
		const { router, gym } = setup();
		gym.callTool.mockResolvedValueOnce(bare);

		const res = await router.handle(request('GET', `${LIST}/${ID}`));

		expect(res.status).toBe(500);
		expect(res.headers.get('content-type')).toBe('application/json');
	});

	it('sends a real read without a credential when the request has none', async () => {
		const { router, upstream } = setup();
		let authorization: string | undefined = 'unset';
		upstream.callTool.mockImplementationOnce(async () => {
			authorization = currentRequestContext().authorization;
			return result({ messages: [] });
		});

		await router.handle({ ...request('GET', LIST), headers: {} });

		expect(authorization).toBeUndefined();
	});

	it('returns a 401 of the real read to the node, so that the node refreshes its token', async () => {
		const { router, upstream, gym, hydrator } = setup();
		upstream.callTool.mockResolvedValueOnce(result({ error: 'expired' }, 401));

		const res = await router.handle(request('GET', LIST));

		expect(res.status).toBe(401);
		expect(gym.callTool).not.toHaveBeenCalled();
		expect(hydrator.hydrate).not.toHaveBeenCalled();
	});

	it('answers a gym 204 without a body', async () => {
		const { router, gym } = setup();
		gym.callTool.mockResolvedValueOnce({ content: [], _meta: { status: 204 } });
		const res = await router.handle(request('DELETE', `${LIST}/${ID}`));
		expect(res.status).toBe(204);
		expect(await res.text()).toBe('');
	});
});

describe('HttpGuardRouter with ids of another vendor', () => {
	it('skips the real read for an id that a router of the same tenant made', async () => {
		const gymIds = new Set<string>(['1gymMade0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2xyz']);
		const { router, upstream, gym } = setup({ gymIds });

		await router.handle(request('GET', `${LIST}/1gymMade0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2xyz`));

		expect(upstream.callTool).not.toHaveBeenCalled();
		expect(gym.callTool).toHaveBeenCalledTimes(1);
	});

	it('writes the ids that it made into the shared set', async () => {
		const gymIds = new Set<string>();
		const { router, gym } = setup({ gymIds });
		gym.callTool.mockResolvedValueOnce(result({ id: 'newGymObject123456' }));

		await router.handle(request('POST', `${LIST}/send`, { raw: 'abc' }));

		expect(gymIds.has('newGymObject123456')).toBe(true);
	});
});

describe('HttpGuardRouter real read failures', () => {
	it.each([403, 500, 503])('returns a %i of the real read to the node', async (status) => {
		const { router, upstream, gym, hydrator } = setup();
		upstream.callTool.mockResolvedValueOnce(result({ error: 'failed' }, status));

		const res = await router.handle(request('GET', LIST));

		expect(res.status).toBe(status);
		expect(gym.callTool).not.toHaveBeenCalled();
		expect(hydrator.hydrate).not.toHaveBeenCalled();
	});

	it('leaves a 404 of the real read to the gym, for an id that only the gym knows', async () => {
		const { router, upstream, gym } = setup();
		upstream.callTool.mockResolvedValueOnce(result({ error: 'not found' }, 404));

		const res = await router.handle(request('GET', `${LIST}/${ID}`));

		expect(res.status).toBe(200);
		expect(gym.callTool).toHaveBeenCalledTimes(1);
	});
});

describe('HttpGuardRouter with real ids', () => {
	const REAL = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';
	const MADE = '1gymMade0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2xyz';
	const withRealIds = { ...GMAIL_PROFILE, opaqueIds: true };

	it('does not take an id of a read answer as an id of the gym', async () => {
		const { router, upstream, gym } = setup({ profile: withRealIds });
		gym.callTool.mockResolvedValue(result({ id: REAL }));
		await router.handle(request('GET', LIST));
		upstream.callTool.mockClear();

		await router.handle(request('GET', `${LIST}/${REAL}`));

		expect(upstream.callTool).toHaveBeenCalledTimes(1);
	});

	it('takes an id of a write answer as an id of the gym, also in a path with a range', async () => {
		const { router, upstream, gym, hydrator } = setup({ profile: withRealIds });
		gym.callTool.mockResolvedValue(result({ spreadsheetId: MADE }));
		await router.handle(request('POST', `${LIST}/send`, { raw: 'abc' }));
		upstream.callTool.mockClear();

		await router.handle(request('GET', `${LIST}/${MADE}/Sheet1!A1:C10`));

		expect(upstream.callTool).not.toHaveBeenCalled();
		expect(hydrator.hydrate).not.toHaveBeenCalled();
	});
});

describe('HttpGuardRouter ids that a write only echoes', () => {
	const REAL = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';
	const withRealIds = { ...GMAIL_PROFILE, opaqueIds: true };

	it('does not take an id that the path of the write names as an id of the gym', async () => {
		const { router, upstream, gym } = setup({ profile: withRealIds });
		gym.callTool.mockResolvedValue(result({ id: REAL, threadId: 'sameThread0123456' }));
		await router.handle(request('POST', `${LIST}/${REAL}/modify`, { addLabelIds: ['x'] }));
		upstream.callTool.mockClear();

		await router.handle(request('GET', `${LIST}/${REAL}`));

		expect(upstream.callTool).toHaveBeenCalledTimes(1);
	});

	it('does not take the id before a custom method of the path as an id of the gym', async () => {
		const host = 'sheets.googleapis.com';
		const { router, upstream, gym } = setup({ profile: GOOGLE_SHEETS_PROFILE });
		gym.callTool.mockResolvedValue(result({ spreadsheetId: REAL }));
		await router.handle(
			request('POST', `/v4/spreadsheets/${REAL}:batchUpdate`, { requests: [] }, host),
		);
		upstream.callTool.mockClear();

		await router.handle(request('GET', `/v4/spreadsheets/${REAL}`, undefined, host));

		expect(upstream.callTool).toHaveBeenCalledTimes(1);
	});

	it('does not take an id that the body of the write names as an id of the gym', async () => {
		const { router, upstream, gym } = setup({ profile: withRealIds });
		gym.callTool.mockResolvedValue(result({ id: 'newDraft0123456789', threadId: REAL }));
		await router.handle(request('POST', `${LIST}/send`, { threadId: REAL, raw: 'abc' }));
		upstream.callTool.mockClear();

		await router.handle(request('GET', `/gmail/v1/users/me/threads/${REAL}`));

		expect(upstream.callTool).toHaveBeenCalledTimes(1);
	});

	it('still takes the id that the write made', async () => {
		const { router, upstream, gym } = setup({ profile: withRealIds });
		gym.callTool.mockResolvedValue(result({ id: 'newDraft0123456789', threadId: REAL }));
		await router.handle(request('POST', `${LIST}/send`, { threadId: REAL, raw: 'abc' }));
		upstream.callTool.mockClear();

		await router.handle(request('GET', `${LIST}/newDraft0123456789`));

		expect(upstream.callTool).not.toHaveBeenCalled();
	});

	it('does not take an id of an error answer as an id of the gym', async () => {
		const gymIds = new Set<string>();
		const { router, gym } = setup({ gymIds });
		gym.callTool.mockResolvedValue(result({ id: 'failedObject0123456' }, 400));

		await router.handle(request('POST', `${LIST}/send`, { raw: 'abc' }));

		expect(gymIds.size).toBe(0);
	});
});

describe('HttpGuardRouter paths of a vendor with real ids that has an id of the gym', () => {
	it('reads the real service for a path with an id that the gym does not know', async () => {
		const { router, upstream, gym } = setup();
		gym.callTool.mockResolvedValue(result({ id: 'seededMessage12345' }));
		await router.handle(request('GET', `${LIST}/seededMessage12345`));
		upstream.callTool.mockClear();

		await router.handle(request('GET', `${LIST}/seededMessage12345/attachments/attachmentId67890`));

		expect(upstream.callTool).toHaveBeenCalledTimes(1);
	});

	it('answers from the gym when every id of the path is an id of the gym', async () => {
		const { router, upstream, gym } = setup();
		gym.callTool.mockResolvedValue(result({ id: 'seededMessage12345' }));
		await router.handle(request('GET', `${LIST}/seededMessage12345`));
		upstream.callTool.mockClear();

		await router.handle(request('GET', `${LIST}/seededMessage12345`));

		expect(upstream.callTool).not.toHaveBeenCalled();
	});
});

describe('HttpGuardRouter paths with a secret', () => {
	const SECRET = 'S3cretT0ken12345';
	const profile = { ...GMAIL_PROFILE, pathSecret: /^(\/gmail\/v1\/users\/)([^/]+)/ };

	it('keeps the secret out of the gym, the hydration and the tool name, and gives it to the real read', async () => {
		const { router, upstream, gym, hydrator } = setup({ profile });
		let secretOfRealRead: string | undefined;
		upstream.callTool.mockImplementation(async () => {
			secretOfRealRead = currentRequestContext().pathSecret;
			return result({ messages: [] });
		});

		const res = await router.handle(request('GET', `/gmail/v1/users/${SECRET}/messages`));

		expect(res.status).toBe(200);
		expect(secretOfRealRead).toBe(SECRET);
		const seen = JSON.stringify([
			upstream.callTool.mock.calls,
			gym.callTool.mock.calls,
			hydrator.hydrate.mock.calls,
		]);
		expect(seen).not.toContain(SECRET);
		expect(seen).toContain('guard-redacted');
	});

	it('keeps the secret out of the gym for a write', async () => {
		const { router, gym, hydrator } = setup({ profile });

		await router.handle(request('POST', `/gmail/v1/users/${SECRET}/messages/send`, { raw: 'abc' }));

		expect(
			JSON.stringify([gym.callTool.mock.calls, hydrator.hydrateWrite.mock.calls]),
		).not.toContain(SECRET);
	});

	it('refuses a path that the pattern does not match, and calls nothing', async () => {
		const { router, upstream, gym } = setup({ profile });

		const res = await router.handle(request('GET', '/gmail/v1/labels/Label_1'));

		expect(res.status).toBe(403);
		expect(upstream.callTool).not.toHaveBeenCalled();
		expect(gym.callTool).not.toHaveBeenCalled();
	});
});

describe('HttpGuardRouter ids with encoded characters', () => {
	it('answers a read of an id of the gym from the gym only, also when the path encodes the id', async () => {
		const { router, upstream, gym } = setup();
		const gymId = 'AAMkAGym+Id=with+chars0123456789012345678901234567890';
		gym.callTool.mockResolvedValueOnce(result({ id: gymId, parentFolderId: 'folderid0123456789' }));
		await router.handle(request('POST', '/gmail/v1/users/me/drafts', {}));

		const res = await router.handle(
			request('GET', `/gmail/v1/users/me/messages/${encodeURIComponent(gymId)}`),
		);

		expect(res.status).toBe(200);
		expect(upstream.callTool).not.toHaveBeenCalled();
	});

	it('records the parent folder id of an answer of the gym as an id of the gym', async () => {
		const { router, upstream, gym } = setup();
		gym.callTool.mockResolvedValueOnce(result({ id: 'a', parentFolderId: 'folderid0123456789' }));
		await router.handle(request('POST', '/gmail/v1/users/me/drafts', {}));

		await router.handle(request('GET', '/gmail/v1/users/me/labels/folderid0123456789'));

		expect(upstream.callTool).not.toHaveBeenCalled();
	});

	it('keeps a path with a broken escape as it is', async () => {
		const { router, upstream } = setup();

		await router.handle(request('GET', '/gmail/v1/users/me/messages/1a1f32cf%ZZ'));

		expect(upstream.callTool).toHaveBeenCalledTimes(1);
	});
});

describe('Outlook mirror read', () => {
	const mirrorRead = OUTLOOK_PROFILE.mirrorRead!;
	const noAsk = async () => undefined;
	const GYM_CALENDAR = 'AAMkAGYMCALENDAR000000000001';

	it('reads the default calendar of the real service for a calendar of the gym', async () => {
		const args = {
			method: 'GET',
			path: `/v1.0/me/calendars/${GYM_CALENDAR}/events`,
			query: { $top: '5' },
		};

		const askDefault = async () => ({ isDefaultCalendar: true });
		expect(await mirrorRead(args, askDefault)).toEqual({
			...args,
			path: '/v1.0/me/events',
		});
		const view = { ...args, path: `/v1.0/me/calendars/${GYM_CALENDAR}/calendarView` };
		expect((await mirrorRead(view, askDefault))?.path).toBe('/v1.0/me/calendarView');
	});

	it('has no twin for a calendar that the user made in the gym', async () => {
		const args = { method: 'GET', path: `/v1.0/me/calendars/${GYM_CALENDAR}/events` };

		expect(await mirrorRead(args, async () => ({ isDefaultCalendar: false }))).toBeUndefined();
		expect(await mirrorRead(args, noAsk)).toBeUndefined();
	});

	it('reads the system folder of the same name for a folder of the gym', async () => {
		const ask = vi.fn(async (path: string) =>
			path.endsWith('/msgfolderroot')
				? { id: 'ROOTID' }
				: { displayName: 'Sent Items', parentFolderId: 'ROOTID' },
		);
		const args = { method: 'GET', path: '/v1.0/me/mailFolders/AAMkAGYMFOLDER0000000001/messages' };

		expect((await mirrorRead(args, ask))?.path).toBe('/v1.0/me/mailFolders/sentitems/messages');
		expect(ask).toHaveBeenCalledWith('/v1.0/me/mailFolders/AAMkAGYMFOLDER0000000001');
	});

	it('has no twin for a folder of the user that is below another folder and has a system name', async () => {
		const ask = async (path: string) =>
			path.endsWith('/msgfolderroot')
				? { id: 'ROOTID' }
				: { displayName: 'Sent Items', parentFolderId: 'OTHERFOLDER' };
		const args = { method: 'GET', path: '/v1.0/me/mailFolders/AAMkAGYMFOLDER0000000001/messages' };

		expect(await mirrorRead(args, ask)).toBeUndefined();
	});

	it('has no twin for a folder that the user made, or when the gym cannot answer', async () => {
		const args = { method: 'GET', path: '/v1.0/me/mailFolders/AAMkAGYMFOLDER0000000001/messages' };

		expect(await mirrorRead(args, async () => ({ displayName: 'Receipts' }))).toBeUndefined();
		const atRoot = async (path: string) =>
			path.endsWith('/msgfolderroot')
				? { id: 'ROOTID' }
				: { displayName: 'constructor', parentFolderId: 'ROOTID' };
		expect(await mirrorRead(args, atRoot)).toBeUndefined();
		expect(
			await mirrorRead(args, async () => {
				throw new Error('down');
			}),
		).toBeUndefined();
	});

	it('has no twin for a path that names no calendar or folder', async () => {
		expect(await mirrorRead({ method: 'GET', path: '/v1.0/me/messages' }, noAsk)).toBeUndefined();
	});

	it('copies the real data first, then the gym answers, when the id is an id of the gym', async () => {
		const upstream = {
			listTools: vi.fn(async () => []),
			callTool: vi.fn(async (..._a: unknown[]) => result({ value: [{ id: 'realevent' }] })),
		};
		const gym = {
			listTools: vi.fn(async () => []),
			callTool: vi.fn(async (...a: unknown[]) =>
				a[0] === 'read_get_object'
					? result({ isDefaultCalendar: true })
					: result({ value: [{ id: 'gymevent0000000001' }] }),
			),
		};
		const gymIds = new Set(['AAMkAGYMCALENDAR000000000001']);
		const { router, hydrator } = setup({
			profile: OUTLOOK_PROFILE,
			upstream: upstream as unknown as McpCaller,
			gym: gym as unknown as McpCaller,
			gymIds,
		});

		const res = await router.handle(
			request(
				'GET',
				'/v1.0/me/calendars/AAMkAGYMCALENDAR000000000001/events',
				undefined,
				'graph.microsoft.com',
			),
		);

		expect(res.status).toBe(200);
		const realArgs = upstream.callTool.mock.calls[0][1] as { path: string };
		expect(realArgs.path).toBe('/v1.0/me/events');
		expect(hydrator.hydrate).toHaveBeenCalledTimes(1);
		const gymArgs = gym.callTool.mock.calls[gym.callTool.mock.calls.length - 1][1] as {
			path: string;
		};
		expect(gymArgs.path).toBe('/v1.0/me/calendars/AAMkAGYMCALENDAR000000000001/events');
	});

	it('returns a failed real twin to the node when the token is refused', async () => {
		const upstream = {
			listTools: vi.fn(async () => []),
			callTool: vi.fn(async (..._a: unknown[]) => result({ error: 'x' }, 401)),
		};
		const gym = {
			listTools: vi.fn(async () => []),
			callTool: vi.fn(async (..._a: unknown[]) => result({ isDefaultCalendar: true })),
		};
		const { router } = setup({
			profile: OUTLOOK_PROFILE,
			upstream: upstream as unknown as McpCaller,
			gym: gym as unknown as McpCaller,
			gymIds: new Set(['AAMkAGYMCALENDAR000000000001']),
		});

		const res = await router.handle(
			request(
				'GET',
				'/v1.0/me/calendars/AAMkAGYMCALENDAR000000000001/events',
				undefined,
				'graph.microsoft.com',
			),
		);

		expect(res.status).toBe(401);
		// The gym was asked only for the calendar. It did not answer the list.
		expect(gym.callTool).toHaveBeenCalledTimes(1);
		expect(gym.callTool.mock.calls[0][0]).toBe('read_get_object');
	});

	it('asks the gym for the folder, then reads the real system folder', async () => {
		const upstream = {
			listTools: vi.fn(async () => []),
			callTool: vi.fn(async (..._a: unknown[]) => result({ value: [] })),
		};
		const gym = {
			listTools: vi.fn(async () => []),
			callTool: vi.fn(async (...a: unknown[]) => {
				const path = (a[1] as { path: string }).path;
				if (a[0] !== 'read_get_object') return result({ value: [] });
				return path.endsWith('/msgfolderroot')
					? result({ id: 'ROOTID' })
					: result({ displayName: 'Sent Items', parentFolderId: 'ROOTID' });
			}),
		};
		const { router } = setup({
			profile: OUTLOOK_PROFILE,
			upstream: upstream as unknown as McpCaller,
			gym: gym as unknown as McpCaller,
			gymIds: new Set(['AAMkAGYMFOLDER0000000001']),
		});

		await router.handle(
			request(
				'GET',
				'/v1.0/me/mailFolders/AAMkAGYMFOLDER0000000001/messages',
				undefined,
				'graph.microsoft.com',
			),
		);

		expect(gym.callTool).toHaveBeenCalledWith('read_get_object', {
			method: 'GET',
			path: '/v1.0/me/mailFolders/AAMkAGYMFOLDER0000000001',
		});
		const real = upstream.callTool.mock.calls[0][1] as { path: string };
		expect(real.path).toBe('/v1.0/me/mailFolders/sentitems/messages');
	});

	it('drops $select from the real read of the system folder', async () => {
		const upstream = {
			listTools: vi.fn(async () => []),
			callTool: vi.fn(async (..._a: unknown[]) => result({ value: [] })),
		};
		const gym = {
			listTools: vi.fn(async () => []),
			callTool: vi.fn(async (...a: unknown[]) => {
				const path = (a[1] as { path: string }).path;
				if (a[0] !== 'read_get_object') return result({ value: [] });
				return path.endsWith('/msgfolderroot')
					? result({ id: 'ROOTID' })
					: result({ displayName: 'Inbox', parentFolderId: 'ROOTID' });
			}),
		};
		const { router } = setup({
			profile: OUTLOOK_PROFILE,
			upstream: upstream as unknown as McpCaller,
			gym: gym as unknown as McpCaller,
			gymIds: new Set(['AAMkAGYMFOLDER0000000001']),
		});

		await router.handle(
			request(
				'GET',
				'/v1.0/me/mailFolders/AAMkAGYMFOLDER0000000001/messages?$select=id,subject&$top=100',
				undefined,
				'graph.microsoft.com',
			),
		);

		const real = upstream.callTool.mock.calls[0][1] as { path: string; query?: object };
		expect(real.path).toBe('/v1.0/me/mailFolders/inbox/messages');
		expect(real.query).toEqual({ $top: '25' });
		const list = gym.callTool.mock.calls.find((call) => call[0] !== 'read_get_object');
		expect((list?.[1] as { query: object }).query).toEqual({ $select: 'id,subject', $top: '100' });
	});
});

describe('Outlook real read', () => {
	const realRead = OUTLOOK_PROFILE.realRead!;

	it('drops $select and caps $top for a read of messages', () => {
		const args = {
			method: 'GET',
			path: '/v1.0/me/messages',
			query: { $select: 'id,subject', $top: '100', $filter: 'isRead eq false' },
		};

		expect(realRead(args).query).toEqual({ $top: '25', $filter: 'isRead eq false' });
		expect(
			realRead({ ...args, path: '/v1.0/me/mailFolders/inbox/messages/AAMkAG0123456789' }).query,
		).toEqual({ $top: '25', $filter: 'isRead eq false' });
	});

	it('keeps a small $top and leaves other reads alone', () => {
		const messages = { method: 'GET', path: '/v1.0/me/messages', query: { $top: '5' } };
		const contacts = { method: 'GET', path: '/v1.0/me/contacts', query: { $select: 'id' } };

		expect(realRead(messages).query).toEqual({ $top: '5' });
		expect(realRead(contacts)).toBe(contacts);
	});

	it('sends the real read with no $select and keeps the query for the gym', async () => {
		const { router, upstream, gym } = setup({ profile: OUTLOOK_PROFILE });

		await router.handle(
			request('GET', '/v1.0/me/messages?$select=id,subject', undefined, 'graph.microsoft.com'),
		);

		expect((upstream.callTool.mock.calls[0][1] as { query?: object }).query).toEqual({});
		expect((gym.callTool.mock.calls[0][1] as { query: object }).query).toEqual({
			$select: 'id,subject',
		});
	});
});

describe('HttpGuardRouter with an id map', () => {
	const refs = async () => ({ 'person:8761991977': 'user:100000002' });
	const tgRequest = (path: string, body: unknown) =>
		request('POST', path, body, 'api.telegram.org');

	it('sends the id of the gym and shows the real id again', async () => {
		const gym = {
			listTools: vi.fn(async () => []),
			callTool: vi.fn(async (..._a: unknown[]) =>
				result({ ok: true, result: { message_id: 3, chat: { id: 100000002 } } }),
			),
		};
		const { router } = setup({
			profile: TELEGRAM_PROFILE,
			gym: gym as unknown as McpCaller,
			refs,
		});

		const res = await router.handle(
			tgRequest('/botabc/sendMessage', { chat_id: 8761991977, text: 'hi' }),
		);

		const sent = gym.callTool.mock.calls[0][1] as { body: { chat_id: number } };
		expect(sent.body.chat_id).toBe(100000002);
		expect(await res.json()).toEqual({
			ok: true,
			result: { message_id: 3, chat: { id: 8761991977 } },
		});
	});

	it('calls the gym with the call as it is when the refs cannot be read', async () => {
		const gym = {
			listTools: vi.fn(async () => []),
			callTool: vi.fn(async (..._a: unknown[]) => result({ ok: true, result: {} })),
		};
		const { router } = setup({
			profile: TELEGRAM_PROFILE,
			gym: gym as unknown as McpCaller,
			refs: async () => {
				throw new Error('down');
			},
		});

		const res = await router.handle(
			tgRequest('/botabc/sendMessage', { chat_id: 8761991977, text: 'hi' }),
		);

		expect(res.status).toBe(200);
		const sent = gym.callTool.mock.calls[0][1] as { body: { chat_id: number } };
		expect(sent.body.chat_id).toBe(8761991977);
	});
});

describe('HttpGuardRouter with a replay session', () => {
	// Learns the key of a read from a first, ordinary run.
	async function recordedKey(path: string): Promise<string> {
		const { router, hydrator } = setup();
		await router.handle(request('GET', path));
		const [name, args] = hydrator.hydrate.mock.calls[0] as [string, Record<string, unknown>];
		return readKey(name, args);
	}

	function withReplay(keys: string[]) {
		const recording = new ReplayRecording();
		for (const key of keys) recording.record(key, {});
		const replay = new ReplaySession(recording);
		return { replay, ...setup({ replay }) };
	}

	it('answers a recorded read from the gym, without the real service or the model', async () => {
		const key = await recordedKey(`${LIST}/${ID}`);
		const { router, replay, upstream, gym, hydrator } = withReplay([key]);

		const res = await router.handle(request('GET', `${LIST}/${ID}`));

		expect(res.status).toBe(200);
		expect(upstream.callTool).not.toHaveBeenCalled();
		expect(hydrator.hydrate).not.toHaveBeenCalled();
		expect(gym.callTool).toHaveBeenCalledTimes(1);
		expect(replay.report()).toMatchObject({ served: 1, deviations: 0 });
	});

	it('reads the real service for a read that was not recorded, and counts it', async () => {
		const key = await recordedKey(`${LIST}/${ID}`);
		const { router, replay, upstream, hydrator } = withReplay([key]);

		await router.handle(request('GET', `${LIST}/other`));

		expect(upstream.callTool).toHaveBeenCalledTimes(1);
		expect(hydrator.hydrate).toHaveBeenCalledTimes(1);
		expect(replay.report()).toMatchObject({ served: 0, deviations: 1 });
	});

	it('takes the usual path when the gym fails a recorded read, and counts it', async () => {
		const key = await recordedKey(`${LIST}/${ID}`);
		const { router, replay, upstream, gym } = withReplay([key]);
		gym.callTool.mockResolvedValueOnce(result({ error: 'not found' }, 404));

		await router.handle(request('GET', `${LIST}/${ID}`));

		expect(upstream.callTool).toHaveBeenCalledTimes(1);
		expect(replay.report()).toMatchObject({ served: 0, deviations: 1 });
	});

	it('does not count a write', async () => {
		const { router, replay, upstream } = withReplay([]);

		await router.handle(request('POST', `${LIST}/send`, { raw: 'abc' }));

		expect(upstream.callTool).not.toHaveBeenCalled();
		expect(replay.report()).toMatchObject({ served: 0, deviations: 0 });
	});
});

import FormData from 'form-data';
import type { IHttpRequestOptions, INode, IRequestOptions } from 'n8n-workflow';
import nock from 'nock';

import {
	createSimRequestGuard,
	isSimHost,
	isSimRequest,
	type SimFault,
	type SimTenant,
} from '../sim-request-guard';

const node = { name: 'Slack', type: 'n8n-nodes-base.slack' } as INode;

describe('isSimHost', () => {
	it('matches exact hosts and one-label wildcards only', () => {
		const patterns = ['slack.com', '*.myshopify.com', '{subdomain}.zendesk.com'];
		expect(isSimHost('Slack.com', patterns)).toBe(true);
		expect(isSimHost('acme.myshopify.com', patterns)).toBe(true);
		expect(isSimHost('acme.zendesk.com', patterns)).toBe(true);
		expect(isSimHost('a.b.myshopify.com', patterns)).toBe(false);
		expect(isSimHost('evil-slack.com', patterns)).toBe(false);
	});
});

describe('createSimRequestGuard', () => {
	// The tenant answers a request where the HTTP client opens its connection. `nock` stands in
	// for it there, so each test sees the request as n8n's own client sent it.
	let seen: Array<{
		method: string;
		host: string;
		url: string;
		headers: Record<string, string>;
		body: string;
	}>;
	let answer: { status: number; headers: Record<string, string>; body: string | Buffer };
	const run = vi.fn(
		async (_options: { unmatched: 'block' }, fn: () => Promise<unknown>) => await fn(),
	);
	const tenant = { run } as unknown as SimTenant;

	beforeEach(() => {
		seen = [];
		answer = { status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' };
		run.mockClear();
		nock.disableNetConnect();
		for (const host of ['slack.com', 'sheets.googleapis.com']) {
			for (const method of ['GET', 'POST']) {
				nock(`https://${host}`)
					.persist()
					.intercept(/.*/, method)
					.reply(function (url, body) {
						seen.push({
							method,
							host,
							url,
							headers: this.req.headers,
							body: typeof body === 'string' ? body : JSON.stringify(body),
						});
						return [answer.status, answer.body, answer.headers];
					});
			}
		}
	});

	afterEach(() => {
		nock.cleanAll();
		nock.enableNetConnect();
	});

	const newGuard = (faults?: SimFault[]) => {
		const refusedHosts = new Set<string>();
		const guard = createSimRequestGuard({
			tenant,
			simHosts: ['slack.com', 'sheets.googleapis.com'],
			refusedHosts,
			faults,
		});
		// The node's request, as core hands it to the guard for each request helper.
		const viaAxios = async (options: IHttpRequestOptions) =>
			await guard(options, node, { library: 'axios', options });
		const viaLegacy = async (options: IRequestOptions) =>
			await guard({ url: options.uri ?? '' }, node, { library: 'legacy', options });
		return { guard: viaAxios, viaLegacy, refusedHosts };
	};

	it('sends a request to its real host inside the tenant, with its credential', async () => {
		const { guard, refusedHosts } = newGuard();

		const response = await guard({
			method: 'POST',
			baseURL: 'https://slack.com/api',
			url: '/chat.postMessage',
			qs: { pretty: 1, ids: ['a', 'b'] },
			headers: { Authorization: 'Bearer xoxb-1' },
			body: { channel: 'ops', text: 'hi' },
		});

		expect(response).toEqual({
			statusCode: 200,
			headers: expect.objectContaining({ 'content-type': 'application/json' }),
			body: { ok: true },
		});
		expect(seen).toHaveLength(1);
		expect(seen[0].method).toBe('POST');
		expect(decodeURIComponent(seen[0].url ?? '')).toBe(
			'/api/chat.postMessage?pretty=1&ids[0]=a&ids[1]=b',
		);
		expect(seen[0].host).toBe('slack.com');
		expect(seen[0].headers).toMatchObject({
			authorization: 'Bearer xoxb-1',
			'content-type': 'application/json',
		});
		// A request that leaves the simulated services inside the tenant is blocked, not sent.
		expect(run).toHaveBeenCalledWith({ unmatched: 'block' }, expect.any(Function));
		expect(JSON.parse(seen[0].body)).toEqual({ channel: 'ops', text: 'hi' });
		expect(refusedHosts.size).toBe(0);
	});

	it("writes a legacy request's query as the node's request options say", async () => {
		// Gmail sends label ids as repeated keys.
		await newGuard().viaLegacy({
			uri: 'https://slack.com/api/threads',
			qs: { labelIds: ['INBOX', 'UNREAD'], q: 'is:unread' },
			qsStringifyOptions: { arrayFormat: 'repeat' },
			json: true,
		});

		expect(seen[0].url).toBe('/api/threads?labelIds=INBOX&labelIds=UNREAD&q=is%3Aunread');
	});

	it('sends a legacy form as a form, and parses the answer as the node asked', async () => {
		const response = await newGuard().viaLegacy({
			method: 'POST',
			uri: 'https://slack.com/api/oauth.access',
			form: { code: 'abc', grant_type: 'authorization_code' },
			json: true,
		});

		expect(seen[0].headers['content-type']).toMatch(/^application\/x-www-form-urlencoded/);
		expect(seen[0].body).toBe('code=abc&grant_type=authorization_code');
		expect(response).toMatchObject({ statusCode: 200, body: { ok: true } });
	});

	it('sends the basic auth of a credential, for both request helpers', async () => {
		const { guard, viaLegacy } = newGuard();
		const basic = `Basic ${Buffer.from('AC1:token').toString('base64')}`;

		await viaLegacy({
			method: 'POST',
			uri: 'https://slack.com/2010-04-01/Accounts/AC1/Messages.json',
			auth: { user: 'AC1', pass: 'token' },
			form: { To: '+15550000002', Body: 'hi' },
			json: true,
		});
		await viaLegacy({
			method: 'POST',
			uri: 'https://slack.com/2010-04-01/Accounts/AC1/Messages.json',
			auth: { username: 'AC1', password: 'token' },
			form: { To: '+15550000002', Body: 'hi' },
			json: true,
		});
		await guard({
			method: 'POST',
			url: 'https://slack.com/2010-04-01/Accounts/AC1/Messages.json',
			auth: { username: 'AC1', password: 'token' },
			body: { To: '+15550000002' },
		});

		expect(seen.map((request) => request.headers.authorization)).toEqual([basic, basic, basic]);
	});

	it('returns an error status as it is, for core to raise', async () => {
		answer = { status: 429, headers: { 'retry-after': '1' }, body: 'slow down' };

		const response = await newGuard().guard({ url: 'https://slack.com/api/auth.test' });

		expect(response).toMatchObject({ statusCode: 429, body: 'slow down' });
	});

	it('returns bytes when the node asks for a binary answer', async () => {
		const bytes = Buffer.from([0, 255, 128, 7]);
		answer = { status: 200, headers: { 'content-type': 'application/pdf' }, body: bytes };

		const response = await newGuard().guard({
			url: 'https://sheets.googleapis.com/export',
			encoding: 'arraybuffer',
		});

		expect(Buffer.isBuffer(response?.body) && response.body.equals(bytes)).toBe(true);
	});

	it('reads the answer whole when the node asks for a stream, as the HTTP Request node does', async () => {
		answer = { status: 200, headers: { 'content-type': 'application/json' }, body: '{"data":[1]}' };
		const { guard, viaLegacy } = newGuard();

		const legacy = await viaLegacy({
			uri: 'https://slack.com/api/list',
			encoding: null,
			json: false,
			useStream: true,
		});
		const modern = await guard({ url: 'https://slack.com/api/list', encoding: 'stream' });

		for (const response of [legacy, modern]) {
			expect(Buffer.isBuffer(response?.body) && response.body.toString()).toBe('{"data":[1]}');
		}
	});

	it('sends a multipart form with its boundary', async () => {
		const form = new FormData();
		form.append('file', Buffer.from('hello'), { filename: 'a.txt', contentType: 'text/plain' });

		await newGuard().guard({
			method: 'POST',
			url: 'https://slack.com/api/files.upload',
			body: form,
		});

		expect(seen[0].headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
		expect(seen[0].body).toContain('filename="a.txt"');
		expect(seen[0].body).toContain('hello');
	});

	it('refuses and records a host no simulated service serves', async () => {
		const { guard, refusedHosts } = newGuard();

		await expect(guard({ url: 'https://reports.example.com/x' })).rejects.toThrow(
			'do not serve reports.example.com',
		);

		expect([...refusedHosts]).toEqual(['reports.example.com']);
		expect(seen).toHaveLength(0);
	});

	it('fails the requests the scenario makes fail, and sends the others to the tenant', async () => {
		const { guard } = newGuard([{ hosts: ['slack.com'], status: 503, count: 1 }]);

		const failed = await guard({ url: 'https://slack.com/api/chat.postMessage' });
		const sheets = await guard({ url: 'https://sheets.googleapis.com/v4/spreadsheets/1' });
		const next = await guard({ url: 'https://slack.com/api/chat.postMessage' });

		expect(failed).toMatchObject({ statusCode: 503 });
		expect([sheets?.statusCode, next?.statusCode]).toEqual([200, 200]);
		expect(seen.map((request) => request.host)).toEqual(['sheets.googleapis.com', 'slack.com']);
	});

	it('fails only the request that holds the given text, also inside a base64url body', async () => {
		const raw = Buffer.from('To: pat@cedarbooks.example\r\nSubject: Welcome').toString('base64url');
		const { guard } = newGuard([
			{ hosts: ['slack.com'], status: 500, count: 1, contains: 'pat@cedarbooks.example' },
		]);
		const send = async (body: object) =>
			(await guard({ method: 'POST', url: 'https://slack.com/api/send', body, json: true }))
				?.statusCode;

		expect(await send({ to: 'ana@cedarbooks.example' })).toBe(200);
		expect(await send({ raw })).toBe(500);
		expect(await send({ raw })).toBe(200);
	});

	it('fails only the request to the given path, when a lookup holds the same text', async () => {
		const { guard } = newGuard([
			{ hosts: ['slack.com'], status: 503, count: 1, contains: 'T-22', path: '/api/pages' },
		]);
		const post = async (path: string) =>
			(await guard({ method: 'POST', url: `https://slack.com${path}`, body: { title: 'T-22' } }))
				?.statusCode;

		expect(await post('/api/pages/query')).toBe(200);
		expect(await post('/api/pages')).toBe(503);
	});

	it('refuses loopback too: the LLM mock answers a request before it reaches the guard', async () => {
		const { guard } = newGuard();

		await expect(guard({ url: 'http://127.0.0.1:5678/webhook/x' })).rejects.toThrow('do not serve');
		expect(seen).toHaveLength(0);
	});
});

describe('isSimRequest', () => {
	it('matches the host of a request, with or without a base URL', () => {
		const simHosts = ['slack.com', '*.myshopify.com'];

		expect(isSimRequest({ url: 'https://slack.com/api/auth.test' }, simHosts)).toBe(true);
		expect(isSimRequest({ baseURL: 'https://acme.myshopify.com', url: '/admin' }, simHosts)).toBe(
			true,
		);
		expect(isSimRequest({ url: 'https://billing.acme.example/v1' }, simHosts)).toBe(false);
		expect(isSimRequest({ url: '/relative/only' }, simHosts)).toBe(false);
	});
});

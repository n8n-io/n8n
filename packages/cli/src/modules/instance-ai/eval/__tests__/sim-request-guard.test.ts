import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IHttpRequestOptions, INode, IRequestOptions } from 'n8n-workflow';
import FormData from 'form-data';

import {
	createSimRequestGuard,
	isSimHost,
	isSimRequest,
	type SimFault,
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
	let server: Server;
	let simUrl: string;
	let seen: Array<{
		method?: string;
		url?: string;
		headers: IncomingMessage['headers'];
		body: string;
	}>;
	let answer: { status: number; headers: Record<string, string>; body: string | Buffer };

	beforeEach(async () => {
		seen = [];
		answer = { status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' };
		server = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on('data', (chunk: Buffer) => chunks.push(chunk));
			req.on('end', () => {
				seen.push({
					method: req.method,
					url: req.url,
					headers: req.headers,
					body: Buffer.concat(chunks).toString('utf8'),
				});
				res.writeHead(answer.status, answer.headers).end(answer.body);
			});
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		simUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});

	afterEach(async () => {
		await new Promise((resolve) => server.close(resolve));
	});

	const newGuard = (faults?: SimFault[]) => {
		const refusedHosts = new Set<string>();
		const guard = createSimRequestGuard({
			simUrl,
			tenant: 'ev-1',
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

	it('sends a request to the sim server with its real host, its credential and the tenant', async () => {
		const { guard, refusedHosts } = newGuard();

		const response = await guard({
			method: 'POST',
			baseURL: 'https://slack.com/api',
			url: '/chat.postMessage',
			qs: { pretty: 1, ids: ['a', 'b'] },
			headers: { Authorization: 'Bearer xoxb-1', Host: 'ignored.example' },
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
		expect(seen[0].headers).toMatchObject({
			host: 'slack.com',
			authorization: 'Bearer xoxb-1',
			'x-gym-tenant': 'ev-1',
			'content-type': 'application/json',
		});
		expect(JSON.parse(seen[0].body)).toEqual({ channel: 'ops', text: 'hi' });
		expect(refusedHosts.size).toBe(0);
	});

	it("writes a legacy request's query as the node's request options say", async () => {
		// Gmail sends label ids as repeated keys. The sim server ignores a key it does not know.
		await newGuard().viaLegacy({
			uri: 'https://slack.com/api/threads',
			qs: { labelIds: ['INBOX', 'UNREAD'], q: 'is:unread' },
			qsStringifyOptions: { arrayFormat: 'repeat' },
			json: true,
		});

		expect(seen[0].url).toBe('/api/threads?labelIds=INBOX&labelIds=UNREAD&q=is%3Aunread');
		expect(seen[0].headers.host).toBe('slack.com');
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

	it('refuses and records a host the sim server does not serve', async () => {
		const { guard, refusedHosts } = newGuard();

		await expect(guard({ url: 'https://reports.example.com/x' })).rejects.toThrow(
			'do not serve reports.example.com',
		);

		expect([...refusedHosts]).toEqual(['reports.example.com']);
		expect(seen).toHaveLength(0);
	});

	it('fails the requests the scenario makes fail, and sends the others to the sim server', async () => {
		const { guard } = newGuard([{ hosts: ['slack.com'], status: 503, count: 1 }]);

		const failed = await guard({ url: 'https://slack.com/api/chat.postMessage' });
		const sheets = await guard({ url: 'https://sheets.googleapis.com/v4/spreadsheets/1' });
		const next = await guard({ url: 'https://slack.com/api/chat.postMessage' });

		expect(failed).toMatchObject({ statusCode: 503 });
		expect([sheets?.statusCode, next?.statusCode]).toEqual([200, 200]);
		expect(seen.map((request) => request.headers.host)).toEqual([
			'sheets.googleapis.com',
			'slack.com',
		]);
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

import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IHttpRequestOptions, INode, IRequestOptions } from 'n8n-workflow';
import FormData from 'form-data';

import { createSimRequestGuard, isSimHost } from '../sim-request-guard';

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

	const answerModelCall = vi.fn();
	const newGuard = () => {
		const refusedHosts = new Set<string>();
		const guard = createSimRequestGuard({
			simUrl,
			tenant: 'ev-1',
			simHosts: ['slack.com', 'sheets.googleapis.com', 'api.openai.com'],
			loopbackPorts: [5678],
			modelHosts: ['api.openai.com'],
			modelPorts: new Set([4141]),
			answerModelCall,
			refusedHosts,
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

	it('hands a request to an AI model provider to the model answerer', async () => {
		const reply = { statusCode: 200, headers: {}, body: { output: [] } };
		answerModelCall.mockResolvedValue(reply);
		const request = { method: 'POST' as const, url: 'https://api.openai.com/v1/responses' };

		expect(await newGuard().guard(request)).toBe(reply);

		expect(answerModelCall).toHaveBeenCalledWith(request, node);
		expect(seen).toHaveLength(0);
	});

	it('hands a request to the loopback port that stands in for a model provider to the model answerer', async () => {
		const reply = { statusCode: 200, headers: {}, body: { output: [] } };
		answerModelCall.mockResolvedValue(reply);

		expect(await newGuard().guard({ url: 'http://127.0.0.1:4141/v1/responses' })).toBe(reply);
		expect(seen).toHaveLength(0);
	});

	it("leaves the instance's own port on loopback to the network", async () => {
		const { guard } = newGuard();

		expect(await guard({ url: 'http://127.0.0.1:5678/webhook/x' })).toBeUndefined();
		await expect(guard({ url: 'http://127.0.0.1:9999/x' })).rejects.toThrow('do not serve');
		expect(seen).toHaveLength(0);
	});
});

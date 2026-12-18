import { AiConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import FormData from 'form-data';
import nock from 'nock';

import { configureGlobalAxiosDefaults } from '../config';
import { invokeAxios } from '../invoke';
import { type LocalServer, startServer } from '../../local-server';

// Sets axios defaults and registers the vendor-header interceptor.
configureGlobalAxiosDefaults();

describe('invokeAxios', () => {
	const baseUrl = 'https://example.de';

	beforeEach(() => {
		nock.cleanAll();
		vi.clearAllMocks();
	});

	it('should throw error for non-401 status codes', async () => {
		nock(baseUrl).get('/test').reply(500, {});

		await expect(invokeAxios({ url: `${baseUrl}/test` })).rejects.toThrow(
			'Request failed with status code 500',
		);
	});

	it('should throw error on 401 without digest auth challenge', async () => {
		nock(baseUrl).get('/test').reply(401, {});

		await expect(
			invokeAxios(
				{
					url: `${baseUrl}/test`,
				},
				false,
			),
		).rejects.toThrow('Request failed with status code 401');
	});

	it('should make successful requests', async () => {
		nock(baseUrl).get('/test').reply(200, { success: true });

		const response = await invokeAxios({
			url: `${baseUrl}/test`,
		});

		expect(response.status).toBe(200);
		expect(response.data).toEqual({ success: true });
	});

	it('should handle digest auth when receiving 401 with nonce', async () => {
		// The first request must stay unauthenticated so the server issues its challenge.
		nock(baseUrl, { badheaders: ['authorization'] })
			.get('/test')
			.once()
			.reply(401, {}, { 'www-authenticate': 'Digest realm="test", nonce="abc123", qop="auth"' });

		nock(baseUrl)
			.get('/test')
			.matchHeader(
				'authorization',
				/^Digest username="user",realm="test",nonce="abc123",uri="\/test",qop="auth",algorithm="MD5",response="[0-9a-f]{32}"/,
			)
			.reply(200, { success: true });

		const response = await invokeAxios(
			{
				url: `${baseUrl}/test`,
				auth: {
					username: 'user',
					password: 'pass',
				},
			},
			false,
		);

		expect(response.status).toBe(200);
		expect(response.data).toEqual({ success: true });
	});

	it('should send credentials on the first request when authSendImmediately is not false', async () => {
		nock(baseUrl)
			.get('/test')
			.matchHeader('authorization', 'Basic dXNlcjpwYXNz')
			.reply(200, { success: true });

		const response = await invokeAxios({
			url: `${baseUrl}/test`,
			auth: { username: 'user', password: 'pass' },
		});

		expect(response.status).toBe(200);
		expect(response.data).toEqual({ success: true });
	});

	it('should include vendor headers in requests to OpenAi', async () => {
		const { openAiDefaultHeaders } = Container.get(AiConfig);
		nock('https://api.openai.com', {
			reqheaders: openAiDefaultHeaders,
		})
			.get('/chat')
			.reply(200, { success: true });

		const response = await invokeAxios({
			url: 'https://api.openai.com/chat',
		});

		expect(response.status).toBe(200);
		expect(response.data).toEqual({ success: true });
	});

	it('should throw the request error when a form-like body has no destroy method', async () => {
		nock(baseUrl).post('/upload').reply(500, {});
		const formLikeBody = { getHeaders: () => ({}), append: () => {} };

		await expect(
			invokeAxios({ url: `${baseUrl}/upload`, method: 'POST', data: formLikeBody }),
		).rejects.toThrow('Request failed with status code 500');
	});

	describe('stream body of a request that closes early', () => {
		const fileSize = 32 * 1024 * 1024;
		let dir: string;
		let filePath: string;
		let server: LocalServer | undefined;
		// With keep-alive, Node keeps sending the body after the server answers. Without it, Node
		// closes the connection after the answer and drains the stream itself.
		const agent = new http.Agent({ keepAlive: true });

		beforeAll(async () => {
			// These tests need real sockets. Nock wraps them and changes when a request closes.
			nock.restore();
			dir = await mkdtemp(join(tmpdir(), 'invoke-axios-'));
			filePath = join(dir, 'upload.bin');
			await writeFile(filePath, Buffer.alloc(fileSize));
		});

		afterAll(async () => {
			nock.activate();
			agent.destroy();
			await rm(dir, { recursive: true, force: true });
		});

		afterEach(async () => {
			await server?.close();
			server = undefined;
		});

		const openUpload = async () => {
			const fileHandle = await open(filePath, 'r');
			return { fileHandle, stream: fileHandle.createReadStream() };
		};

		it('should destroy the stream when the server answers and drops the connection before the upload ends', async () => {
			const { fileHandle, stream } = await openUpload();
			server = await startServer((req, res) => {
				res.end('{"ok":true}');
				let received = 0;
				req.on('data', (chunk: Buffer) => {
					received += chunk.length;
					if (received >= 1024 * 1024) req.socket.destroy();
				});
			});

			const response = await invokeAxios({
				url: server.url,
				method: 'POST',
				data: stream,
				maxBodyLength: Infinity,
				httpAgent: agent,
			});
			await vi.waitFor(() => expect(stream.destroyed).toBe(true));

			expect(response.data).toEqual({ ok: true });
			expect(stream.readableEnded).toBe(false);
			expect(fileHandle.fd).toBe(-1);
		});

		it('should destroy the stream of a multipart body when the server answers and drops the connection before the upload ends', async () => {
			const { fileHandle, stream } = await openUpload();
			const formData = new FormData();
			formData.append('name', 'n8n');
			formData.append('file', stream, { filename: 'upload.bin' });
			server = await startServer((req, res) => {
				res.end('{"ok":true}');
				let received = 0;
				req.on('data', (chunk: Buffer) => {
					received += chunk.length;
					if (received >= 1024 * 1024) req.socket.destroy();
				});
			});

			const response = await invokeAxios({
				url: server.url,
				method: 'POST',
				data: formData,
				headers: formData.getHeaders(),
				maxBodyLength: Infinity,
				httpAgent: agent,
			});
			await vi.waitFor(() => expect(stream.destroyed).toBe(true));

			expect(response.data).toEqual({ ok: true });
			expect(stream.readableEnded).toBe(false);
			expect(fileHandle.fd).toBe(-1);
		});

		it('should send the whole stream when the server answers before it has read the upload', async () => {
			const { fileHandle, stream } = await openUpload();
			let received = 0;
			server = await startServer((req, res) => {
				res.end('{"ok":true}');
				req.on('data', (chunk: Buffer) => (received += chunk.length));
			});

			const response = await invokeAxios({
				url: server.url,
				method: 'POST',
				data: stream,
				maxBodyLength: Infinity,
				httpAgent: agent,
			});
			await vi.waitFor(() => expect(received).toBe(fileSize));

			expect(response.data).toEqual({ ok: true });
			expect(stream.destroyed).toBe(true);
			expect(stream.readableEnded).toBe(true);
			expect(fileHandle.fd).toBe(-1);
		});
	});
});

import type { Logger } from '@n8n/backend-common';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mock } from 'vitest-mock-extended';

import type { AzureBlobConfig } from '../azure-blob.config';
import { AzureBlobService } from '../azure-blob.service.ee';

// Uses the real Azure SDK against a local fake Blob endpoint. The other test
// file mocks the SDK, so it cannot show how the SDK splits a read into requests.

const OLD_BLOB = '{"data":"old"}';
const NEW_BLOB = '{"data":"new and longer"}';

describe('AzureBlobService against a fake Blob endpoint', () => {
	let server: Server;
	let blob: Buffer;
	let blobAfterFirstRequest: Buffer | undefined;

	// Simulates a concurrent write that lands right after the first request.
	const applyPendingWrite = () => {
		if (!blobAfterFirstRequest) return;
		blob = blobAfterFirstRequest;
		blobAfterFirstRequest = undefined;
	};

	const headers = (body: Buffer) => ({
		etag: `"${body.length}"`,
		'last-modified': new Date().toUTCString(),
		'x-ms-blob-type': 'BlockBlob',
		'x-ms-version': '2025-11-05',
		'x-ms-request-id': 'request-id',
		'content-type': 'application/json',
	});

	beforeAll(async () => {
		server = createServer((req, res) => {
			if (req.method === 'HEAD') {
				res.writeHead(200, { ...headers(blob), 'content-length': blob.length });
				res.end();
				applyPendingWrite();
				return;
			}

			if (req.method === 'GET') {
				const range = /bytes=(\d+)-(\d*)/.exec(String(req.headers['x-ms-range'] ?? ''));
				const start = range ? Number(range[1]) : 0;
				const end = range?.[2] ? Math.min(Number(range[2]), blob.length - 1) : blob.length - 1;
				const body = blob.subarray(start, end + 1);
				res.writeHead(range ? 206 : 200, {
					...headers(blob),
					'content-length': body.length,
					...(range ? { 'content-range': `bytes ${start}-${end}/${blob.length}` } : {}),
				});
				res.end(body);
				applyPendingWrite();
				return;
			}

			res.writeHead(400).end();
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	});

	afterAll(async () => {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	});

	const createService = () => {
		const { port } = server.address() as AddressInfo;
		const accountKey = Buffer.from('test-key').toString('base64');
		return new AzureBlobService(
			mock<Logger>(),
			mock<AzureBlobConfig>({
				connectionString: `DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=${accountKey};BlobEndpoint=http://127.0.0.1:${port}/devstoreaccount1;`,
				containerName: 'n8n',
			}),
		);
	};

	describe('get in buffer mode', () => {
		it('returns the whole blob when a write lands during the read', async () => {
			blob = Buffer.from(OLD_BLOB);
			blobAfterFirstRequest = Buffer.from(NEW_BLOB);

			const result = await createService().get('bundle.json', { mode: 'buffer' });

			expect(result.toString('utf-8')).toBe('{"data":"old"}');
		});
	});
});

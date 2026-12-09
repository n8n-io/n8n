import { createHash } from 'node:crypto';
import { DeleteObjectsCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { md5Middleware } from '../object-store.service.ee';
import type { HttpRequest } from '@smithy/protocol-http';

describe('md5Middleware', () => {
	it('should add Content-MD5 for DeleteObjectsCommand', async () => {
		const body = '<Delete><Object><Key>file.txt</Key></Object></Delete>';
		const headers: Record<string, string> = {};

		const next = vi.fn(async (args) => args);

		const middleware = md5Middleware(next, {
			commandName: 'DeleteObjectsCommand',
		} as never);

		await middleware({
			request: {
				headers,
				body,
			},
		} as never);

		const expectedMD5 = createHash('md5').update(body).digest('base64');

		expect(headers['Content-MD5']).toBe(expectedMD5);
		expect(next).toHaveBeenCalledTimes(1);
	});

	it('should remove existing checksum headers', async () => {
		const body = '<Delete></Delete>';
		const headers: Record<string, string> = {
			'x-amz-checksum-crc32': 'old-checksum',
			'x-amz-sdk-checksum-algorithm': 'CRC32',
		};

		const next = vi.fn(async (args) => args);

		const middleware = md5Middleware(next, {
			commandName: 'DeleteObjectsCommand',
		} as never);

		await middleware({
			request: { headers, body },
		} as never);

		expect(headers).not.toHaveProperty('x-amz-checksum-crc32');
		expect(headers).not.toHaveProperty('x-amz-sdk-checksum-algorithm');
		expect(headers).toHaveProperty('Content-MD5');
	});

	it('should replace an existing Content-MD5 header', async () => {
		const body = '<Delete></Delete>';
		const headers: Record<string, string> = {
			'content-md5': 'old-md5-value',
		};

		const next = vi.fn(async (args) => args);

		const middleware = md5Middleware(next, {
			commandName: 'DeleteObjectsCommand',
		} as never);

		await middleware({
			request: { headers, body },
		} as never);

		const expectedMD5 = createHash('md5').update(body).digest('base64');

		const contentMD5Headers = Object.keys(headers).filter(
			(header) => header.toLowerCase() === 'content-md5',
		);

		expect(contentMD5Headers).toHaveLength(1);
		expect(headers['Content-MD5']).toBe(expectedMD5);
		expect(next).toHaveBeenCalledTimes(1);
	});

	it('should not modify requests for other commands', async () => {
		const headers: Record<string, string> = {
			'x-amz-checksum-crc32': 'existing-checksum',
		};

		const next = vi.fn(async (args) => args);

		const middleware = md5Middleware(next, {
			commandName: 'PutObjectCommand',
		} as never);

		await middleware({
			request: {
				headers,
				body: 'test-body',
			},
		} as never);

		expect(headers).toEqual({
			'x-amz-checksum-crc32': 'existing-checksum',
		});
		expect(headers).not.toHaveProperty('Content-MD5');
		expect(next).toHaveBeenCalledTimes(1);
	});

	it('should add Content-MD5 to the actual DeleteObjects HTTP request', async () => {
		let capturedRequest: { headers: Record<string, string>; body?: unknown } | undefined;

		const client = new S3Client({
			region: 'us-east-1',
			credentials: {
				accessKeyId: 'test',
				secretAccessKey: 'test',
			},
			endpoint: 'http://localhost:9000',
			forcePathStyle: true,
			requestHandler: {
				handle: async (request: HttpRequest) => {
					capturedRequest = request;

					return {
						response: {
							statusCode: 200,
							headers: {},
							body: new TextEncoder().encode(
								'<DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"></DeleteResult>',
							),
						},
					};
				},
			},
		});

		client.middlewareStack.add(md5Middleware, {
			step: 'build',
			priority: 'low',
			name: 'addMD5ChecksumForDeleteObjects',
		});

		await client.send(
			new DeleteObjectsCommand({
				Bucket: 'test-bucket',
				Delete: {
					Objects: [{ Key: 'file.txt' }],
				},
			}),
		);

		expect(capturedRequest).toBeDefined();

		const body = capturedRequest?.body;

		expect(body).toBeDefined();

		const expectedMD5 = createHash('md5')
			.update(body as string | Uint8Array)
			.digest('base64');

		expect(capturedRequest?.headers['Content-MD5']).toBe(expectedMD5);

		client.destroy();
	});

	it('should not fail when sending HeadBucketCommand', async () => {
		const client = new S3Client({
			region: 'us-east-1',
			credentials: {
				accessKeyId: 'test',
				secretAccessKey: 'test',
			},
			endpoint: 'http://localhost:9000',
			forcePathStyle: true,
			requestHandler: {
				handle: async () => ({
					response: {
						statusCode: 200,
						headers: {},
						body: new Uint8Array(),
					},
				}),
			},
		});

		client.middlewareStack.add(md5Middleware, {
			step: 'build',
			priority: 'low',
			name: 'addMD5ChecksumForDeleteObjects',
		});

		await expect(
			client.send(new HeadBucketCommand({ Bucket: 'test-bucket' })),
		).resolves.toBeDefined();

		client.destroy();
	});
});

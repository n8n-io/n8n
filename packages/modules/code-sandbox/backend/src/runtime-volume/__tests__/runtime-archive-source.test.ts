import { OutboundHttp } from '@n8n/backend-network';
import { startServer, type LocalServer } from '@n8n/backend-network/testing';
import { Container } from '@n8n/di';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

import {
	hashWithSizeLimit,
	RuntimeArchiveDownloadError,
	RuntimeArchiveSource,
	RuntimeArchiveTooLargeError,
	type RuntimeArchive,
} from '../runtime-archive-source';

const CONTENT = 'runtime archive';
const CONTENT_DIGEST = 'sha256:88abe6efdeb869c712cde5fd6c8c648d8bd5bb0b12842db1601e85b3ab9287b8';

describe('RuntimeArchiveSource', () => {
	const signal = new AbortController().signal;
	let source: RuntimeArchiveSource;
	let server: LocalServer;
	let directory: string;

	beforeAll(async () => {
		source = new RuntimeArchiveSource(Container.get(OutboundHttp));
		directory = await mkdtemp(join(tmpdir(), 'runtime-archive-source-test-'));
		server = await startServer((req, res) => {
			if (req.url === '/archive.tar.gz') {
				res.writeHead(200).end(CONTENT);
			} else if (req.url === '/moved') {
				res.writeHead(302, { Location: '/archive.tar.gz' }).end();
			} else {
				res.writeHead(404).end('not found');
			}
		});
	});

	afterAll(async () => {
		await server.close();
		await rm(directory, { recursive: true, force: true });
	});

	describe('with an http URL', () => {
		it.each(['/archive.tar.gz', '/moved'])(
			'gives the download of %s as a file with its digest, and deletes it after the use',
			async (path) => {
				let archive: RuntimeArchive | undefined;

				const content = await source.withArchive(
					new URL(server.url + path),
					signal,
					async (downloaded) => {
						archive = downloaded;
						return await readFile(downloaded.path, 'utf8');
					},
				);

				expect(content).toBe(CONTENT);
				expect(archive?.digest).toBe(CONTENT_DIGEST);
				expect(existsSync(dirname(archive!.path))).toBe(false);
			},
		);

		it('deletes the download when the use fails', async () => {
			let archive: RuntimeArchive | undefined;
			const failure = new Error('publish failed');

			const use = source.withArchive(
				new URL(`${server.url}/archive.tar.gz`),
				signal,
				async (downloaded) => {
					archive = downloaded;
					throw failure;
				},
			);

			await expect(use).rejects.toBe(failure);
			expect(existsSync(dirname(archive!.path))).toBe(false);
		});

		it('fails with the status when the server has no archive, and does not call the use', async () => {
			const use = vi.fn();

			const error: unknown = await source
				.withArchive(new URL(`${server.url}/missing`), signal, use)
				.catch((e: unknown) => e);

			expect(error).toBeInstanceOf(RuntimeArchiveDownloadError);
			expect(error).toHaveProperty('message', 'The download of the code runtime archive failed');
			expect(error).toHaveProperty('extra', { status: 404 });
			expect(use).not.toHaveBeenCalled();
		});

		it('stops when the signal is aborted', async () => {
			const use = vi.fn();

			const download = source.withArchive(
				new URL(`${server.url}/archive.tar.gz`),
				AbortSignal.abort(),
				use,
			);

			await expect(download).rejects.toThrow();
			expect(use).not.toHaveBeenCalled();
		});
	});

	describe('with a file URL', () => {
		it('gives the file itself with its digest, and keeps it', async () => {
			const path = join(directory, 'code runtime.tar.gz');
			await writeFile(path, CONTENT);
			const use = vi.fn().mockResolvedValue('published');

			const result = await source.withArchive(pathToFileURL(path), signal, use);

			expect(result).toBe('published');
			expect(use).toHaveBeenCalledExactlyOnceWith({ path, digest: CONTENT_DIGEST });
			expect(await readFile(path, 'utf8')).toBe(CONTENT);
		});

		it('stops when the signal is aborted', async () => {
			const path = join(directory, 'aborted.tar.gz');
			await writeFile(path, CONTENT);
			const use = vi.fn();

			const read = source.withArchive(pathToFileURL(path), AbortSignal.abort(), use);

			await expect(read).rejects.toHaveProperty('name', 'AbortError');
			expect(use).not.toHaveBeenCalled();
		});

		it('fails when the file is larger than the sandbox service accepts, and does not call the use', async () => {
			const path = join(directory, 'too-large.tar.gz');
			await writeFile(path, '');
			await truncate(path, 4 * 1024 ** 3 + 1);
			const use = vi.fn();

			const read = source.withArchive(pathToFileURL(path), signal, use);

			await expect(read).rejects.toBeInstanceOf(RuntimeArchiveTooLargeError);
			expect(use).not.toHaveBeenCalled();
		});

		it('fails when the file does not exist, and does not call the use', async () => {
			const use = vi.fn();
			const url = pathToFileURL(join(directory, 'missing.tar.gz'));

			await expect(source.withArchive(url, signal, use)).rejects.toHaveProperty('code', 'ENOENT');
			expect(use).not.toHaveBeenCalled();
		});
	});
});

describe('hashWithSizeLimit', () => {
	const chunks = () => Readable.from([Buffer.from('ab'), Buffer.from('cd')]);

	async function collect(maxBytes: number) {
		const hash = createHash('sha256');
		const passed: Buffer[] = [];
		await pipeline(chunks(), hashWithSizeLimit(hash, maxBytes), async (source) => {
			for await (const chunk of source) {
				passed.push(chunk as Buffer);
			}
		});
		return { content: Buffer.concat(passed).toString(), digest: hash.digest('hex') };
	}

	it('passes on and hashes chunks up to the limit', async () => {
		expect(await collect(4)).toEqual({
			content: 'abcd',
			digest: '88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589',
		});
	});

	it('fails when the chunks hold more than the limit', async () => {
		const error: unknown = await collect(3).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(RuntimeArchiveTooLargeError);
		expect(error).toHaveProperty(
			'message',
			'The code runtime archive is larger than the sandbox service accepts',
		);
		expect(error).toHaveProperty('extra', { maxBytes: 3 });
	});
});

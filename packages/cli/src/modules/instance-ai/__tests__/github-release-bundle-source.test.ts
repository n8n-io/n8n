import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { CustomFetch } from '@n8n/backend-network';
import { vi, type Mock } from 'vitest';

import * as verifierModule from '../sandbox/assistant-bundle-verifier';
import {
	ReleaseArchiveSource,
	ReleaseArchiveVerificationError,
	buildN8nReleaseAssetUrl,
} from '../sandbox/github-release-bundle-source';

const RELEASE_URL = 'https://github.com/n8n-io/n8n/releases/download/n8n%403.4.1';
const ASSET_URL = `${RELEASE_URL}/n8n-assistant-3.4.1.tar.gz`;
const ATTESTATION_URL = `${ASSET_URL}.sigstore.json`;
const SIGNED_ASSET_URL = 'https://release-assets.githubusercontent.com/signed/bundle.tar.gz';
const MIRROR_URL = 'https://mirror.example/n8n/n8n-assistant-3.4.1.tar.gz?token=secret';
const ATTESTATION = { mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json' };
const ARCHIVE_BYTES = Buffer.from('archive bytes');
/** sha256 of `ARCHIVE_BYTES`. */
const ARCHIVE_SHA256 = 'cc9c340301ad4ba5e54aa24b442ff938d1ed84f7f32c4c5a73773c58af37bd1b';
const EXPECTED_RELEASE = {
	releaseVersion: '3.4.1',
	acceptedSubjectNames: ['n8n-assistant-3.4.1.tar.gz', 'n8n-assistant-3.4.1-linux-arm64.tar.gz'],
};

const fetchMocks: Mock<CustomFetch>[] = [];

function createFetch(respond: (url: string) => Response) {
	const fetch = vi.fn<CustomFetch>(async (input, _init) =>
		respond(input instanceof Request ? input.url : input.toString()),
	);
	fetchMocks.push(fetch);
	return fetch;
}

async function expectVerificationError(result: Promise<unknown>, expectedMessage: string) {
	await expect(result).rejects.toBeInstanceOf(ReleaseArchiveVerificationError);
	await expect(result).rejects.toThrow(expectedMessage);
}

/** Any other error is temporary, so the caller retries it. */
async function expectTemporaryError(result: Promise<unknown>, expectedMessage: string) {
	await expect(result).rejects.not.toBeInstanceOf(ReleaseArchiveVerificationError);
	await expect(result).rejects.toThrow(expectedMessage);
}

function redirectTo(location: string): Response {
	return new Response(null, { status: 302, headers: { location } });
}

/** Serves the attestation of `archiveUrl`, and answers every other request with `respond`. */
function createArchiveFetch(respond: (url: string) => Response, archiveUrl = ASSET_URL) {
	const attestationUrl = new URL(archiveUrl);
	attestationUrl.pathname += '.sigstore.json';
	return createFetch((url) =>
		url === attestationUrl.toString() ? Response.json(ATTESTATION) : respond(url),
	);
}

describe('ReleaseArchiveSource', () => {
	let workTmpDir: string;
	let findViolation: Mock<typeof verifierModule.findReleaseAttestationViolation>;

	beforeEach(async () => {
		workTmpDir = await mkdtemp(join(tmpdir(), 'n8n-source-test-'));
		findViolation = vi
			.spyOn(verifierModule, 'findReleaseAttestationViolation')
			.mockReturnValue(undefined);
	});

	afterEach(async () => {
		for (const [, init] of fetchMocks.flatMap((fetch) => fetch.mock.calls)) {
			expect(init).toMatchObject({
				redirect: 'manual',
				headers: expect.objectContaining({ 'Accept-Encoding': 'identity' }),
			});
		}
		fetchMocks.length = 0;
		vi.restoreAllMocks();
		await rm(workTmpDir, { recursive: true, force: true });
	});

	async function acquire(
		fetch: CustomFetch,
		{ location = ASSET_URL, maxArchiveBytes }: { location?: string; maxArchiveBytes?: number } = {},
	) {
		const source = new ReleaseArchiveSource({ fetch, tmpDir: workTmpDir, maxArchiveBytes });
		return await source.acquire(new URL(location), EXPECTED_RELEASE, new AbortController().signal);
	}

	it('builds the URL of an asset of the n8n release', () => {
		expect(buildN8nReleaseAssetUrl('3.4.1', 'n8n-assistant-3.4.1.tar.gz').toString()).toBe(
			ASSET_URL,
		);
	});

	it('downloads the attestation first, then verifies it against the downloaded archive', async () => {
		const fetch = createArchiveFetch((url) => {
			if (url === ASSET_URL) return redirectTo(SIGNED_ASSET_URL);
			if (url === SIGNED_ASSET_URL) {
				return new Response(new Uint8Array(ARCHIVE_BYTES), {
					headers: { 'content-length': String(ARCHIVE_BYTES.length) },
				});
			}
			throw new Error(`Unexpected URL: ${url}`);
		});

		const archive = await acquire(fetch);

		expect(fetch.mock.calls.map(([url]) => url)).toEqual([
			ATTESTATION_URL,
			ASSET_URL,
			SIGNED_ASSET_URL,
		]);
		expect(findViolation).toHaveBeenCalledWith(ATTESTATION, {
			...EXPECTED_RELEASE,
			sha256Hex: ARCHIVE_SHA256,
		});
		expect(archive.digest).toBe(`sha256:${ARCHIVE_SHA256}`);
		expect(await readFile(archive.filePath)).toEqual(ARCHIVE_BYTES);
		await archive.cleanup();
		expect(await readdir(workTmpDir)).toEqual([]);
	});

	it('refuses an archive that the attestation does not sign and removes the download', async () => {
		findViolation.mockReturnValue('Attestation signs the archive as ["other.tar.gz"]');
		const fetch = createArchiveFetch(() => new Response(new Uint8Array(ARCHIVE_BYTES)));

		await expectVerificationError(
			acquire(fetch),
			'Attestation verification failed: Attestation signs the archive as ["other.tar.gz"]',
		);
		expect(await readdir(workTmpDir)).toEqual([]);
	});

	it('reads the attestation of an https location from its path plus .sigstore.json, keeping the query', async () => {
		const cdnUrl = 'https://cdn.example/blob?signature=abc';
		const fetch = createArchiveFetch((url) => {
			if (url === MIRROR_URL) return redirectTo(cdnUrl);
			if (url === cdnUrl) return new Response(new Uint8Array(ARCHIVE_BYTES));
			throw new Error(`Unexpected URL: ${url}`);
		}, MIRROR_URL);

		const archive = await acquire(fetch, { location: MIRROR_URL });

		expect(fetch.mock.calls.map(([url]) => url)).toEqual([
			'https://mirror.example/n8n/n8n-assistant-3.4.1.tar.gz.sigstore.json?token=secret',
			MIRROR_URL,
			cdnUrl,
		]);
		expect(archive.digest).toBe(`sha256:${ARCHIVE_SHA256}`);
		await archive.cleanup();
	});

	it('leaves the query of the location out of errors', async () => {
		const fetch = createFetch(() => new Response('Not Found', { status: 404 }));

		await expectTemporaryError(
			acquire(fetch, { location: MIRROR_URL }),
			'Failed to download https://mirror.example/n8n/n8n-assistant-3.4.1.tar.gz.sigstore.json (HTTP 404)',
		);
	});

	it('passes a network failure through as a temporary error', async () => {
		const networkError = new TypeError('fetch failed');
		const fetch = vi.fn<CustomFetch>(async () => {
			throw networkError;
		});

		await expect(acquire(fetch)).rejects.toBe(networkError);
	});

	it('retries later and skips the archive when the release has no attestation yet', async () => {
		const fetch = createFetch(() => new Response('Not Found', { status: 404 }));

		await expectTemporaryError(acquire(fetch), `Failed to download ${ATTESTATION_URL} (HTTP 404)`);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it.each([
		['an http: URL', 'http://mirror.example/n8n-assistant-3.4.1.tar.gz', 'non-HTTPS'],
		['an ftp: URL', 'ftp://mirror.example/n8n-assistant-3.4.1.tar.gz', 'non-HTTPS'],
		['credentials', 'https://user:secret@mirror.example/n8n-assistant-3.4.1.tar.gz', 'credentials'],
	])('refuses a location with %s without a request', async (_label, location, expectedMessage) => {
		const fetch = createFetch(() => new Response(new Uint8Array(ARCHIVE_BYTES)));

		await expectVerificationError(acquire(fetch, { location }), expectedMessage);
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([
		['is larger than 2 MiB', new Uint8Array(2 * 1024 * 1024 + 1), 'exceeds maximum size'],
		['holds more than one JSON value', '{}\n{}\n', 'is not valid JSON'],
	])('refuses an attestation that %s', async (_label, body, expectedMessage) => {
		const fetch = createFetch(() => new Response(body));

		await expectVerificationError(acquire(fetch), expectedMessage);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	describe.each([
		['attestation', 0],
		['archive', 1],
	])('redirects of the %s', (asset, requestsBefore) => {
		const createRedirectFetch = (location: string) =>
			asset === 'archive'
				? createArchiveFetch(() => redirectTo(location))
				: createFetch(() => redirectTo(location));

		it.each([
			['a non-HTTPS URL', 'http://release-assets.githubusercontent.com/bundle.tar.gz', 'non-HTTPS'],
			['another host', 'https://attacker.example/bundle.tar.gz', 'unexpected host'],
			['another port', 'https://github.com:8443/bundle.tar.gz', 'unexpected host'],
			['a URL with credentials', 'https://user:secret@github.com/bundle.tar.gz', 'credentials'],
			[
				'another GitHub content host',
				'https://raw.githubusercontent.com/n8n-io/n8n/master/bundle.tar.gz',
				'unexpected host',
			],
		])('refuses a redirect to %s', async (_label, location, expectedMessage) => {
			const fetch = createRedirectFetch(location);

			await expectVerificationError(acquire(fetch), expectedMessage);
			expect(fetch).toHaveBeenCalledTimes(requestsBefore + 1);
		});

		it('stops after 5 redirects', async () => {
			const fetch = createRedirectFetch(SIGNED_ASSET_URL);

			await expectTemporaryError(acquire(fetch), 'Exceeded maximum redirects (5)');
			expect(fetch).toHaveBeenCalledTimes(requestsBefore + 6);
		});
	});

	it.each([
		['declares', { 'content-length': '2048' }],
		['streams without declaring', undefined],
	])(
		'refuses an archive that %s more than the size cap and removes the download',
		async (_label, headers) => {
			const fetch = createArchiveFetch(() => new Response(new Uint8Array(2048), { headers }));

			await expectVerificationError(acquire(fetch, { maxArchiveBytes: 1024 }), 'maximum size');
			expect(await readdir(workTmpDir)).toEqual([]);
		},
	);

	it('accepts an encoded attestation and archive whose Content-Length counts the encoded bytes', async () => {
		const encoded = { 'content-encoding': 'gzip', 'content-length': '5' };
		const fetch = createFetch((url) =>
			url === ATTESTATION_URL
				? new Response(JSON.stringify(ATTESTATION), { headers: encoded })
				: new Response(new Uint8Array(ARCHIVE_BYTES), { headers: encoded }),
		);

		const archive = await acquire(fetch);

		expect(archive.digest).toBe(`sha256:${ARCHIVE_SHA256}`);
		await archive.cleanup();
	});

	it('refuses an encoded archive over the size cap while it streams', async () => {
		const fetch = createArchiveFetch(
			() =>
				new Response(new Uint8Array(2048), {
					headers: { 'content-encoding': 'gzip', 'content-length': '10' },
				}),
		);

		await expectVerificationError(
			acquire(fetch, { maxArchiveBytes: 1024 }),
			`${ASSET_URL} exceeds maximum size (1024 bytes)`,
		);
		expect(await readdir(workTmpDir)).toEqual([]);
	});

	it('refuses an archive shorter than its Content-Length', async () => {
		const fetch = createArchiveFetch(
			() => new Response(new Uint8Array(100), { headers: { 'content-length': '200' } }),
		);

		await expectTemporaryError(
			acquire(fetch),
			`Download of ${ASSET_URL} is incomplete (received 100 of 200 bytes)`,
		);
		expect(await readdir(workTmpDir)).toEqual([]);
	});

	describe('file: location', () => {
		let sourceDir: string;
		let archivePath: string;

		beforeEach(async () => {
			sourceDir = await mkdtemp(join(tmpdir(), 'n8n-source-files-'));
			archivePath = join(sourceDir, 'n8n-assistant-3.4.1.tar.gz');
			await writeFile(archivePath, ARCHIVE_BYTES);
			await writeFile(`${archivePath}.sigstore.json`, JSON.stringify(ATTESTATION));
		});

		afterEach(async () => {
			await rm(sourceDir, { recursive: true, force: true });
		});

		it('verifies and returns a private copy that later changes to the file do not reach', async () => {
			const fetch = createFetch(() => new Response(null, { status: 500 }));

			const archive = await acquire(fetch, { location: pathToFileURL(archivePath).toString() });
			await writeFile(archivePath, 'replaced after verification');

			expect(fetch).not.toHaveBeenCalled();
			expect(findViolation).toHaveBeenCalledWith(ATTESTATION, {
				...EXPECTED_RELEASE,
				sha256Hex: ARCHIVE_SHA256,
			});
			expect(archive.filePath.startsWith(workTmpDir)).toBe(true);
			expect(archive.digest).toBe(`sha256:${ARCHIVE_SHA256}`);
			expect(await readFile(archive.filePath)).toEqual(ARCHIVE_BYTES);
			await archive.cleanup();
		});

		it('refuses a file larger than the size cap and removes the copy', async () => {
			await writeFile(archivePath, new Uint8Array(2048));

			await expectVerificationError(
				acquire(
					createFetch(() => new Response(null)),
					{
						location: pathToFileURL(archivePath).toString(),
						maxArchiveBytes: 1024,
					},
				),
				'maximum size',
			);
			expect(await readdir(workTmpDir)).toEqual([]);
		});

		it('fails without a copy when the file has no attestation next to it', async () => {
			await rm(`${archivePath}.sigstore.json`);

			await expect(
				acquire(
					createFetch(() => new Response(null)),
					{
						location: pathToFileURL(archivePath).toString(),
					},
				),
			).rejects.toMatchObject({ code: 'ENOENT' });
			expect(await readdir(workTmpDir)).toEqual([]);
		});
	});
});

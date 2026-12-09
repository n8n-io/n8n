import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CustomFetch } from '@n8n/backend-network';
import * as tar from 'tar';
import { vi } from 'vitest';

import * as verifierModule from '../sandbox/assistant-bundle-verifier';
import { GitHubReleaseAssistantBundleSource } from '../sandbox/github-release-bundle-source';

const RELEASE_URL = 'https://github.com/n8n-io/n8n/releases/download/n8n%403.4.1';
const ASSET_URL = `${RELEASE_URL}/n8n-assistant-3.4.1.tar.gz`;
const ATTESTATION_URL = `${ASSET_URL}.sigstore.json`;
const SIGNED_ASSET_URL = 'https://release-assets.githubusercontent.com/signed/bundle.tar.gz';
const ATTESTATION = { mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json' };

async function createBundleBytes(): Promise<Buffer> {
	const dir = await mkdtemp(join(tmpdir(), 'n8n-bundle-fixture-'));
	try {
		await writeFile(
			join(dir, '.assistant-bundle-manifest.json'),
			JSON.stringify({ schemaVersion: 1, n8nVersion: '3.4.1' }),
		);
		const archivePath = join(dir, 'bundle.tar.gz');
		await tar.create({ gzip: true, file: archivePath, cwd: dir }, [
			'.assistant-bundle-manifest.json',
		]);
		return await readFile(archivePath);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

function createFetch(respond: (url: string) => Response) {
	return vi.fn<CustomFetch>(async (input) =>
		respond(input instanceof Request ? input.url : input.toString()),
	);
}

function redirectTo(location: string): Response {
	return new Response(null, { status: 302, headers: { location } });
}

/** Serves the attestation, and answers every other request with `respond`. */
function createArchiveFetch(respond: (url: string) => Response) {
	return createFetch((url) =>
		url === ATTESTATION_URL ? Response.json(ATTESTATION) : respond(url),
	);
}

describe('GitHubReleaseAssistantBundleSource', () => {
	let workTmpDir: string;

	beforeEach(async () => {
		workTmpDir = await mkdtemp(join(tmpdir(), 'n8n-source-test-'));
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await rm(workTmpDir, { recursive: true, force: true });
	});

	async function acquire(fetch: CustomFetch, maxBundleBytes?: number) {
		const source = new GitHubReleaseAssistantBundleSource({
			fetch,
			tmpDir: workTmpDir,
			maxBundleBytes,
		});
		return await source.acquire('3.4.1', new AbortController().signal);
	}

	it('downloads the attestation first, then verifies it against the downloaded archive', async () => {
		const bundleBytes = await createBundleBytes();
		const sha256Hex = createHash('sha256').update(bundleBytes).digest('hex');
		const verifySpy = vi
			.spyOn(verifierModule, 'verifyAssistantBundleAttestation')
			.mockImplementation(() => {});
		const fetch = createArchiveFetch((url) => {
			if (url === ASSET_URL) return redirectTo(SIGNED_ASSET_URL);
			if (url === SIGNED_ASSET_URL) {
				return new Response(new Uint8Array(bundleBytes), {
					headers: { 'content-length': String(bundleBytes.length) },
				});
			}
			throw new Error(`Unexpected URL: ${url}`);
		});

		const bundle = await acquire(fetch);

		expect(fetch.mock.calls.map(([url]) => url)).toEqual([
			ATTESTATION_URL,
			ASSET_URL,
			SIGNED_ASSET_URL,
		]);
		expect(verifySpy).toHaveBeenCalledWith(ATTESTATION, {
			name: 'n8n-assistant-3.4.1.tar.gz',
			sha256Hex,
		});
		expect(bundle.digest).toBe(`sha256:${sha256Hex}`);
		expect(await readFile(bundle.filePath)).toEqual(bundleBytes);
		await bundle.cleanup();
		expect(await readdir(workTmpDir)).toEqual([]);
	});

	it('retries later and skips the archive when the release has no attestation yet', async () => {
		const fetch = createFetch(() => new Response('Not Found', { status: 404 }));

		await expect(acquire(fetch)).rejects.toMatchObject({
			kind: 'transient',
			message:
				'Failed to download n8n-assistant-3.4.1.tar.gz.sigstore.json from the n8n@3.4.1 release (HTTP 404)',
		});
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it.each([
		['is larger than 2 MiB', new Uint8Array(2 * 1024 * 1024 + 1), 'exceeds maximum size'],
		['holds more than one JSON value', '{}\n{}\n', 'is not valid JSON'],
	])('refuses an attestation that %s', async (_label, body, expectedMessage) => {
		const fetch = createFetch(() => new Response(body));

		await expect(acquire(fetch)).rejects.toMatchObject({
			kind: 'integrity',
			message: expect.stringContaining(expectedMessage),
		});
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

			await expect(acquire(fetch)).rejects.toMatchObject({
				kind: 'integrity',
				message: expect.stringContaining(expectedMessage),
			});
			expect(fetch).toHaveBeenCalledTimes(requestsBefore + 1);
		});

		it('stops after 5 redirects', async () => {
			const fetch = createRedirectFetch(SIGNED_ASSET_URL);

			await expect(acquire(fetch)).rejects.toThrow('Exceeded maximum redirects (5)');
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

			await expect(acquire(fetch, 1024)).rejects.toMatchObject({
				kind: 'integrity',
				message: expect.stringContaining('maximum size'),
			});
			expect(await readdir(workTmpDir)).toEqual([]);
		},
	);

	it('refuses an archive shorter than its Content-Length', async () => {
		const fetch = createArchiveFetch(
			() => new Response(new Uint8Array(100), { headers: { 'content-length': '200' } }),
		);

		await expect(acquire(fetch)).rejects.toMatchObject({
			kind: 'transient',
			message: 'Assistant bundle download is incomplete (received 100 of 200 bytes)',
		});
		expect(await readdir(workTmpDir)).toEqual([]);
	});
});

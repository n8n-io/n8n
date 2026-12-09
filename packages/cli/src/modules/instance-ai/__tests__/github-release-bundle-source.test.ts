import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { CustomFetch } from '@n8n/backend-network';
import * as tar from 'tar';
import { vi } from 'vitest';

import { AssistantBundleSourceError, GitHubReleaseAssistantBundleSource } from '../sandbox';
import * as verifierModule from '../sandbox/assistant-bundle-verifier';

async function createSampleBundleBytes(manifest: Record<string, unknown>): Promise<Buffer> {
	const dir = await mkdtemp(join(tmpdir(), 'n8n-bundle-fixture-'));
	try {
		await writeFile(join(dir, '.assistant-bundle-manifest.json'), JSON.stringify(manifest), 'utf8');
		const archivePath = join(dir, 'bundle.tar.gz');
		await tar.create({ gzip: true, file: archivePath, cwd: dir }, [
			'.assistant-bundle-manifest.json',
		]);
		return await readFile(archivePath);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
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

	it('follows HTTPS redirects, hashes while streaming, verifies attestation and manifest version, and cleans up', async () => {
		const bundleBytes = await createSampleBundleBytes({
			schemaVersion: 1,
			n8nVersion: '3.4.1',
		});
		const expectedHex = createHash('sha256').update(bundleBytes).digest('hex');
		const verifySpy = vi
			.spyOn(verifierModule, 'verifyAssistantBundleAttestation')
			.mockImplementation(() => {});

		const fetchMock = vi.fn<CustomFetch>(async (input) => {
			const url = String(input);
			if (
				url ===
				'https://github.com/n8n-io/n8n/releases/download/n8n%403.4.1/n8n-assistant-3.4.1.tar.gz'
			) {
				return new Response(null, {
					status: 302,
					headers: {
						location: 'https://release-assets.githubusercontent.com/signed/bundle.tar.gz',
					},
				});
			}
			if (url === 'https://release-assets.githubusercontent.com/signed/bundle.tar.gz') {
				return new Response(new Uint8Array(bundleBytes), {
					status: 200,
					headers: { 'content-length': String(bundleBytes.length) },
				});
			}
			if (url === `https://api.github.com/repos/n8n-io/n8n/attestations/sha256:${expectedHex}`) {
				return new Response(JSON.stringify({ attestations: [{ bundle: {} }] }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				});
			}
			throw new Error(`Unexpected URL: ${url}`);
		});

		const source = new GitHubReleaseAssistantBundleSource({
			fetch: fetchMock,
			tmpDir: workTmpDir,
		});

		const acquired = await source.acquire('3.4.1', new AbortController().signal);
		expect(acquired.digest).toBe(`sha256:${expectedHex}`);
		expect(acquired.size).toBe(bundleBytes.length);
		expect(existsSync(acquired.filePath)).toBe(true);
		expect(verifySpy).toHaveBeenCalledWith([{ bundle: {} }], expectedHex, undefined);

		const tempDir = dirname(acquired.filePath);
		await acquired.cleanup();
		expect(existsSync(tempDir)).toBe(false);
	});

	it('maps a 404 release asset to not_found', async () => {
		const fetchMock = vi.fn<CustomFetch>(async () => new Response(null, { status: 404 }));
		const source = new GitHubReleaseAssistantBundleSource({
			fetch: fetchMock,
			tmpDir: workTmpDir,
		});

		await expect(source.acquire('3.4.1', new AbortController().signal)).rejects.toMatchObject({
			name: 'AssistantBundleSourceError',
			kind: 'not_found',
		});
	});

	it('rejects an HTTP redirect downgrade with integrity error', async () => {
		const fetchMock = vi.fn<CustomFetch>(
			async () =>
				new Response(null, {
					status: 302,
					headers: { location: 'http://insecure.example/bundle.tar.gz' },
				}),
		);
		const source = new GitHubReleaseAssistantBundleSource({
			fetch: fetchMock,
			tmpDir: workTmpDir,
		});

		await expect(source.acquire('3.4.1', new AbortController().signal)).rejects.toMatchObject({
			name: 'AssistantBundleSourceError',
			kind: 'integrity',
		});
	});

	it.each([
		'https://attacker.example/bundle.tar.gz',
		'https://githubusercontent.com.attacker.example/bundle.tar.gz',
	])('refuses a redirect to a non-GitHub host (%s)', async (location) => {
		const fetchMock = vi.fn<CustomFetch>(
			async () => new Response(null, { status: 302, headers: { location } }),
		);
		const source = new GitHubReleaseAssistantBundleSource({
			fetch: fetchMock,
			tmpDir: workTmpDir,
		});

		await expect(source.acquire('3.4.1', new AbortController().signal)).rejects.toMatchObject({
			name: 'AssistantBundleSourceError',
			kind: 'integrity',
			message: expect.stringContaining('non-GitHub host'),
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('surfaces x-ratelimit-reset as retryAfterMs when GitHub attestations API returns 403', async () => {
		const bundleBytes = await createSampleBundleBytes({
			schemaVersion: 1,
			n8nVersion: '3.4.1',
		});
		const nowMs = 1_700_000_000_000;
		const resetSeconds = Math.floor(nowMs / 1000) + 1800;

		const fetchMock = vi.fn<CustomFetch>(async (input) => {
			const url = String(input);
			if (url.includes('/releases/download/')) {
				return new Response(new Uint8Array(bundleBytes), { status: 200 });
			}
			return new Response('rate limit exceeded', {
				status: 403,
				headers: { 'x-ratelimit-reset': String(resetSeconds) },
			});
		});

		const source = new GitHubReleaseAssistantBundleSource({
			fetch: fetchMock,
			tmpDir: workTmpDir,
			now: () => nowMs,
		});

		await expect(source.acquire('3.4.1', new AbortController().signal)).rejects.toMatchObject({
			name: 'AssistantBundleSourceError',
			kind: 'transient',
			retryAfterMs: 1_800_000,
		});
	});

	it('treats a 404 from the GitHub attestations API as an integrity error', async () => {
		const bundleBytes = await createSampleBundleBytes({
			schemaVersion: 1,
			n8nVersion: '3.4.1',
		});
		const fetchMock = vi.fn<CustomFetch>(async (input) => {
			if (String(input).includes('/releases/download/')) {
				return new Response(new Uint8Array(bundleBytes), { status: 200 });
			}
			return new Response(null, { status: 404 });
		});

		const source = new GitHubReleaseAssistantBundleSource({
			fetch: fetchMock,
			tmpDir: workTmpDir,
		});

		await expect(source.acquire('3.4.1', new AbortController().signal)).rejects.toMatchObject({
			name: 'AssistantBundleSourceError',
			kind: 'integrity',
		});
	});

	it('aborts and rejects when the streamed asset exceeds maxBundleBytes', async () => {
		const oversized = new Uint8Array(2048);
		const fetchMock = vi.fn<CustomFetch>(async () => new Response(oversized, { status: 200 }));
		const source = new GitHubReleaseAssistantBundleSource({
			fetch: fetchMock,
			tmpDir: workTmpDir,
			maxBundleBytes: 1024,
		});

		await expect(source.acquire('3.4.1', new AbortController().signal)).rejects.toBeInstanceOf(
			AssistantBundleSourceError,
		);
	});
});

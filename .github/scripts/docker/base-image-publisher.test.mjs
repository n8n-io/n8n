import { describe, it } from 'node:test';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import {
	checkProvenance,
	hubPushTime,
	publisherOf,
	signatureTime,
	verifyPublisher,
} from './base-image-publisher.mjs';

const digest = (char) => `sha256:${char.repeat(64)}`;

describe('publisherOf', () => {
	it('maps each source repository to its publisher', () => {
		assert.equal(publisherOf('alpine'), 'docker-official');
		assert.equal(publisherOf('debian'), 'docker-official');
		assert.equal(publisherOf('node'), 'docker-official');
		assert.equal(publisherOf('gcr.io/distroless/cc-debian13'), 'distroless');
		assert.equal(publisherOf('python'), 'docker-official');
	});

	it('does not trust an unknown repository', () => {
		assert.equal(publisherOf('docker.io/someone/python'), null);
		assert.equal(publisherOf('gcr.io/other/cc-debian13'), null);
	});
});

describe('signatureTime', () => {
	const signature = (manifestDigest, integratedTime) => ({
		critical: { image: { 'docker-manifest-digest': manifestDigest } },
		optional: { Bundle: { Payload: { integratedTime } } },
	});

	it('returns the earliest Rekor time of the digest', () => {
		const verified = [signature(digest('a'), 1794519463), signature(digest('a'), 1794446025)];
		assert.equal(signatureTime(verified, digest('a')), '2026-11-12T01:13:45.000Z');
	});

	it('ignores a signature of another digest', () => {
		assert.equal(signatureTime([signature(digest('b'), 1794446025)], digest('a')), null);
	});

	it('returns null without a Rekor entry', () => {
		const verified = [{ critical: { image: { 'docker-manifest-digest': digest('a') } } }];
		assert.equal(signatureTime(verified, digest('a')), null);
	});
});

describe('checkProvenance', () => {
	const slsa = (builder, uri) => ({
		SLSA: { builder: { id: builder }, invocation: { configSource: { uri } } },
	});
	const source = 'https://github.com/docker-library/python.git#152874b1:3.13/alpine3.24';
	const platforms = ['linux/amd64', 'linux/arm64'];

	it('accepts the docker-library builder and source on each platform', () => {
		const provenance = {
			'linux/amd64': slsa('https://github.com/docker-library', source),
			'linux/arm64': slsa('https://github.com/docker-library', source),
		};
		assert.equal(checkProvenance(provenance, 'python', platforms), null);
	});

	it('rejects another builder', () => {
		const provenance = {
			'linux/amd64': slsa('https://github.com/someone', source),
			'linux/arm64': slsa('https://github.com/docker-library', source),
		};
		assert.match(checkProvenance(provenance, 'python', platforms), /linux\/amd64: the builder/);
	});

	it('rejects the source of another image', () => {
		const other = 'https://github.com/docker-library/pythonx.git#1:3.13/alpine3.24';
		const provenance = {
			'linux/amd64': slsa('https://github.com/docker-library', other),
			'linux/arm64': slsa('https://github.com/docker-library', other),
		};
		assert.match(checkProvenance(provenance, 'python', platforms), /the source is/);
	});

	for (const [image, repo] of [
		['alpine', 'alpinelinux/docker-alpine'],
		['debian', 'debuerreotype/docker-debian-artifacts'],
	]) {
		it(`requires the upstream source for ${image} on both platforms`, () => {
			const official = slsa(
				'https://github.com/docker-library',
				`https://github.com/${repo}.git#abc`,
			);
			const provenance = { 'linux/amd64': official, 'linux/arm64': official };
			assert.equal(checkProvenance(provenance, image, platforms), null);
			provenance['linux/arm64'] = slsa('https://github.com/docker-library', source);
			assert.match(checkProvenance(provenance, image, platforms), /linux\/arm64: the source is/);
			assert.match(checkProvenance({}, image, platforms), /the builder is missing/);
		});
	}

	it('accepts the nodejs/docker-node source for the node image', () => {
		const node = 'https://github.com/nodejs/docker-node.git#1274f3ee:26/trixie-slim';
		const provenance = {
			'linux/amd64': slsa('https://github.com/docker-library', node),
			'linux/arm64': slsa('https://github.com/docker-library', node),
		};
		assert.equal(checkProvenance(provenance, 'node', platforms), null);
		assert.match(checkProvenance(provenance, 'python', platforms), /the source is/);
	});

	it('rejects a docker-library source for the node image', () => {
		const other = 'https://github.com/docker-library/node.git#1:26/trixie-slim';
		const provenance = {
			'linux/amd64': slsa('https://github.com/docker-library', other),
			'linux/arm64': slsa('https://github.com/docker-library', other),
		};
		assert.match(checkProvenance(provenance, 'node', platforms), /the source is/);
	});

	it('rejects a missing platform', () => {
		const provenance = { 'linux/amd64': slsa('https://github.com/docker-library', source) };
		assert.match(
			checkProvenance(provenance, 'python', platforms),
			/linux\/arm64: the builder is missing/,
		);
	});

	it('reads the SLSA v1 fields', () => {
		const v1 = {
			SLSA: {
				runDetails: { builder: { id: 'https://github.com/docker-library' } },
				buildDefinition: { externalParameters: { configSource: { uri: source } } },
			},
		};
		const provenance = { 'linux/amd64': v1, 'linux/arm64': v1 };
		assert.equal(checkProvenance(provenance, 'python', platforms), null);
	});
});

describe('verifyPublisher for Debian OCI imports', () => {
	const platforms = ['linux/amd64', 'linux/arm64'];
	const pin = { repository: 'debian', tag: 'trixie-slim' };
	const mediaType = 'application/vnd.oci.image.manifest.v1+json';
	const amd64 = {
		mediaType,
		platform: { os: 'linux', architecture: 'amd64' },
		digest: digest('a'),
	};
	const arm64 = {
		mediaType,
		platform: { os: 'linux', architecture: 'arm64', variant: 'v8' },
		digest: digest('b'),
	};
	const library = `# Debian builds

GitRepo: https://github.com/debuerreotype/docker-debian-artifacts.git
# dist-amd64
amd64-GitCommit: ${'1'.repeat(40)}
# dist-arm64v8
arm64v8-GitCommit: ${'2'.repeat(40)}

Tags: trixie-slim, 13-slim
Architectures: amd64, arm64v8
Builder: oci-import
Directory: trixie/slim/oci
File: index.json`;

	function registry(t, options = {}) {
		const { manifests = [amd64, arm64], provenance = {}, release = 'trixie' } = options;
		const catalog = options.catalog ?? library.replaceAll('trixie', release);
		const raw = JSON.stringify({
			mediaType: 'application/vnd.oci.image.index.v1+json',
			schemaVersion: 2,
			manifests,
			...options.extra,
		});
		const index = `sha256:${createHash('sha256').update(raw).digest('hex')}`;
		t.mock.method(childProcess, 'execFileSync', (_, args) =>
			args.includes('--raw') ? raw : JSON.stringify(provenance),
		);
		const files = new Map([
			[
				'https://raw.githubusercontent.com/docker-library/official-images/master/library/debian',
				catalog,
			],
			...['1', '2'].map((id) => [
				`https://raw.githubusercontent.com/debuerreotype/docker-debian-artifacts/${id.repeat(40)}/${release}/slim/oci/index.json`,
				JSON.stringify({ manifests: [id === '1' ? amd64 : arm64] }),
			]),
			[
				`https://hub.docker.com/v2/repositories/library/debian/tags/${release}-slim`,
				JSON.stringify({ digest: index, tag_last_pushed: '2026-11-24T05:28:36Z' }),
			],
		]);
		t.mock.method(
			globalThis,
			'fetch',
			async (url) => new Response(files.get(url), { status: files.has(url) ? 200 : 404 }),
		);
		return index;
	}

	it('accepts both official OCI manifests without SLSA and returns the Hub time for the index', async (t) => {
		const result = await verifyPublisher(pin, registry(t), platforms);
		assert.equal(result.verified, true, result.error);
		assert.equal(result.publisher, 'docker-official (Debian OCI import)');
		assert.equal(result.publishedAt, '2026-11-24T05:28:36.000Z');
	});

	for (const [reason, manifests] of [
		['a missing platform', [amd64]],
		['a different manifest', [amd64, { ...arm64, digest: digest('c') }]],
		['two manifests for one platform', [amd64, arm64, amd64]],
	]) {
		it(`rejects ${reason}`, async (t) => {
			const result = await verifyPublisher(pin, registry(t, { manifests }), platforms);
			assert.equal(result.verified, false);
			assert.match(result.error, /manifest does not match/);
		});
	}

	it('uses the pinned Debian codename for the catalog and both artifact paths', async (t) => {
		const index = registry(t, { release: 'forky' });
		const result = await verifyPublisher({ ...pin, tag: 'forky-slim' }, index, platforms);
		assert.equal(result.verified, true, result.error);
		assert.equal(result.publishedAt, '2026-11-24T05:28:36.000Z');
	});

	for (const [reason, options] of [
		['index field', { extra: { other: true } }],
		['manifest field', { manifests: [{ ...amd64, other: true }, arm64] }],
		[
			'platform field',
			{ manifests: [amd64, { ...arm64, platform: { ...arm64.platform, other: true } }] },
		],
		[
			'architecture',
			{ manifests: [amd64, arm64, { ...amd64, platform: { os: 'linux', architecture: 'other' } }] },
		],
	]) {
		it(`holds the digest for an unknown ${reason}`, async (t) => {
			const result = await verifyPublisher(pin, registry(t, options), platforms);
			assert.equal(result.verified, false);
		});
	}

	it('rejects an index that does not hash to the candidate digest', async (t) => {
		registry(t);
		const result = await verifyPublisher(pin, digest('d'), platforms);
		assert.equal(result.verified, false);
		assert.match(result.error, /index does not match/);
	});

	it('does not use an outdated global revision when a tag overrides it', async (t) => {
		const catalog = `${library}\narm64v8-GitCommit: ${'3'.repeat(40)}`;
		const result = await verifyPublisher(pin, registry(t, { catalog }), platforms);
		assert.equal(result.verified, false);
	});

	it('rejects an index with an additional nested index', async (t) => {
		const nested = { mediaType: 'application/vnd.oci.image.index.v1+json', digest: digest('e') };
		const result = await verifyPublisher(
			pin,
			registry(t, { manifests: [nested, amd64, arm64] }),
			platforms,
		);
		assert.equal(result.verified, false);
	});

	it('holds the digest if the official artifact is not available', async (t) => {
		const catalog = library.replace('2'.repeat(40), '3'.repeat(40));
		const result = await verifyPublisher(pin, registry(t, { catalog }), platforms);
		assert.equal(result.verified, false);
		assert.match(result.error, /404/);
	});

	it('does not accept a different tag with the same manifest digests', async (t) => {
		const result = await verifyPublisher({ ...pin, tag: 'bookworm-slim' }, registry(t), platforms);
		assert.equal(result.verified, false);
	});

	it('does not replace incomplete provenance with an OCI import check', async (t) => {
		const provenance = { 'linux/arm64': { SLSA: {} } };
		const result = await verifyPublisher(pin, registry(t, { provenance }), platforms);
		assert.equal(result.verified, false);
		assert.match(result.error, /builder is missing/);
	});
});

describe('hubPushTime', () => {
	it('returns the push time when the tag points at the digest', () => {
		const tag = { digest: digest('a'), tag_last_pushed: '2026-11-12T03:55:00.123456Z' };
		assert.equal(hubPushTime(tag, digest('a')), '2026-11-12T03:55:00.123Z');
	});

	it('returns null when the tag moved to another digest', () => {
		const tag = { digest: digest('b'), tag_last_pushed: '2026-11-12T03:55:00Z' };
		assert.equal(hubPushTime(tag, digest('a')), null);
	});
});

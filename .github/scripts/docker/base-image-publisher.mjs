/**
 * Checks who published a base image digest, and when.
 *
 * Distroless signs its images with cosign. The Rekor entry of the signature
 * gives the publication time. Rekor signs that time, so the registry cannot
 * change it. A digest signed before its push would pass the age check early.
 * We accept this: the signature follows the push by seconds.
 * For Docker Official Images, check the SLSA builder and source. For Debian
 * OCI imports without provenance, compare the manifests with the official
 * build artifacts instead. Docker Hub gives the push time of the tag.
 */

import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';

const DISTROLESS_IDENTITY = [
	'--certificate-identity',
	'keyless@distroless.iam.gserviceaccount.com',
	'--certificate-oidc-issuer',
	'https://accounts.google.com',
];

const DOCKER_LIBRARY = 'https://github.com/docker-library';
const DEBIAN_ARTIFACTS = 'debuerreotype/docker-debian-artifacts';

/** The source of a Docker Official Image that docker-library builds from another repository. */
const OFFICIAL_SOURCES = {
	alpine: 'https://github.com/alpinelinux/docker-alpine.git#',
	debian: `https://github.com/${DEBIAN_ARTIFACTS}.git#`,
	node: 'https://github.com/nodejs/docker-node.git#',
};

export function publisherOf(repository) {
	if (repository.startsWith('gcr.io/distroless/')) return 'distroless';
	if (!repository.includes('/')) return 'docker-official';
	return null;
}

/** The earliest Rekor time of the verified signatures of `digest`, from `cosign verify --output json`. */
export function signatureTime(verified, digest) {
	const times = verified
		.filter((entry) => entry.critical?.image?.['docker-manifest-digest'] === digest)
		.map((entry) => entry.optional?.Bundle?.Payload?.integratedTime)
		.filter(Number.isInteger);
	return times.length > 0 ? new Date(Math.min(...times) * 1000).toISOString() : null;
}

/** Returns why the SLSA provenance of a Docker Official Image is wrong, or null when it is correct. */
export function checkProvenance(provenance, repository, platforms) {
	const source = OFFICIAL_SOURCES[repository] ?? `${DOCKER_LIBRARY}/${repository}.git#`;
	for (const platform of platforms) {
		const slsa = provenance?.[platform]?.SLSA;
		const builder = slsa?.builder?.id ?? slsa?.runDetails?.builder?.id;
		const uri =
			slsa?.invocation?.configSource?.uri ??
			slsa?.buildDefinition?.externalParameters?.configSource?.uri;
		if (builder !== DOCKER_LIBRARY) return `${platform}: the builder is ${builder ?? 'missing'}`;
		if (!uri?.startsWith(source)) return `${platform}: the source is ${uri ?? 'missing'}`;
	}
	return null;
}

/** The push time of a Docker Hub tag, when the tag still points at `digest`. */
export function hubPushTime(tag, digest) {
	if (tag?.digest !== digest || !tag.tag_last_pushed) return null;
	return new Date(tag.tag_last_pushed).toISOString();
}

function cosignVerify(ref) {
	const out = childProcess.execFileSync(
		'cosign',
		['verify', ...DISTROLESS_IDENTITY, '--output', 'json', ref],
		{
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
		},
	);
	return JSON.parse(out);
}

const DEBIAN_ARCHES = { 'linux/amd64': 'amd64', 'linux/arm64': 'arm64v8' };

async function officialFile(path) {
	const response = await fetch(`https://raw.githubusercontent.com/${path}`, {
		signal: AbortSignal.timeout(30_000),
		redirect: 'error',
	});
	if (!response.ok) throw new Error(`${path} returned ${response.status}`);
	return await response.text();
}

// Docker imports Debian's OCI manifests unchanged. Get the trusted revisions
// from the Docker Official Images catalog, not from the registry annotations.
async function checkDebianImport(digest) {
	const raw = childProcess.execFileSync('docker', [
		'buildx',
		'imagetools',
		'inspect',
		`debian@${digest}`,
		'--raw',
	]);
	if (`sha256:${createHash('sha256').update(raw).digest('hex')}` !== digest)
		return 'the Debian index does not match its digest';
	const { manifests } = JSON.parse(raw);
	// A nested index can select a different manifest for the same platform.
	const image = 'application/vnd.oci.image.manifest.v1+json';
	if (manifests.some((item) => item.mediaType !== image || !item.platform))
		return 'expected an index of Debian platform manifests';

	const library = await officialFile('docker-library/official-images/master/library/debian');
	const [header, ...entries] = library
		.replace(/^#.*\n/gm, '')
		.trim()
		.split(/\n\n+/);
	const entriesForTag = entries.filter((block) => /^Tags: trixie-slim(?:,|$)/m.test(block));
	const fields = entriesForTag[0]?.split('\n') ?? [];
	// Only accept the current import format, with no tag-specific overrides.
	if (
		!header.split('\n').includes(`GitRepo: https://github.com/${DEBIAN_ARTIFACTS}.git`) ||
		entriesForTag.length !== 1 ||
		fields.length !== 5 ||
		!fields.includes('Builder: oci-import') ||
		!fields.includes('Directory: trixie/slim/oci') ||
		!fields.includes('File: index.json')
	)
		return 'no official Debian trixie-slim OCI import';
	const arches = entriesForTag[0].match(/^Architectures: (.+)$/m)?.[1].split(', ');

	for (const [platform, arch] of Object.entries(DEBIAN_ARCHES)) {
		const revision = header.match(new RegExp(`^${arch}-GitCommit: ([a-f0-9]{40})$`, 'm'))?.[1];
		if (!revision || !arches?.includes(arch)) return `${platform}: no official Debian revision`;
		const file = await officialFile(`${DEBIAN_ARTIFACTS}/${revision}/trixie/slim/oci/index.json`);
		const expected = JSON.parse(file).manifests;
		const matches = manifests.filter(
			({ platform: p }) => `${p?.os}/${p?.architecture}` === platform,
		);
		if (
			matches.length !== 1 ||
			expected.length !== 1 ||
			!/^sha256:[a-f0-9]{64}$/.test(expected[0].digest) ||
			matches[0].digest !== expected[0].digest ||
			`${expected[0].platform.os}/${expected[0].platform.architecture}` !== platform ||
			matches[0].platform.variant !== expected[0].platform.variant
		)
			return `${platform}: the manifest does not match the official Debian artifact`;
	}
	return null;
}

async function verifyDockerOfficial(pin, digest, platforms) {
	const out = childProcess.execFileSync(
		'docker',
		[
			'buildx',
			'imagetools',
			'inspect',
			`${pin.repository}@${digest}`,
			'--format',
			'{{json .Provenance}}',
		],
		{ encoding: 'utf8' },
	);
	// A partial or invalid attestation must still fail the SLSA check.
	const debianImport =
		pin.repository === 'debian' &&
		pin.tag === 'trixie-slim' &&
		platforms.every((platform) => Object.hasOwn(DEBIAN_ARCHES, platform)) &&
		out.trim() === '{}';
	const error = debianImport
		? await checkDebianImport(digest)
		: checkProvenance(JSON.parse(out), pin.repository, platforms);
	if (error) return { verified: false, publishedAt: null, error };

	// The publisher passed, so a Docker Hub failure only leaves the time unknown.
	const verified = debianImport
		? { verified: true, publisher: 'docker-official (Debian OCI import)' }
		: { verified: true };
	const url = `https://hub.docker.com/v2/repositories/library/${pin.repository}/tags/${pin.tag}`;
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
		if (!response.ok) throw new Error(`${url} returned ${response.status}`);
		return { ...verified, publishedAt: hubPushTime(await response.json(), digest) };
	} catch (error) {
		return { ...verified, publishedAt: null, error: error.message };
	}
}

const lastLine = (error) => (String(error.stderr ?? '').trim() || error.message).split('\n').at(-1);

/**
 * Verifies the publisher of `<repository>@<digest>` and reads its publication
 * time. A failed check returns verified: false with the reason.
 */
export async function verifyPublisher(pin, digest, platforms) {
	const publisher = publisherOf(pin.repository);
	const ref = `${pin.repository}@${digest}`;
	try {
		switch (publisher) {
			case 'distroless': {
				const verified = cosignVerify(ref);
				return { publisher, verified: true, publishedAt: signatureTime(verified, digest) };
			}
			case 'docker-official':
				return { publisher, ...(await verifyDockerOfficial(pin, digest, platforms)) };
			default:
				return { publisher, verified: false, publishedAt: null, error: 'unknown publisher' };
		}
	} catch (error) {
		return { publisher, verified: false, publishedAt: null, error: lastLine(error) };
	}
}

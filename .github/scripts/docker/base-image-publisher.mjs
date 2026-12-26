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

export const DEBIAN_CODENAMES = { bookworm: '12', trixie: '13', forky: '14' };
const DEBIAN_ARCHES = { 'linux/amd64': 'amd64', 'linux/arm64': 'arm64v8' };

async function officialFile(path) {
	const response = await fetch(`https://raw.githubusercontent.com/${path}`, {
		signal: AbortSignal.timeout(30_000),
		redirect: 'error',
	});
	if (!response.ok) throw new Error(`${path} returned ${response.status}`);
	return await response.text();
}

// Accept the flat layout of the official Debian indexes, including the
// unknown/unknown descriptors that Docker uses for attestations.
function isDebianManifest(item) {
	const { platform } = item;
	if (
		item.mediaType !== 'application/vnd.oci.image.manifest.v1+json' ||
		!platform ||
		!onlyKeys(item, ['annotations', 'digest', 'mediaType', 'platform', 'size']) ||
		!onlyKeys(platform, ['architecture', 'os', 'variant'])
	)
		return false;
	const { os, architecture, variant } = platform;
	if (os === 'unknown') return architecture === 'unknown' && variant === undefined;
	if (os !== 'linux') return false;
	if (architecture === 'arm64') return variant === 'v8';
	if (architecture === 'arm') return variant === 'v5' || variant === 'v7';
	return (
		variant === undefined && ['amd64', '386', 'ppc64le', 'riscv64', 's390x'].includes(architecture)
	);
}

const onlyKeys = (value, keys) => Object.keys(value).every((key) => keys.includes(key));

// Docker imports Debian's OCI manifests unchanged. Get the trusted revisions
// from the Docker Official Images catalog, not from the registry annotations.
async function checkDebianImport(digest, release) {
	const raw = childProcess.execFileSync('docker', [
		'buildx',
		'imagetools',
		'inspect',
		`debian@${digest}`,
		'--raw',
	]);
	if (`sha256:${createHash('sha256').update(raw).digest('hex')}` !== digest)
		return 'the Debian index does not match its digest';
	const index = JSON.parse(raw);
	const { manifests } = index;
	// The official index uses compact JSON with escaped slashes. Require a
	// lossless round trip so that each field has one value.
	if (
		JSON.stringify(index) !== raw.toString().replaceAll('\\/', '/') ||
		!onlyKeys(index, ['manifests', 'mediaType', 'schemaVersion']) ||
		index.mediaType !== 'application/vnd.oci.image.index.v1+json' ||
		index.schemaVersion !== 2 ||
		!Array.isArray(manifests) ||
		!manifests.every(isDebianManifest)
	)
		return 'expected an index of Debian platform manifests';

	const library = await officialFile('docker-library/official-images/master/library/debian');
	const [header, ...entries] = library
		.replace(/^#.*\n/gm, '')
		.trim()
		.split(/\n\n+/);
	const tag = `${release}-slim`;
	const directory = `${release}/slim/oci`;
	const entriesForTag = entries.filter((block) => {
		const tags = block.match(/^Tags: (.+)$/m)?.[1];
		return tags?.split(', ').includes(tag);
	});
	const fields = entriesForTag[0]?.split('\n') ?? [];
	// Only accept the current import format, with no tag-specific overrides.
	if (
		!header.split('\n').includes(`GitRepo: https://github.com/${DEBIAN_ARTIFACTS}.git`) ||
		entriesForTag.length !== 1 ||
		fields.length !== 5 ||
		!fields.includes('Builder: oci-import') ||
		!fields.includes(`Directory: ${directory}`) ||
		!fields.includes('File: index.json')
	)
		return `no official Debian ${tag} OCI import`;
	const arches = entriesForTag[0].match(/^Architectures: (.+)$/m)?.[1].split(', ');

	for (const [platform, arch] of Object.entries(DEBIAN_ARCHES)) {
		const revision = header.match(new RegExp(`^${arch}-GitCommit: ([a-f0-9]{40})$`, 'm'))?.[1];
		if (!revision || !arches?.includes(arch)) return `${platform}: no official Debian revision`;
		const file = await officialFile(`${DEBIAN_ARTIFACTS}/${revision}/${directory}/index.json`);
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
	const release = /^([a-z]+)-slim$/.exec(pin.tag)?.[1];
	const debianImport =
		pin.repository === 'debian' &&
		Object.hasOwn(DEBIAN_CODENAMES, release) &&
		platforms.every((platform) => Object.hasOwn(DEBIAN_ARCHES, platform)) &&
		out.trim() === '{}';
	const error = debianImport
		? await checkDebianImport(digest, release)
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

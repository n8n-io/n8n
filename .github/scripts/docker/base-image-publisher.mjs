/**
 * Checks who published a base image digest, and when.
 *
 * DHI and distroless sign their images with cosign. The Rekor entry of the
 * signature gives the publication time. Rekor signs that time, so the registry
 * cannot change it. A digest signed before its push would pass the 24-hour
 * gate early. We accept this: the signature follows the push by seconds.
 * A DHI signature without a Rekor entry falls back to the DHI log for the
 * time (see verifyDhi).
 * Docker Official Images have no signature. For them, the SLSA provenance
 * must name the docker-library builder and the source of the image, and
 * Docker Hub gives the push time of the tag.
 */

import { execFileSync } from 'node:child_process';

/** The DHI signing key, from https://registry.scout.docker.com/keyring/dhi/latest.pub. */
const DHI_KEY = 'security/keys/dhi.pub';

const DISTROLESS_IDENTITY = [
	'--certificate-identity',
	'keyless@distroless.iam.gserviceaccount.com',
	'--certificate-oidc-issuer',
	'https://accounts.google.com',
];

const DOCKER_LIBRARY = 'https://github.com/docker-library';

/** The source of a Docker Official Image that docker-library builds from another repository. */
const OFFICIAL_SOURCES = { node: 'https://github.com/nodejs/docker-node.git#' };

export function publisherOf(repository) {
	if (repository.startsWith('dhi.io/')) return 'dhi';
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

/**
 * DHI commits the digest of each tag push to `dhi/<repository>/<tag>` in this
 * public repository. It gives a publish time when a signature has no Rekor entry.
 */
export const DHI_LOG_REPOSITORY = 'docker-hardened-images/log';

/**
 * The time when the DHI log first wrote `digest` to the file of the tag.
 * `commits` are `{ date, digest }`, newest first, with the file content at
 * each commit. Returns null when the newest commit does not hold `digest`.
 */
export function logPushTime(commits, digest) {
	let time = null;
	for (const commit of commits) {
		if (commit.digest !== digest) break;
		time = commit.date;
	}
	return time ? new Date(time).toISOString() : null;
}

async function githubJson(url) {
	const headers = { Accept: 'application/vnd.github+json' };
	if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
	const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
	if (!response.ok) throw new Error(`${url} returned ${response.status}`);
	return await response.json();
}

/**
 * The publish time of a DHI digest from the DHI log, or null. It reads the
 * file of the tag at each commit, newest first, until the file holds another
 * digest. With more than 20 commits of the same digest, the time is later
 * than the push, so the gate only waits longer.
 */
async function dhiLogPushTime(pin, digest) {
	const file = `dhi/${pin.repository.replace(/^dhi\.io\//, '')}/${pin.tag}`;
	const api = `https://api.github.com/repos/${DHI_LOG_REPOSITORY}`;
	const history = await githubJson(`${api}/commits?path=${encodeURIComponent(file)}&per_page=20`);
	const commits = [];
	for (const entry of history) {
		const content = await githubJson(
			`${api}/contents/${encodeURIComponent(file).replaceAll('%2F', '/')}?ref=${entry.sha}`,
		);
		const fileDigest = Buffer.from(content.content ?? '', 'base64').toString('utf8').trim();
		commits.push({ date: entry.commit.committer.date, digest: fileDigest });
		if (fileDigest !== digest) break;
	}
	return logPushTime(commits, digest);
}

/** The push time of a Docker Hub tag, when the tag still points at `digest`. */
export function hubPushTime(tag, digest) {
	if (tag?.digest !== digest || !tag.tag_last_pushed) return null;
	return new Date(tag.tag_last_pushed).toISOString();
}

function cosignVerify(args, ref) {
	const out = execFileSync('cosign', ['verify', ...args, '--output', 'json', ref], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	return JSON.parse(out);
}

async function verifyDockerOfficial(pin, digest, platforms) {
	const out = execFileSync(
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
	const error = checkProvenance(JSON.parse(out), pin.repository, platforms);
	if (error) return { verified: false, publishedAt: null, error };

	// The provenance passed, so a Docker Hub failure only leaves the time unknown.
	const url = `https://hub.docker.com/v2/repositories/library/${pin.repository}/tags/${pin.tag}`;
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
		if (!response.ok) throw new Error(`${url} returned ${response.status}`);
		return { verified: true, publishedAt: hubPushTime(await response.json(), digest) };
	} catch (error) {
		return { verified: true, publishedAt: null, error: error.message };
	}
}

const lastLine = (error) =>
	(String(error.stderr ?? '').trim() || error.message).split('\n').at(-1);

/**
 * DHI attaches the signature as an OCI referrer. The check with the Rekor
 * entry runs first. A signature without a Rekor entry passes only with the DHI
 * key, and the DHI log gives its publish time (`timeSource: 'dhi-log'`). That
 * time is weaker than Rekor, because DHI controls its own log.
 */
async function verifyDhi(pin, digest, ref) {
	const args = ['--experimental-oci11', '--key', DHI_KEY];
	try {
		return { verified: true, publishedAt: signatureTime(cosignVerify(args, ref), digest) };
	} catch (rekorError) {
		try {
			cosignVerify([...args, '--insecure-ignore-tlog=true'], ref);
		} catch {
			return { verified: false, publishedAt: null, error: lastLine(rekorError) };
		}
		try {
			const publishedAt = await dhiLogPushTime(pin, digest);
			return { verified: true, publishedAt, timeSource: 'dhi-log' };
		} catch (logError) {
			return { verified: true, publishedAt: null, timeSource: 'dhi-log', error: logError.message };
		}
	}
}

/**
 * Verifies the publisher of `<repository>@<digest>` and reads its publication
 * time. A failed check returns verified: false with the reason.
 */
export async function verifyPublisher(pin, digest, platforms) {
	const publisher = publisherOf(pin.repository);
	const ref = `${pin.repository}@${digest}`;
	try {
		switch (publisher) {
			case 'dhi':
				return { publisher, ...(await verifyDhi(pin, digest, ref)) };
			case 'distroless': {
				const verified = cosignVerify(DISTROLESS_IDENTITY, ref);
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

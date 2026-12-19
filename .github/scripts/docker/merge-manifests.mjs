import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { checkManifestFormat } from './assert-manifest-format.mjs';
import { generate, variants } from './docker-tags.mjs';

const run = promisify(execFile);

export function planMerges(builds, options) {
	return Object.keys(variants).flatMap((label) => {
		const { ghcr, docker } = generate(label, options);
		const expected = {};
		for (const [arch, digests] of Object.entries(builds)) {
			const digest = digests[label];
			if (!/^sha256:[a-f0-9]{64}$/.test(digest))
				throw new Error(`Missing or invalid digest for ${label} on ${arch}`);
			expected[arch] = digest;
		}
		return [ghcr, docker]
			.filter((tags) => tags.length)
			.map((tags) => {
				const image = tags[0].slice(0, tags[0].lastIndexOf(':'));
				return {
					label,
					image,
					tags,
					expected,
					sources: Object.values(expected).map((digest) => `${image}@${digest}`),
				};
			});
	});
}

export function checkIndex(raw, digest, expected) {
	if (`sha256:${createHash('sha256').update(raw).digest('hex')}` !== digest)
		throw new Error('Published index digest differs from the merge result');
	const { failures, platforms, attestations } = checkManifestFormat(
		JSON.parse(raw),
		Object.keys(expected).length,
	);
	if (failures.length) throw new Error(failures.join('; '));
	if (attestations.length) throw new Error('Unexpected attestation in the image index');
	for (const [arch, value] of Object.entries(expected)) {
		if (
			!platforms.some(
				(m) => m.platform.os === 'linux' && m.platform.architecture === arch && m.digest === value,
			)
		)
			throw new Error(`Unexpected manifest for linux/${arch}`);
	}
}

export async function merge({ label, image, tags, sources, expected }, metadata) {
	await run('docker', [
		'buildx',
		'imagetools',
		'create',
		'--metadata-file',
		metadata,
		...tags.flatMap((tag) => ['--tag', tag]),
		...sources,
	]);
	const { digest } = JSON.parse(readFileSync(metadata, 'utf8'))['containerimage.descriptor'];
	const { stdout } = await run('docker', ['buildx', 'imagetools', 'inspect', '--raw', tags[0]], {
		encoding: 'buffer',
	});
	checkIndex(stdout, digest, expected);
	console.log(`${tags[0]} -> ${digest}`);
	return { label, image, digest };
}

export function releaseOutputs(targets) {
	const outputs = {};
	const refs = new Set();
	for (const { label, image, digest } of targets) {
		const ref = `${image}@${digest}`;
		if (refs.has(ref)) throw new Error(`Duplicate attestation target: ${ref}`);
		refs.add(ref);
		const key = label.replaceAll('-', '_');
		outputs[`${key}_image`] = image;
		outputs[`${key}_digest`] = digest;
	}
	if (
		targets.length !== Object.keys(variants).length ||
		Object.entries(variants).some(
			([label, [repo]]) =>
				!targets.some(
					(t) =>
						t.label === label &&
						t.image === `ghcr.io/n8n-io/${repo}` &&
						/^sha256:[a-f0-9]{64}$/.test(t.digest),
				),
		)
	)
		throw new Error('Unexpected release subject set');
	outputs.targets = JSON.stringify(targets);
	outputs.scans = JSON.stringify(targets.filter((t) => t.label !== 'runners-distroless'));
	return outputs;
}

async function main(env) {
	const digests = JSON.parse(env.DIGESTS);
	const builds = {};
	for (const arch of JSON.parse(env.BUILD_MATRIX).platform)
		builds[arch] = JSON.parse(digests[arch]);
	const jobs = planMerges(builds, {
		version: env.VERSION,
		sha: env.SHORT_SHA,
		date: env.DATE_TAG,
		'include-docker': env.PUSH_TO_DOCKER === 'true',
	});
	const dir = mkdtempSync(join(tmpdir(), 'image-index-'));
	try {
		const results = await Promise.allSettled(
			jobs.map((job, i) => merge(job, join(dir, `${i}.json`))),
		);
		const failures = results.filter((r) => r.status === 'rejected');
		if (failures.length)
			throw new AggregateError(
				failures.map((r) => r.reason),
				'Index publication failed',
			);
		const published = results.map((r) => r.value);
		const targets = published.filter((t) => t.image.startsWith('ghcr.io/'));
		for (const { label, digest } of published) {
			if (!targets.some((t) => t.label === label && t.digest === digest))
				throw new Error(`Registry digest mismatch: ${label}`);
		}
		for (const [key, value] of Object.entries(releaseOutputs(targets)))
			appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	await main(process.env);

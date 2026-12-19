import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { variants } from './docker-tags.mjs';
import { merge } from './merge-manifests.mjs';

const run = promisify(execFile);
const docker = async (...args) => (await run('docker', args)).stdout.trim();
const labels = Object.keys(variants);
const root = resolve(process.argv[3]);
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const report = (line) => {
	console.log(line);
	if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
};

async function importImage(container, label, arch) {
	const dir = join(root, `rehearsal-${arch}`);
	const digest = read(join(dir, 'metadata.json'))[label]['containerimage.digest'];
	assert.match(digest, /^sha256:[0-9a-f]{64}$/);

	await docker(
		'run',
		'--rm',
		'--network',
		`container:${container}`,
		'-v',
		`${dir}:/in:ro`,
		'regclient/regctl@sha256:6e4dba784d54b82bc3556b47daac5b8af898c138e5024c628054715ccd4e2d2b',
		'--host',
		'reg=127.0.0.1:5000,tls=disabled',
		'image',
		'import',
		`127.0.0.1:5000/rehearsal/${label}:${arch}`,
		`/in/${label}.tar`,
	);

	return digest;
}

async function validateImage(container, registry, label) {
	const image = `${registry}/rehearsal/${label}`;
	const expected = {};
	for (const arch of ['amd64', 'arm64']) expected[arch] = await importImage(container, label, arch);
	const sources = Object.values(expected).map((digest) => `${image}@${digest}`);
	const target = await merge(
		{ label, image, expected, sources, tags: [`${image}:release`] },
		join(root, `${label}.json`),
	);
	const start = Date.now();
	const { stdout } = await run(
		process.execPath,
		['.github/scripts/attest-image-sbom.mjs', '--validate-only'],
		{
			env: { ...process.env, IMAGE_TARGET: JSON.stringify(target) },
			maxBuffer: 8 * 1024 * 1024,
		},
	);
	console.log(stdout);
	report(`| ${label} | ${target.digest} | PASS | ${Math.round((Date.now() - start) / 1000)}s |`);
}

async function withRegistry(callback, keep = false) {
	const container = await docker(
		'run',
		'-d',
		'--rm',
		'-p',
		'127.0.0.1::5000',
		'registry:3@sha256:5899cc96578f6bebce9d7cf8a910ced5f15b42ca5914544d2552ba8e89cfb92a',
	);
	try {
		const registry = await docker('port', container, '5000/tcp');
		assert.match(registry, /^127\.0\.0\.1:\d+$/);
		for (let i = 0; i < 30; i++) {
			const response = await fetch(`http://${registry}/v2/`, {
				signal: AbortSignal.timeout(1000),
			}).catch(() => null);
			if (response?.ok) break;
			if (i === 29) throw new Error('Local registry did not start');
			await delay(200);
		}
		await callback(container, registry);
	} finally {
		if (!keep) await docker('stop', container);
	}
}

async function validate() {
	const start = Date.now();
	const vex = read('security/vex.openvex.json');
	assert.equal(vex['@context'], 'https://openvex.dev/ns/v0.2.0');
	assert.ok(
		vex['@id'] &&
			vex.author &&
			Number.isFinite(Date.parse(vex.timestamp)) &&
			Number.isInteger(vex.version),
	);
	assert.ok(Array.isArray(vex.statements));
	for (const s of vex.statements) {
		assert.ok(
			s.vulnerability?.['@id'] &&
				s.products?.length &&
				['not_affected', 'affected', 'fixed', 'under_investigation'].includes(s.status),
		);
		if (s.status === 'not_affected') assert.ok(s.justification || s.impact_statement);
	}
	report(
		`### Release rehearsal · ${vex.statements.length} OpenVEX statements · no signing or external push\n\n| Image | Local index | SBOM | Pull + scan |\n|---|---|---|---|`,
	);
	await withRegistry(async (container, registry) => {
		const results = await Promise.allSettled(
			labels.map((label) => validateImage(container, registry, label)),
		);
		const errors = [];
		for (const [i, result] of results.entries())
			if (result.status === 'rejected') {
				report(`| ${labels[i]} | — | FAIL | — |`);
				errors.push(result.reason);
			}
		if (errors.length) throw new AggregateError(errors, 'Release rehearsal failed');
	});
	report(`\nValidation time: ${Math.round((Date.now() - start) / 1000)}s`);
}

if (process.argv[2] === 'export') {
	mkdirSync(root, { recursive: true });
	const outputs = labels.flatMap((label) => [
		'--set',
		`${label}.output=type=oci,dest=${root}/${label}.tar`,
	]);
	execFileSync(
		'docker',
		[
			'buildx',
			'bake',
			'-f',
			'docker/docker-bake.hcl',
			'release',
			'--allow',
			`fs.write=${root}`,
			'--provenance=false',
			'--sbom=false',
			'--metadata-file',
			join(root, 'metadata.json'),
			...outputs,
		],
		{ stdio: 'inherit' },
	);
} else if (process.argv[2] === 'validate') await validate();
else if (process.argv[2] === 'smoke') {
	const pair = { compose: ['n8n', 'runners'], 'cloud-runtime': ['n8n-pc', 'runners-distroless'] }[
		process.env.SMOKE_PROFILE
	];
	assert.ok(Array.isArray(pair), 'Unknown smoke profile');
	// Compose pulls these digests in a later step on the same ephemeral runner.
	await withRegistry(async (container, registry) => {
		appendFileSync(process.env.GITHUB_ENV, `SMOKE_REGISTRY=${container}\n`);
		for (const label of pair) {
			const digest = await importImage(container, label, 'amd64');
			const key = label.toUpperCase().replaceAll('-', '_');
			appendFileSync(
				process.env.GITHUB_ENV,
				`SMOKE_${key}_IMAGE=${registry}/rehearsal/${label}@${digest}\n`,
			);
		}
	}, true);
} else throw new Error('Expected export, validate or smoke');

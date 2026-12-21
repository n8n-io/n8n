import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';

import { parse } from 'yaml';

import { generate } from './docker-tags.mjs';

function jobs(name) {
	return parse(readFileSync(join(import.meta.dirname, '../../workflows', name), 'utf8')).jobs;
}
const { 'determine-build-context': context, 'verify-provenance': verify } =
	jobs('docker-build-push.yml');
function shell(script, env) {
	return execFileSync('bash', ['-euc', script], {
		env: { PATH: process.env.PATH, ...env },
		encoding: 'utf8',
		stdio: 'pipe',
	});
}

it('puts the date before the variant and architecture on nightly images', () => {
	const tags = generate('runners-debian', {
		version: 'nightly',
		platform: 'linux/arm64',
		date: '20261219',
	});
	assert.deepEqual(tags.all, [
		'ghcr.io/n8n-io/runners:nightly-debian-arm64',
		'ghcr.io/n8n-io/runners:nightly-20261219-debian-arm64',
	]);
});

it('accepts only the protected merge from the release caller', () => {
	const script = context.steps.find((s) => s.id === 'authorize').run;
	const ref = 'refs/heads/release/3.6';
	const sha = 'a'.repeat(40);
	const env = {
		GITHUB_REPOSITORY: 'n8n-io/n8n',
		GITHUB_EVENT_NAME: 'pull_request',
		GITHUB_REF: ref,
		GITHUB_REF_PROTECTED: 'true',
		GITHUB_WORKFLOW_REF: `n8n-io/n8n/.github/workflows/release-publish.yml@${ref}`,
		GITHUB_SHA: sha,
		MERGE_SHA: sha,
		BASE: 'release/3.6',
		MERGED: 'true',
		ACTION: 'closed',
		PUSH: 'true',
		ATTEST: 'true',
		SOURCE_REF: '',
		CHECKOUT_SHA: sha,
	};
	shell(script, env);
	for (const key of Object.keys(env)) {
		assert.throws(
			() => shell(script, { ...env, [key]: env[key] === 'true' ? 'false' : 'other' }),
			key,
		);
	}
});

it('checks all six digests in GitHub and GHCR and fails if either check fails', () => {
	const targets = Array.from({ length: 6 }, (_, i) => ({
		image: 'ghcr.io/n8n-io/n8n',
		digest: `sha256:${String(i).repeat(64)}`,
	}));
	const script = `gh() { echo "$*"; [[ -z "$FAIL" || "$*" != *"$FAIL"* ]]; }\n${verify.steps.at(-1).run}`;
	const run = (overrides = {}) =>
		shell(script, {
			FAIL: '',
			TARGETS: JSON.stringify(targets),
			GITHUB_REF: 'refs/heads/release/3.6',
			GITHUB_SHA: 'abc123',
			SIGN_RESULT: 'success',
			...overrides,
		});
	const calls = run().trim().split('\n');
	for (const { digest } of targets) {
		const checks = calls.filter((c) => c.includes(digest));
		assert.equal(checks.length, 2);
		assert.equal(checks.filter((c) => c.includes('--bundle-from-oci')).length, 1);
		for (const check of checks)
			assert.match(
				check,
				/--deny-self-hosted-runners .*--signer-digest abc123 --source-digest abc123/,
			);
	}
	assert.throws(() => run({ FAIL: '--bundle-from-oci' }));
	assert.throws(() => run({ FAIL: targets[2].digest }));
	assert.throws(() => run({ TARGETS: JSON.stringify(targets.slice(1)) }));
	assert.throws(() => run({ SIGN_RESULT: 'skipped' }));
});

it('publishes only a usable inventory for the requested digest', (t) => {
	const script = jobs('docker-evidence.yml')['sbom-attestation'].steps.at(-1).run;
	const dir = mkdtempSync(join(tmpdir(), 'docker-evidence-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, 'evidence'));
	const file = join(dir, 'evidence', 'abc.cdx.json');
	const publish = (digest) =>
		shell(`cosign() { echo "$*"; }\n${script}`, {
			RUNNER_TEMP: dir,
			IMAGE: 'example.invalid/n8n',
			DIGEST: digest,
		});
	writeFileSync(file, '{"components":[]}');
	assert.throws(() => publish('sha256:abc'));
	writeFileSync(file, '{"components":[{"purl":"pkg:npm/a@1"}]}');
	assert.throws(() => publish('sha256:def'));
	assert.deepEqual(publish('sha256:abc').trim().split('\n'), [
		'attest --yes --type openvex --predicate security/vex.openvex.json example.invalid/n8n@sha256:abc',
		`attest --yes --replace --type cyclonedx --predicate ${file} example.invalid/n8n@sha256:abc`,
	]);
});

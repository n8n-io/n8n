import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { parse } from 'yaml';

function plan(script, ...args) {
	return JSON.parse(
		execFileSync(process.execPath, [script, ...args], {
			cwd: import.meta.dirname,
			env: { GITHUB_REPOSITORY_OWNER: 'n8n-io', DOCKER_USERNAME: 'n8nio' },
			encoding: 'utf8',
		}),
	);
}

describe('Docker release plan', () => {
	const both = ['linux/amd64', 'linux/arm64'];
	for (const [event, args, version, track, platforms, push, hub] of [
		[
			'pull_request',
			['--version', '2.48.0', '--release-type', 'stable'],
			'2.48.0',
			'stable',
			both,
			true,
			true,
		],
		[
			'pull_request',
			['--version', '2.49.0-rc.1', '--release-type', 'rc'],
			'2.49.0-rc.1',
			'rc',
			both,
			true,
			true,
		],
		['pull_request', ['--pr', '42'], 'pr-42', 'dev', ['linux/amd64'], true, false],
		['schedule', [], 'nightly', 'nightly', both, true, true],
		[
			'workflow_dispatch',
			['--branch', 'Test/One', '--push-enabled', 'false'],
			'branch-test-one',
			'branch',
			['linux/amd64'],
			false,
			false,
		],
		[
			'workflow_dispatch',
			['--branch', 'proof', '--include-arm64', 'true'],
			'branch-proof',
			'branch',
			both,
			true,
			false,
		],
	]) {
		it(`plans ${version} for ${event}`, () => {
			const result = plan('docker-config.mjs', '--event', event, ...args);
			assert.equal(result.version, version);
			assert.equal(result.release_type, track);
			assert.equal(result.push_enabled, push);
			assert.equal(result.push_to_docker, hub);
			assert.deepEqual(
				result.build_matrix.include.map((entry) => entry.docker_platform),
				platforms,
			);
		});
	}

	it('publishes all six variants to the correct repository and keeps the SHA before the variant', () => {
		const tags = plan(
			'docker-tags.mjs',
			'--all',
			'--version',
			'2.48.0',
			'--platform',
			'linux/amd64',
			'--include-docker',
			'--sha',
			'abc1234',
		);
		assert.deepEqual(
			Object.fromEntries(Object.entries(tags).map(([key, value]) => [key, value.shaPrimaryTag])),
			{
				n8n: 'ghcr.io/n8n-io/n8n:2.48.0-abc1234',
				n8n_pc: 'ghcr.io/n8n-io/n8n:2.48.0-abc1234-pc',
				n8n_debian: 'ghcr.io/n8n-io/n8n:2.48.0-abc1234-debian',
				runners: 'ghcr.io/n8n-io/runners:2.48.0-abc1234',
				runners_distroless: 'ghcr.io/n8n-io/runners:2.48.0-abc1234-distroless',
				runners_debian: 'ghcr.io/n8n-io/runners:2.48.0-abc1234-debian',
			},
		);
		assert.deepEqual(tags.n8n_pc.all, [
			'ghcr.io/n8n-io/n8n:2.48.0-pc-amd64',
			'n8nio/n8n:2.48.0-pc-amd64',
			'ghcr.io/n8n-io/n8n:2.48.0-abc1234-pc-amd64',
			'n8nio/n8n:2.48.0-abc1234-pc-amd64',
		]);
	});

	it('keeps dated ARM tags separate from the index and omits Docker Hub when disabled', () => {
		const tags = plan(
			'docker-tags.mjs',
			'--image',
			'runners-debian',
			'--version',
			'nightly',
			'--platform',
			'linux/arm64',
			'--date',
			'20261219',
		);
		assert.deepEqual(tags.all, [
			'ghcr.io/n8n-io/runners:nightly-debian-arm64',
			'ghcr.io/n8n-io/runners:nightly-20261219-debian-arm64',
		]);
		assert.equal(tags.datePrimaryTag, 'ghcr.io/n8n-io/runners:nightly-20261219-debian');
	});

	it('passes platform tags to Bake and index tags to the merge job', (t) => {
		const dir = mkdtempSync(join(tmpdir(), 'docker-release-'));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const output = join(dir, 'output');
		execFileSync(
			process.execPath,
			[
				'docker-tags.mjs',
				'--all',
				'--version',
				'nightly',
				'--platform',
				'linux/arm64',
				'--sha',
				'abc1234',
				'--date',
				'20261219',
			],
			{
				cwd: import.meta.dirname,
				env: { GITHUB_OUTPUT: output, GITHUB_REPOSITORY_OWNER: 'n8n-io' },
			},
		);
		const lines = readFileSync(output, 'utf8').split('\n');
		assert.ok(lines.includes('n8n_pc_primary_tag=ghcr.io/n8n-io/n8n:nightly-pc'));
		assert.ok(lines.includes('n8n_pc_sha_primary_tag=ghcr.io/n8n-io/n8n:nightly-abc1234-pc'));
		assert.ok(lines.includes('n8n_pc_date_primary_tag=ghcr.io/n8n-io/n8n:nightly-20261219-pc'));
		assert.ok(lines.includes('n8n_pc_ghcr_tag=ghcr.io/n8n-io/n8n:nightly-pc-arm64'));
	});
});

describe('Protected Docker release', () => {
	const { jobs } = parse(
		readFileSync(join(import.meta.dirname, '../../workflows/docker-build-push.yml'), 'utf8'),
	);
	it('checks the release attachment on the same commit without publishing it during rehearsal', () => {
		const job = jobs['rehearse-source-sbom'];
		assert.equal(job?.uses, './.github/workflows/sbom-validation-callable.yml');
		assert.equal(job.if, jobs.rehearse.if);
		assert.equal(job.with.sha, '${{ needs.determine-build-context.outputs.source_sha }}');
		assert.deepEqual(job.permissions, { contents: 'read' });
	});
	it('rejects an ARM benchmark without rehearsal before it can push images', () => {
		const context = jobs['determine-build-context'].steps.find((step) => step.id === 'context');
		assert.equal(context.env.BENCHMARK_ARM, '${{ inputs.benchmark_arm }}');
		assert.throws(
			() =>
				execFileSync('bash', ['-ec', context.run.replaceAll(/\$\{\{[^}]+\}\}/g, '')], {
					env: {
						BENCHMARK_ARM: 'true',
						REHEARSAL: 'false',
						PUSH_ENABLED: 'true',
						PATH: process.env.PATH,
					},
					stdio: 'pipe',
				}),
			/requires rehearsal/,
		);
	});
	it('keeps rehearsal registry access read-only even when manual push defaults to true', () => {
		assert.equal(jobs['build-and-push-docker'].if, '${{ !inputs.rehearsal }}');
		assert.deepEqual(jobs.rehearse.permissions, {
			contents: 'read',
			packages: 'read',
			'id-token': 'write',
		});
		for (const job of [rehearsal.export, rehearsal.validate])
			assert.equal(job.permissions?.['id-token'], undefined);
		assert.equal(jobs.rehearse.secrets, undefined);
		const context = jobs['determine-build-context'].steps.find((step) => step.id === 'context');
		const output = mkdtempSync(join(tmpdir(), 'release-plan-'));
		try {
			execFileSync(
				'bash',
				[
					'-euc',
					context.run
						.replace('${{ github.event_name }}', 'workflow_dispatch')
						.replace('${{ github.event.pull_request.number }}', ''),
				],
				{
					cwd: join(import.meta.dirname, '../../..'),
					env: {
						PATH: process.env.PATH,
						GITHUB_EVENT_NAME: 'workflow_dispatch',
						GITHUB_REF: 'branch',
						GITHUB_OUTPUT: join(output, 'plan'),
						PUSH_ENABLED: 'true',
						INCLUDE_ARM64: 'false',
						REHEARSAL: 'true',
						RELEASE_TYPE: '',
						N8N_VERSION: '',
					},
				},
			);
			const plan = readFileSync(join(output, 'plan'), 'utf8');
			assert.match(plan, /^push_enabled=false$/m);
			assert.match(plan, /^build_matrix=.*arm64/m);
		} finally {
			rmSync(output, { recursive: true, force: true });
		}
	});
	it('accepts only the protected merge from the release caller', () => {
		const script = jobs['determine-build-context'].steps.find((s) => s.id === 'authorize').run;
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
		const run = (overrides) =>
			execFileSync('bash', ['-euc', script], { env: { ...env, ...overrides }, stdio: 'pipe' });
		run({});
		for (const change of [
			{ MERGED: 'false' },
			{ ACTION: 'opened' },
			{ GITHUB_EVENT_NAME: 'workflow_dispatch' },
			{ GITHUB_WORKFLOW_REF: 'other' },
			{ GITHUB_REF_PROTECTED: 'false' },
			{ BASE: 'master' },
			{ MERGE_SHA: 'other' },
			{ CHECKOUT_SHA: 'other' },
			{ SOURCE_REF: 'master' },
			{ PUSH: 'false' },
			{ ATTEST: 'false' },
			{ GITHUB_REPOSITORY: 'other' },
		])
			assert.throws(() => run(change), JSON.stringify(change));
	});
	const rehearsal = parse(
		readFileSync(join(import.meta.dirname, '../../workflows/docker-rehearse.yml'), 'utf8'),
	).jobs;
	it('starts smoke tests without waiting for evidence and never uses nightly images in rehearsal', () => {
		const release = jobs['test-release-smoke'];
		assert.equal(release?.needs, 'create_multi_arch_manifest');
		assert.equal(release.if, 'inputs.create_attestations');
		for (const name of ['n8n', 'n8n_pc', 'runners', 'runners_distroless']) {
			assert.ok(
				release.with[`${name}_image`].includes(
					`needs.create_multi_arch_manifest.outputs.${name}_digest`,
				),
			);
		}
		assert.equal(rehearsal.smoke.needs, 'export');
		assert.equal(rehearsal.smoke.uses, release.uses);
		assert.equal(rehearsal.smoke.with.rehearsal, true);
	});
	for (const job of [jobs.create_multi_arch_manifest, rehearsal.validate]) {
		it(`installs Buildx with imagetools metadata support before ${job.name ?? 'validation'}`, () => {
			const merge = job.steps.findIndex((s) =>
				/merge-manifests.mjs|rehearse.mjs validate/.test(s.run),
			);
			assert.ok(merge > 0);
			const setup = job.steps
				.slice(0, merge)
				.find((s) => s.uses?.startsWith('docker/setup-buildx-action@'));
			assert.equal(setup?.with.version, 'v0.39.1');
		});
	}
	it('uses protected caches but excludes remote Turbo outputs for releases and rehearsals', () => {
		const build = jobs['build-app'].steps.find((s) => s.uses === './.github/actions/setup-nodejs');
		assert.match(
			build.env.TURBO_CACHE,
			/inputs.create_attestations \|\| inputs.rehearsal\) && 'local:rw'/,
		);
		assert.equal(build.with['skip-cache'], undefined);
		for (const job of [jobs['build-and-push-docker'], rehearsal.export]) {
			const builder = job.steps.find((s) =>
				s.uses?.startsWith('useblacksmith/setup-docker-builder@'),
			);
			assert.equal(builder?.with['cache-key'], 'n8n-io/n8n');
			assert.equal(builder.if, undefined);
		}
	});
	it('requires both verification sources for every index and propagates one failed check', () => {
		const script = jobs['verify-provenance'].steps.at(-1).run;
		const targets = Array.from({ length: 6 }, (_, i) => ({
			image: 'ghcr.io/n8n-io/n8n',
			digest: `sha256:${String(i).repeat(64)}`,
		}));
		const run = (fail = '', subjects = targets) =>
			execFileSync(
				'bash',
				['-euc', `gh() { echo "$*"; [[ -z "$FAIL" || "$*" != *"$FAIL"* ]]; }\n${script}`],
				{
					encoding: 'utf8',
					stdio: 'pipe',
					env: {
						PATH: process.env.PATH,
						FAIL: fail,
						TARGETS: JSON.stringify(subjects),
						GITHUB_REF: 'refs/heads/release/3.6',
						GITHUB_SHA: 'abc123',
						SIGN_RESULT: 'success',
					},
				},
			);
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
		assert.throws(() => run('--bundle-from-oci'));
		assert.throws(() => run(targets[2].digest));
		assert.throws(() => run('', targets.slice(1)));
	});
	it('can scan while signing but cannot publish before validation and provenance verification', () => {
		const scan = jobs['generate-sbom'];
		assert.ok(scan, 'no independent SBOM generation job');
		assert.equal(scan.needs, 'create_multi_arch_manifest');
		assert.deepEqual(scan.permissions, { contents: 'read', packages: 'read' });
		assert.match(
			scan.steps.find((s) => s.run?.includes('attest-image-sbom')).run,
			/--validate-only/,
		);
		const publish = jobs['sbom-attestation'];
		assert.ok(publish.needs.includes('generate-sbom'));
		assert.ok(publish.needs.includes('verify-provenance'));
		assert.equal(publish.if, undefined);
	});
	it('publishes only a usable inventory for the requested digest', (t) => {
		const evidence = parse(
			readFileSync(join(import.meta.dirname, '../../workflows/docker-evidence.yml'), 'utf8'),
		);
		const script = evidence.jobs['sbom-attestation'].steps.at(-1).run;
		const dir = mkdtempSync(join(tmpdir(), 'docker-evidence-'));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		mkdirSync(join(dir, 'evidence'));
		const file = join(dir, 'evidence', 'abc.cdx.json');
		const publish = (digest) =>
			execFileSync(
				'bash',
				[
					'-euc',
					`cosign() { echo "$*"; }
${script}`,
				],
				{
					env: {
						PATH: process.env.PATH,
						RUNNER_TEMP: dir,
						IMAGE: 'example.invalid/n8n',
						DIGEST: digest,
					},
					encoding: 'utf8',
					stdio: 'pipe',
				},
			);
		writeFileSync(file, '{"components":[]}');
		assert.throws(() => publish('sha256:abc'));
		writeFileSync(file, '{"components":[{"purl":"pkg:npm/a@1"}]}');
		assert.throws(() => publish('sha256:def'));
		assert.deepEqual(publish('sha256:abc').trim().split('\n'), [
			'attest --yes --type openvex --predicate security/vex.openvex.json example.invalid/n8n@sha256:abc',
			`attest --yes --replace --type cyclonedx --predicate ${file} example.invalid/n8n@sha256:abc`,
		]);
	});
	it('does not run project code with the provenance identity', () => {
		const sign = jobs.provenance;
		assert.equal(sign.environment, 'release');
		assert.equal(sign['runs-on'], 'ubuntu-latest');
		assert.deepEqual(
			sign.steps.map((s) => s.uses?.split('@')[0]),
			['docker/login-action', 'actions/attest'],
		);
		for (const step of sign.steps) assert.match(step.uses, /@[a-f0-9]{40}$/);
		assert.equal(jobs['verify-provenance'].permissions['id-token'], undefined);
	});
});

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { it } from 'node:test';
import { checkIndex, planMerges, releaseOutputs } from './merge-manifests.mjs';

const amd = `sha256:${'a'.repeat(64)}`;
const arm = `sha256:${'b'.repeat(64)}`;
const images = ['n8n', 'n8n-pc', 'n8n-debian', 'runners', 'runners-distroless', 'runners-debian'];
const digests = (value) => Object.fromEntries(images.map((name) => [name, value]));
const builds = { amd64: digests(amd), arm64: digests(arm) };
const options = { version: '2.48.0', sha: 'abc1234', date: '20261219', 'include-docker': true };

it('merges the same platform digests in both registries and preserves variant aliases', () => {
	const jobs = planMerges(builds, options);
	assert.equal(jobs.length, 12);
	const pc = jobs.filter((j) => j.label === 'n8n-pc');
	assert.deepEqual(
		pc.map((j) => j.tags),
		[
			[
				'ghcr.io/n8n-io/n8n:2.48.0-pc',
				'ghcr.io/n8n-io/n8n:2.48.0-abc1234-pc',
				'ghcr.io/n8n-io/n8n:2.48.0-20261219-pc',
			],
			['n8nio/n8n:2.48.0-pc', 'n8nio/n8n:2.48.0-abc1234-pc', 'n8nio/n8n:2.48.0-20261219-pc'],
		],
	);
	assert.deepEqual(pc[1].sources, [`n8nio/n8n@${amd}`, `n8nio/n8n@${arm}`]);
});

it('keeps a single-platform manual build on GHCR', () => {
	const jobs = planMerges({ amd64: builds.amd64 }, { version: 'branch-proof', sha: 'abc1234' });
	assert.equal(jobs.length, 6);
	assert.deepEqual(jobs[0].sources, [`ghcr.io/n8n-io/n8n@${amd}`]);
});

it('rejects missing digests before publishing any index', () => {
	assert.throws(() => planMerges({ ...builds, arm64: {} }, options), /arm64/);
});

it('rejects a moved tag and a platform carrying a different digest', () => {
	const raw = Buffer.from(
		JSON.stringify({
			mediaType: 'application/vnd.oci.image.index.v1+json',
			manifests: [{ platform: { os: 'linux', architecture: 'amd64' }, digest: amd }],
		}),
	);
	const digest = `sha256:${createHash('sha256').update(raw).digest('hex')}`;
	checkIndex(raw, digest, { amd64: amd });
	assert.throws(() => checkIndex(raw, arm, { amd64: amd }), /index digest/i);
	assert.throws(() => checkIndex(raw, digest, { amd64: arm }), /amd64/);
	assert.throws(() => checkIndex(raw, digest, { amd64: amd, arm64: arm }), /platform/);
});

it('keeps all six signing subjects and five scans, and rejects conflicting writes', () => {
	const targets = images.map((label, i) => ({
		label,
		image: `ghcr.io/n8n-io/${label.split('-')[0]}`,
		digest: `sha256:${String(i).repeat(64)}`,
	}));
	const result = releaseOutputs(targets);
	assert.equal(result.runners_debian_digest, targets[5].digest);
	assert.deepEqual(JSON.parse(result.targets), targets);
	assert.throws(() => releaseOutputs(targets.slice(1)), /subject/i);
	assert.throws(
		() => releaseOutputs([...targets.slice(1), { ...targets[0], image: 'ghcr.io/n8n-io/runners' }]),
		/subject/i,
	);
	assert.deepEqual(
		JSON.parse(result.scans).map((s) => s.label),
		['n8n', 'n8n-pc', 'n8n-debian', 'runners', 'runners-debian'],
	);
	assert.throws(() => releaseOutputs([...targets, targets[0]]), /duplicate/i);
});

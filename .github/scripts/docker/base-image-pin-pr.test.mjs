import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	autoMergeOf,
	autoMergeOutput,
	refreshBranchOf,
	nodeUpdateOf,
	pythonUpdateOf,
	removedFindings,
	renderAutoMerge,
	renderBody,
	selectGroup,
	titleOf,
	updateNodeVersion,
	updatePins,
	updatePythonVersionFile,
} from './base-image-pin-pr.mjs';

const digest = (char) => `sha256:${char.repeat(64)}`;

const finding = (id, pkg, severity = 'HIGH') => ({
	id,
	pkg,
	severity,
	installed: '1.0',
	fixed: '1.1',
});

const ready = (source, autoMerge, platforms) => ({
	source,
	pinned: `python:3.13.18-slim-trixie@${digest('a')}`,
	newest: `python:3.13.18-slim-trixie@${digest('b')}`,
	status: 'ready',
	autoMerge,
	publisher: {
		publisher: 'docker-official',
		verified: true,
		publishedAt: '2026-11-08T02:07:36.190Z',
	},
	platforms,
});

const platform = (name, removed, addedPackages = []) => ({
	platform: name,
	removed,
	added: [],
	addedPackages,
	remaining: [],
});

describe('autoMergeOf', () => {
	const pin = (extra = {}) => ({
		...ready('ALPINE_IMAGE', true, [platform('linux/amd64', [])]),
		...extra,
	});

	it('makes a PR ready when no pin needs a review', () => {
		assert.deepEqual(autoMergeOf([pin(), pin()]), { ready: true, reasons: [] });
	});

	it('makes a PR not ready when one pin needs a review, and gives each reason once', () => {
		const decision = autoMergeOf([pin({ gateSkipped: true }), pin({ gateSkipped: true }), pin()]);
		assert.deepEqual(decision, {
			ready: false,
			reasons: ['a manual run skipped the 72-hour gate'],
		});
	});

	it('makes a PR without pins not ready', () => {
		assert.equal(autoMergeOf([]).ready, false);
	});
});

describe('autoMergeOutput', () => {
	it('writes the decision and an empty reason for a ready PR', () => {
		assert.equal(
			autoMergeOutput({ ready: true, reasons: [] }),
			'auto-merge=true\nauto-merge-reason=\n',
		);
	});

	it('writes the reasons of a PR that is not ready', () => {
		assert.equal(
			autoMergeOutput({ ready: false, reasons: ['a', 'b'] }),
			'auto-merge=false\nauto-merge-reason=a; b\n',
		);
	});
});

describe('refreshBranchOf', () => {
	it('gives a PR that a person must review its own branch', () => {
		assert.equal(refreshBranchOf('python', true), 'base-image-refresh/python');
		assert.equal(refreshBranchOf('python', false), 'base-image-refresh/review-python');
		assert.equal(refreshBranchOf('review', false), 'base-image-refresh/review');
	});

	it('never gives the review group an auto-merge branch', () => {
		assert.equal(refreshBranchOf('review', true), 'base-image-refresh/review');
	});
});

describe('renderAutoMerge', () => {
	it('tells the reasons of a PR that is not ready', () => {
		assert.equal(
			renderAutoMerge({ ready: false, reasons: ['a', 'b'] }),
			'**Ready for auto-merge: no.** A person must review this PR before the merge. Reasons: a; b.',
		);
	});
});

describe('selectGroup', () => {
	const results = [
		ready('DEBIAN_PYTHON_IMAGE', true, []),
		ready('DISTROLESS_BASE_IMAGE', false, []),
		{ source: 'ALPINE_IMAGE', status: 'in-72h-gate', platforms: [] },
	];

	it('puts the ready candidates with auto-merge in the daily group', () => {
		assert.deepEqual(
			selectGroup(results, 'daily').map((result) => result.source),
			['DEBIAN_PYTHON_IMAGE'],
		);
	});

	it('puts the ready candidates without auto-merge in the review group', () => {
		assert.deepEqual(
			selectGroup(results, 'review').map((result) => result.source),
			['DISTROLESS_BASE_IMAGE'],
		);
	});

	it('puts the Node patch in the node group only', () => {
		const node = { ...ready('DEBIAN_BUILDER_IMAGE', false, []), group: 'node' };
		const withNode = [...results, node];
		assert.deepEqual(selectGroup(withNode, 'node'), [node]);
		assert.ok(!selectGroup(withNode, 'review').includes(node));
		assert.ok(!selectGroup(withNode, 'daily').includes(node));
	});
});

describe('titleOf', () => {
	it('names the new Node version in the Node PR', () => {
		const results = [{ nodePatch: { from: '26.13.0', to: '26.13.1' } }];
		assert.equal(titleOf('node', results), 'build: Update Node to 26.13.1');
		assert.equal(titleOf('daily', []), 'build: Update base image digests with fewer OS findings');
	});

	it('names the new Python version in the Python PR', () => {
		const results = [{ pythonPatch: { from: '3.13.18', to: '3.15.3' } }];
		assert.equal(titleOf('python', results), 'build: Update Python to 3.15.3');
	});
});

describe('Python PR', () => {
	const runUrl = 'https://github.com/n8n-io/n8n/actions/runs/1';
	const pythonPin = (source, kind, to) => ({
		...ready(source, kind === 'patch', [platform('linux/amd64', [])]),
		newest: `python:${to}-slim-trixie@${digest('c')}`,
		group: 'python',
		pythonPatch: { from: '3.13.18', to, kind },
	});

	it('takes only the ready pins of the Python update', () => {
		const pins = [
			pythonPin('PYTHON_IMAGE', 'patch', '3.13.19'),
			pythonPin('DEBIAN_PYTHON_IMAGE', 'patch', '3.13.19'),
		];
		const results = [...pins, ready('DISTROLESS_BASE_IMAGE', true, [])];
		assert.deepEqual(selectGroup(results, 'python'), pins);
		assert.ok(!selectGroup(results, 'daily').some((result) => result.pythonPatch));
		assert.equal(pythonUpdateOf('python', pins), 'patch');
		assert.equal(pythonUpdateOf('daily', results), '');
	});

	it('makes a patch ready for auto-merge without a finding to remove', () => {
		const pins = [
			pythonPin('PYTHON_IMAGE', 'patch', '3.13.19'),
			pythonPin('DEBIAN_PYTHON_IMAGE', 'patch', '3.13.19'),
		];
		const body = renderBody(pins, { group: 'python', runUrl });
		assert.match(
			body,
			/^This PR updates Python from `3\.13\.18` to `3\.13\.19` \(a newer patch\): `PYTHON_IMAGE` and `DEBIAN_PYTHON_IMAGE`\./,
		);
		assert.match(body, /\*\*Ready for auto-merge: yes\.\*\*/);
		assert.doesNotMatch(body, /\.python-version/);
		assert.deepEqual(autoMergeOf(pins), { ready: true, reasons: [] });
	});

	it('asks a person to check the Python sandbox for a minor, which also changes .python-version', () => {
		const pins = [
			pythonPin('PYTHON_IMAGE', 'minor', '3.15.3'),
			pythonPin('DEBIAN_PYTHON_IMAGE', 'minor', '3.15.3'),
		];
		const body = renderBody(pins, { group: 'python', runUrl });
		assert.match(body, /\(a newer minor\)/);
		assert.match(
			body,
			/It also updates `packages\/@n8n\/task-runner-python\/\.python-version`, which CI reads\./,
		);
		assert.match(
			body,
			/\*\*Ready for auto-merge: no\.\*\* A person must review this PR before the merge\. Reasons: a new Python minor: check the Python sandbox\./,
		);
	});
});

describe('updatePythonVersionFile', () => {
	it('sets the minor of the new version', () => {
		assert.equal(updatePythonVersionFile('3.13\n', { from: '3.13.18', to: '3.15.3' }), '3.15\n');
	});

	it('stops when the file does not hold the pinned minor', () => {
		assert.throws(
			() => updatePythonVersionFile('3.12\n', { from: '3.13.18', to: '3.15.3' }),
			/\.python-version is not 3\.13: 3\.12/,
		);
	});
});

describe('updateNodeVersion', () => {
	const hcl = 'variable "NODE_VERSION" { default = "26.13.0" }\n';

	it('sets the new version', () => {
		assert.equal(
			updateNodeVersion(hcl, { from: '26.13.0', to: '26.13.1' }),
			'variable "NODE_VERSION" { default = "26.13.1" }\n',
		);
	});

	it('stops when NODE_VERSION is not the old version', () => {
		assert.throws(
			() => updateNodeVersion(hcl, { from: '26.12.0', to: '26.13.1' }),
			/NODE_VERSION 26\.12\.0 is in docker\/docker-bake\.hcl 0 times/,
		);
	});
});

describe('updatePins', () => {
	const hcl = `variable "DEBIAN_PYTHON_IMAGE" {\n  default = "python:3.13.18-slim-trixie@${digest('a')}"\n}\n`;

	it('replaces the pinned ref with the newest ref', () => {
		const updated = updatePins(hcl, [ready('DEBIAN_PYTHON_IMAGE', true, [])]);
		assert.equal(
			updated,
			`variable "DEBIAN_PYTHON_IMAGE" {\n  default = "python:3.13.18-slim-trixie@${digest('b')}"\n}\n`,
		);
	});

	it('fails when the pinned ref is not in the file', () => {
		assert.throws(() => updatePins('', [ready('DEBIAN_PYTHON_IMAGE', true, [])]), /0 times/);
	});

	it('fails when the pinned ref is in the file twice', () => {
		assert.throws(() => updatePins(hcl + hcl, [ready('DEBIAN_PYTHON_IMAGE', true, [])]), /2 times/);
	});
});

describe('removedFindings', () => {
	it('lists a finding once with all its platforms, the most severe first', () => {
		const result = ready('DEBIAN_PYTHON_IMAGE', true, [
			platform('linux/amd64', [finding('CVE-2', 'zlib', 'MEDIUM'), finding('CVE-1', 'apt')]),
			platform('linux/arm64', [finding('CVE-1', 'apt')]),
		]);
		assert.deepEqual(
			removedFindings(result).map((f) => `${f.severity} ${f.id} ${f.platforms.join('+')}`),
			['HIGH CVE-1 linux/amd64+linux/arm64', 'MEDIUM CVE-2 linux/amd64'],
		);
	});
});

describe('renderBody', () => {
	const runUrl = 'https://github.com/n8n-io/n8n/actions/runs/1';

	it('lists each pin and its removed findings', () => {
		const result = ready('DEBIAN_PYTHON_IMAGE', true, [
			platform('linux/amd64', [finding('CVE-1', 'apt')]),
		]);
		const body = renderBody([result], { group: 'daily', runUrl });
		assert.match(body, /### `DEBIAN_PYTHON_IMAGE`/);
		assert.match(body, /`sha256:aaaaaaaaaaaa…` → `python:3\.13\.18-slim-trixie@sha256:b{64}`/);
		assert.match(body, /\| CVE-1 \| HIGH \| apt \| 1\.0 \| 1\.1 \| linux\/amd64 \|/);
		assert.match(body, /\(\[run\]\(https:\/\/github\.com\/n8n-io\/n8n\/actions\/runs\/1\)\)/);
		assert.match(body, /\*\*Ready for auto-merge: yes\.\*\*/);
	});

	it('lists the findings that a pin adds next to the findings that it removes', () => {
		const result = ready('DEBIAN_PYTHON_IMAGE', true, [
			{
				...platform('linux/amd64', [finding('CVE-1', 'apt')]),
				added: [finding('CVE-9', 'perl', 'LOW')],
			},
			{
				...platform('linux/arm64', [finding('CVE-1', 'apt')]),
				added: [finding('CVE-9', 'perl', 'LOW')],
			},
		]);
		const body = renderBody([result], { group: 'daily', runUrl });
		const removedAt = body.indexOf('Removed findings:');
		const addedAt = body.indexOf('Added findings:');
		assert.ok(removedAt > -1 && addedAt > removedAt);
		assert.match(body.slice(removedAt, addedAt), /\| CVE-1 \| HIGH \| apt \|/);
		assert.match(
			body.slice(addedAt),
			/\| CVE-9 \| LOW \| perl \| 1\.0 \| 1\.1 \| linux\/amd64, linux\/arm64 \|/,
		);
		assert.doesNotMatch(body.slice(addedAt), /CVE-1/);
	});

	it('lists no added findings when a pin adds none', () => {
		const result = ready('DEBIAN_PYTHON_IMAGE', true, [
			platform('linux/amd64', [finding('CVE-1', 'apt')]),
		]);
		assert.doesNotMatch(renderBody([result], { group: 'daily', runUrl }), /Added findings/);
	});

	it('lists the new packages of a PR that is ready for auto-merge', () => {
		const result = ready('DISTROLESS_BASE_IMAGE', true, [
			platform('linux/amd64', [finding('CVE-1', 'libc6')], ['tzdata-legacy']),
		]);
		const body = renderBody([result], { group: 'daily', runUrl });
		assert.match(body, /\*\*Ready for auto-merge: yes\.\*\*/);
		assert.match(body, /New packages: `tzdata-legacy`\./);
		assert.doesNotMatch(body, /less than 72 hours old/);
	});

	it('explains a digest that skipped the 72-hour gate', () => {
		const result = {
			...ready('ALPINE_IMAGE', false, [platform('linux/amd64', [finding('CVE-1', 'zlib')])]),
			gateSkipped: true,
		};
		const body = renderBody([result], { group: 'review', runUrl });
		assert.match(
			body,
			/A manual run skipped the 72-hour gate: this digest is less than 72 hours old\./,
		);
		assert.doesNotMatch(body, /New packages/);
	});

	it('names the hours of the gate that the workflow sets', () => {
		const skipped = {
			...ready('ALPINE_IMAGE', false, [platform('linux/amd64', [finding('CVE-1', 'zlib')])]),
			gateSkipped: true,
			gateHours: 96,
		};
		assert.match(
			renderBody([skipped], { group: 'review', runUrl }),
			/A manual run skipped the 96-hour gate: this digest is less than 96 hours old\./,
		);
		const fallback = {
			...ready('DISTROLESS_BASE_IMAGE', true, [
				platform('linux/amd64', [finding('CVE-1', 'zlib')]),
			]),
			gateHours: 96,
			notPinned: {
				newest: `gcr.io/distroless/cc-debian13:latest@${digest('c')}`,
				status: 'in-96h-gate',
				gateHours: 96,
				publishedAt: '2026-12-01T20:00:00.000Z',
				error: null,
			},
		};
		const body = renderBody([fallback], { group: 'daily', runUrl });
		assert.match(body, /is less than 96 hours old \(published 2026-12-01T20:00:00\.000Z\)/);
		assert.match(body, /passed the publisher check and the 96-hour gate\./);
		assert.doesNotMatch(body, /72/);
	});

	it('names the newest digest that is in the gate when an earlier digest takes its place', () => {
		const result = {
			...ready('DISTROLESS_BASE_IMAGE', true, [
				platform('linux/amd64', [finding('CVE-1', 'zlib')]),
			]),
			notPinned: {
				newest: `gcr.io/distroless/cc-debian13:latest@${digest('c')}`,
				status: 'in-72h-gate',
				publishedAt: '2026-12-01T20:00:00.000Z',
				error: null,
			},
		};
		const body = renderBody([result], { group: 'daily', runUrl });
		assert.match(
			body,
			/The newest digest `sha256:cccccccccccc…` is less than 72 hours old \(published 2026-12-01T20:00:00\.000Z\)\. This PR pins the newest earlier digest of the tag that passed the publisher check and the 72-hour gate\./,
		);
		assert.doesNotMatch(body, /A manual run skipped/);
	});

	it('names the newest digest that failed the publisher check', () => {
		const result = {
			...ready('DISTROLESS_BASE_IMAGE', true, [
				platform('linux/amd64', [finding('CVE-1', 'zlib')]),
			]),
			notPinned: {
				newest: `gcr.io/distroless/cc-debian13:latest@${digest('c')}`,
				status: 'unverified',
				publishedAt: null,
				error: 'no signatures found',
			},
		};
		const body = renderBody([result], { group: 'daily', runUrl });
		assert.match(
			body,
			/The newest digest `sha256:cccccccccccc…` failed the publisher check \(no signatures found\)\./,
		);
	});

	it('does not claim an age for a digest without a publish time', () => {
		const result = {
			...ready('ALPINE_IMAGE', false, [platform('linux/amd64', [finding('CVE-1', 'zlib')])]),
			gateSkipped: true,
		};
		result.publisher = { ...result.publisher, publishedAt: null };
		const body = renderBody([result], { group: 'review', runUrl });
		assert.match(body, /Published: unknown\./);
		assert.match(
			body,
			/A manual run skipped the 72-hour gate: the publish time of this digest is unknown\./,
		);
		assert.doesNotMatch(body, /less than 72 hours old/);
	});

	it('names a minor update in the Node PR', () => {
		const nodePatch = { from: '26.13.1', to: '26.14.2', kind: 'minor', security: false };
		const pin = { ...ready('BUILDER_IMAGE', true, []), group: 'node', nodePatch };
		const body = renderBody([pin], { group: 'node', runUrl });
		assert.match(body, /from `26\.13\.1` to `26\.14\.2` \(a newer minor\)/);
		assert.doesNotMatch(body, /security release/);
		assert.equal(nodeUpdateOf('node', [pin]), 'minor');
		assert.equal(titleOf('node', [pin]), 'build: Update Node to 26.14.2');
	});

	it('explains the Node patch and updates all Node pins and NODE_VERSION', () => {
		const nodePatch = { from: '26.13.0', to: '26.13.1', kind: 'patch', security: true };
		const pin = (source, variant, removed) => ({
			...ready(source, false, removed ? [platform('linux/amd64', removed)] : []),
			pinned: `node:26.13.0-${variant}@${digest('a')}`,
			newest: `node:26.13.1-${variant}@${digest('b')}`,
			group: 'node',
			nodePatch,
		});
		const pins = [
			pin('BUILDER_IMAGE', 'alpine3.24'),
			pin('DEBIAN_BUILDER_IMAGE', 'trixie-slim', [finding('CVE-1', 'libatomic1')]),
		];
		const body = renderBody(pins, { group: 'node', runUrl });
		assert.match(body, /This PR updates Node from `26\.13\.0` to `26\.13\.1` \(a newer patch\)/);
		assert.equal(nodeUpdateOf('node', pins), 'patch');
		assert.equal(nodeUpdateOf('daily', pins), '');
		assert.equal(nodeUpdateOf('node', []), '');
		assert.match(body, /security release/);
		assert.match(body, /\*\*Ready for auto-merge: yes\.\*\*/);
		assert.match(body, /\| CVE-1 \| HIGH \| libatomic1 \|/);
		assert.match(
			body,
			/The release images take only the Node of this image, so no scan covers it\./,
		);
		assert.doesNotMatch(body, /fewer fixable OS findings/);
		const hcl = [
			'variable "NODE_VERSION" { default = "26.13.0" }',
			...pins.map(({ source, pinned }) => `variable "${source}" {\n  default = "${pinned}"\n}`),
		].join('\n');
		const updated = updateNodeVersion(updatePins(hcl, pins), nodePatch);
		assert.doesNotMatch(updated, /26\.13\.0/);
		for (const { newest } of pins) assert.ok(updated.includes(`default = "${newest}"`));
		assert.match(updated, /variable "NODE_VERSION" \{ default = "26\.13\.1" \}/);
	});
});

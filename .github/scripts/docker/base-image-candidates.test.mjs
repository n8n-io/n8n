import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
	applyGate,
	classifyNoFix,
	compareScans,
	compareVersions,
	distroOf,
	envOf,
	evaluateSource,
	findNodePatch,
	findPythonPatch,
	gateHoursFromEnv,
	holdNodePatch,
	holdUpdate,
	isFallbackStatus,
	moveSnapshot,
	snapshotTime,
	toSnapshot,
	isUpstreamGateStatus,
	movingTagOf,
	newerVersions,
	nodeCheckFailed,
	nodeWaiting,
	notPinnedReason,
	pickFallback,
	PYTHON_MINOR_REASON,
	pythonMovingTags,
	readEarlierResults,
	readPin,
	renderSummary,
	retag,
	reviewReasons,
	scanProblem,
	seenDigests,
	SOURCES,
	summarizeReport,
	updateKindOf,
	updatePlatforms,
	withNotPinned,
} from './base-image-candidates.mjs';

const digest = (char) => `sha256:${char.repeat(64)}`;

const finding = (id, pkg, severity = 'HIGH') => ({
	VulnerabilityID: id,
	PkgName: pkg,
	Severity: severity,
	InstalledVersion: '1.0',
	FixedVersion: '1.1',
});

const report = (vulnerabilities, packages = []) => ({
	Results: [
		{
			Packages: packages.map((Name) => ({ Name })),
			Vulnerabilities: vulnerabilities,
		},
	],
});

const pin = readPin(
	`variable "ALPINE_IMAGE" {\n  default = "alpine:3.24.3@${digest('a')}"\n}\n`,
	'ALPINE_IMAGE',
);

describe('readPin', () => {
	it('splits a pin into repository, tag and digest', () => {
		assert.deepEqual(pin, {
			name: 'ALPINE_IMAGE',
			ref: `alpine:3.24.3@${digest('a')}`,
			repository: 'alpine',
			tag: '3.24.3',
			digest: digest('a'),
		});
	});

	it('reads a registry with a port', () => {
		const hcl = `variable "X" { default = "localhost:5000/node:26@${digest('b')}" }`;
		assert.equal(readPin(hcl, 'X').repository, 'localhost:5000/node');
	});

	it('rejects a pin without a digest', () => {
		assert.throws(() => readPin('variable "X" { default = "node:26" }', 'X'), /is not pinned/);
	});

	it('rejects a missing variable', () => {
		assert.throws(() => readPin('', 'X'), /no plain string default/);
	});

	it('reads every source from the bake file', () => {
		const hcl = readFileSync(new URL('../../../docker/docker-bake.hcl', import.meta.url), 'utf8');
		const pins = SOURCES.map((name) => readPin(hcl, name));
		assert.deepEqual(pins.map((pin) => pin.repository).sort(), [
			'alpine',
			'debian',
			'gcr.io/distroless/cc-debian13',
			'node',
			'python',
			'python',
		]);
		assert.equal(pins.find((pin) => pin.repository === 'node').name, 'DEBIAN_BUILDER_IMAGE');
	});
});

describe('distroOf', () => {
	const at = `@sha256:${'a'.repeat(64)}`;

	it('reads the Alpine version', () => {
		assert.equal(distroOf(`alpine:3.24.3${at}`), 'alpine/3.24');
		assert.equal(distroOf('alpine:3.24'), 'alpine/3.24');
		assert.equal(distroOf(`python:3.13.18-alpine3.24${at}`), 'alpine/3.24');
		assert.equal(distroOf('node:26.13.1-alpine3.24'), 'alpine/3.24');
	});

	it('reads the Debian version from the number or the code name', () => {
		assert.equal(distroOf(`debian:trixie-slim${at}`), 'debian/13');
		assert.equal(distroOf(`gcr.io/distroless/cc-debian13:latest${at}`), 'debian/13');
		assert.equal(distroOf(`python:3.13.18-slim-trixie${at}`), 'debian/13');
		assert.equal(distroOf(`node:26.13.1-trixie-slim${at}`), 'debian/13');
		assert.equal(distroOf('python:3.12-slim-bookworm'), 'debian/12');
	});

	it('gives no distro when the name does not tell the OS', () => {
		const sha = '5a2083cbed85fb0715f7adbf1b8f855848057f29';
		assert.equal(distroOf(`n8nio/base:26.13.1-${sha}${at}`), null);
		assert.equal(distroOf(`n8nio/base:26.13.1-debian-${sha}${at}`), null);
		assert.equal(distroOf('n8nio/n8n:3.5.4'), null);
	});
});

describe('scanProblem', () => {
	const report = (family, packages) => ({
		Metadata: family === undefined ? {} : { OS: { Family: family, Name: '3.24' } },
		Results:
			packages === undefined
				? []
				: [{ Packages: Array.from({ length: packages }, (_, i) => ({ Name: `p${i}` })) }],
	});

	it('accepts a scan that read the OS packages, also without a finding', () => {
		assert.equal(scanProblem(report('alpine', 48)), null);
	});

	it('rejects a scan without an OS', () => {
		assert.equal(scanProblem(report('none')), 'Trivy detected no OS');
		assert.equal(scanProblem(report(undefined)), 'Trivy detected no OS');
	});

	it('rejects a scan that read no OS package', () => {
		assert.equal(scanProblem(report('alpine', 0)), 'Trivy read no alpine package');
	});
});

describe('summarizeReport', () => {
	it('collects the findings and the package names', () => {
		const summary = summarizeReport(
			report([finding('CVE-1', 'openssl'), finding('CVE-1', 'openssl')], ['zlib', 'openssl']),
		);
		assert.deepEqual(summary.findings, [
			{ id: 'CVE-1', pkg: 'openssl', severity: 'HIGH', installed: '1.0', fixed: '1.1' },
		]);
		assert.deepEqual(summary.packages, ['openssl', 'zlib']);
	});

	it('accepts a report without results', () => {
		assert.deepEqual(summarizeReport({}), { findings: [], packages: [] });
	});
});

describe('updatePlatforms', () => {
	const pinned = summarizeReport(report([finding('CVE-1', 'openssl')], ['openssl']));
	const scans = [{ platform: 'linux/amd64', pinned }];
	const missingImage = () => {
		throw new Error('no image for linux/arm64');
	};

	it('runs no scan for an update that failed the publisher check', () => {
		assert.deepEqual(updatePlatforms(scans, false, missingImage), []);
	});

	it('compares the scan of a verified update with the scan of the pin', () => {
		const platforms = updatePlatforms(scans, true, () => summarizeReport(report([], ['openssl'])));
		assert.deepEqual(
			platforms.map(({ platform, removed }) => [platform, removed.map((f) => f.id)]),
			[['linux/amd64', ['CVE-1']]],
		);
	});
});

describe('compareScans', () => {
	it('lists the removed and added findings and the added packages', () => {
		const pinned = summarizeReport(
			report([finding('CVE-1', 'openssl'), finding('CVE-2', 'zlib')], ['openssl', 'zlib']),
		);
		const newest = summarizeReport(
			report([finding('CVE-2', 'zlib'), finding('CVE-3', 'curl')], ['openssl', 'zlib', 'curl']),
		);
		const diff = compareScans(pinned, newest);
		assert.deepEqual(
			diff.removed.map((f) => f.id),
			['CVE-1'],
		);
		assert.deepEqual(
			diff.added.map((f) => f.id),
			['CVE-3'],
		);
		assert.deepEqual(diff.addedPackages, ['curl']);
		assert.deepEqual(
			diff.remaining.map((f) => f.id),
			['CVE-2', 'CVE-3'],
		);
	});

	it('treats the same CVE in another package as another finding', () => {
		const pinned = summarizeReport(report([finding('CVE-1', 'libssl3')]));
		const newest = summarizeReport(report([finding('CVE-1', 'libcrypto3')]));
		const diff = compareScans(pinned, newest);
		assert.equal(diff.removed.length, 1);
		assert.equal(diff.added.length, 1);
	});
});

describe('evaluateSource', () => {
	const scans = (pinnedVulns, newestVulns) => [
		{
			platform: 'linux/amd64',
			pinned: summarizeReport(report(pinnedVulns)),
			newest: summarizeReport(report(newestVulns)),
		},
	];

	it('reports a source whose tag has no newer digest', () => {
		const result = evaluateSource(pin, digest('a'), []);
		assert.equal(result.status, 'current');
		assert.equal(result.newest, pin.ref);
	});

	it('reports a newer digest that removes a finding as a candidate', () => {
		const result = evaluateSource(pin, digest('c'), scans([finding('CVE-1', 'openssl')], []));
		assert.equal(result.status, 'candidate');
		assert.equal(result.newest, `alpine:3.24.3@${digest('c')}`);
	});

	it('reports a newer digest that removes no finding', () => {
		const result = evaluateSource(pin, digest('c'), scans([], [finding('CVE-1', 'openssl')]));
		assert.equal(result.status, 'no-fix');
	});
});

describe('evaluateSource without a newer digest', () => {
	const same = (vulns) => {
		const scanned = summarizeReport(report(vulns));
		return [{ platform: 'linux/amd64', pinned: scanned, newest: scanned }];
	};

	it('reports a pinned digest without findings as current', () => {
		assert.equal(evaluateSource(pin, digest('a'), same([])).status, 'current');
	});

	it('reports a pinned digest with findings as no-fix', () => {
		const result = evaluateSource(pin, digest('a'), same([finding('CVE-1', 'openssl')]));
		assert.equal(result.status, 'no-fix');
	});
});

describe('movingTagOf', () => {
	it('drops the patch number', () => {
		assert.equal(movingTagOf('3.24.3'), '3.24');
		assert.equal(movingTagOf('3.13.18-slim-trixie'), '3.13-slim-trixie');
		assert.equal(movingTagOf('26.13.0'), '26.13');
	});

	it('returns null for a tag without a patch number', () => {
		assert.equal(movingTagOf('latest'), null);
		assert.equal(movingTagOf('trixie-slim'), null);
	});
});

describe('classifyNoFix', () => {
	const noFix = { source: 'ALPINE_IMAGE', status: 'no-fix', platforms: [] };
	const moving = (removed) => ({
		ref: `alpine:3.24@${digest('d')}`,
		platforms: [{ platform: 'linux/amd64', removed, added: [], addedPackages: [] }],
	});
	const fixed = { id: 'CVE-1', pkg: 'openssl', severity: 'HIGH' };

	it('asks for a version update when the moving tag removes a finding', () => {
		const result = classifyNoFix(noFix, moving([fixed]));
		assert.equal(result.status, 'version-update');
		assert.equal(result.versionUpdate.ref, `alpine:3.24@${digest('d')}`);
	});

	it('reports no upstream fix when the moving tag removes nothing', () => {
		assert.equal(classifyNoFix(noFix, moving([])).status, 'no-upstream-fix');
	});

	it('reports no upstream fix without a moving tag', () => {
		assert.equal(classifyNoFix(noFix, null).status, 'no-upstream-fix');
	});
});

describe('compareVersions', () => {
	it('compares the major, then the minor, then the patch as numbers', () => {
		assert.ok(compareVersions('26.13.10', '26.13.2') > 0);
		assert.ok(compareVersions('26.14.0', '26.13.10') > 0);
		assert.ok(compareVersions('27.0.0', '26.99.99') > 0);
		assert.equal(compareVersions('26.13.1', '26.13.1'), 0);
		assert.ok(compareVersions('26.13.1', '26.14.0') < 0);
	});
});

describe('updateKindOf', () => {
	it('tells a minor update from a patch update', () => {
		assert.equal(updateKindOf('26.13.1', '26.14.2'), 'minor');
		assert.equal(updateKindOf('26.13.1', '26.13.2'), 'patch');
	});
});

describe('newerVersions', () => {
	const releases = [
		{ version: 'v27.0.0', security: false },
		{ version: 'v26.14.0', security: false },
		{ version: 'v26.14.2', security: false },
		{ version: 'v26.13.2', security: false },
		{ version: 'v26.13.1', security: true },
		{ version: 'v26.13.0', security: false },
		{ version: 'v24.22.3', security: true },
		{ version: 'v26.13.10', security: false },
		{ version: 'v26.15.0-rc.1', security: false },
	];

	it('lists the newer versions of the same major, newest minor and patch first', () => {
		assert.deepEqual(newerVersions(releases, '26.13.0'), [
			{ version: '26.14.2', security: false },
			{ version: '26.14.0', security: false },
			{ version: '26.13.10', security: false },
			{ version: '26.13.2', security: false },
			{ version: '26.13.1', security: true },
		]);
	});

	it('lists nothing when the pin is on the newest version of its major', () => {
		assert.deepEqual(newerVersions(releases, '26.14.2'), []);
		assert.deepEqual(newerVersions(releases, '27.0.0'), []);
	});
});

describe('retag', () => {
	it('changes the Node version of a tag and keeps the variant', () => {
		assert.equal(retag('26.13.0-alpine3.24', '26.13.0', '26.13.1'), '26.13.1-alpine3.24');
		assert.equal(retag('26.13.0-trixie-slim', '26.13.0', '26.13.1'), '26.13.1-trixie-slim');
	});

	it('returns null for a tag of another version', () => {
		assert.equal(retag('26.13.1-alpine3.24', '26.13.0', '26.13.2'), null);
		assert.equal(retag('26.13.0', '26.13.0', '26.13.1'), null);
	});
});

describe('findNodePatch', () => {
	const bake = (version = '26.13.0', debianTag = `${version}-trixie-slim`) =>
		[
			`variable "NODE_VERSION" { default = "${version}" }`,
			`variable "BUILDER_IMAGE" {\n  default = "node:${version}-alpine3.24@${digest('c')}"\n}`,
			`variable "DEBIAN_BUILDER_IMAGE" {\n  default = "node:${debianTag}@${digest('d')}"\n}`,
		].join('\n');
	const releases = [
		{ version: 'v26.13.2', security: false },
		{ version: 'v26.13.1', security: true },
		{ version: 'v26.13.0', security: false },
	];
	// Every tag of 26.13.1 exists. 26.13.2 has no Debian image yet.
	const published = new Set([
		'node:26.13.1-alpine3.24',
		'node:26.13.1-trixie-slim',
		'node:26.13.2-alpine3.24',
	]);
	const resolve = (repository, tag) =>
		published.has(`${repository}:${tag}`) ? digest(tag.endsWith('slim') ? 'f' : 'e') : null;

	it('takes the newest patch that every Node pin publishes', () => {
		const patch = findNodePatch(bake(), releases, resolve);
		assert.equal(patch.from, '26.13.0');
		assert.equal(patch.to, '26.13.1');
		assert.equal(patch.kind, 'patch');
		assert.equal(patch.security, true);
		assert.deepEqual(
			patch.pins.map(({ pin, tag }) => [pin.name, tag]),
			[
				['BUILDER_IMAGE', '26.13.1-alpine3.24'],
				['DEBIAN_BUILDER_IMAGE', '26.13.1-trixie-slim'],
			],
		);
		assert.deepEqual(patch.waiting, {
			version: '26.13.2',
			tags: ['node:26.13.2-trixie-slim'],
			security: true,
		});
	});

	it('marks a skipped security patch', () => {
		const all = (repository, tag) => digest(tag.includes('slim') ? 'f' : 'e');
		const patch = findNodePatch(bake(), releases, all);
		assert.equal(patch.to, '26.13.2');
		assert.equal(patch.security, true);
		assert.equal(patch.waiting, null);
	});

	it('opens nothing while no newer patch is complete', () => {
		const patch = findNodePatch(bake(), releases, () => null);
		assert.equal(patch.to, null);
		assert.deepEqual(patch.pins, []);
		assert.equal(patch.waiting.version, '26.13.2');
		assert.equal(patch.waiting.tags.length, 2);
	});

	it('returns null when nodejs.org has no newer patch', () => {
		assert.equal(findNodePatch(bake('26.13.2'), releases, resolve), null);
	});

	it('takes the newest patch of a newer minor before a newer patch', () => {
		const withMinor = [
			{ version: 'v27.0.0', security: false },
			{ version: 'v26.14.2', security: false },
			{ version: 'v26.14.1', security: true },
			...releases,
		];
		const all = (repository, tag) => digest(tag.includes('slim') ? 'f' : 'e');
		const patch = findNodePatch(bake(), withMinor, all);
		assert.equal(patch.to, '26.14.2');
		assert.equal(patch.kind, 'minor');
		assert.equal(patch.security, true);
		assert.equal(patch.pins[0].tag, '26.14.2-alpine3.24');
	});

	it('takes a newer patch while the newer minor waits for a Node pin', () => {
		const withMinor = [{ version: 'v26.14.2', security: false }, ...releases];
		const patch = findNodePatch(bake(), withMinor, resolve);
		assert.equal(patch.to, '26.13.1');
		assert.equal(patch.kind, 'patch');
		assert.equal(patch.waiting.version, '26.14.2');
		assert.equal(patch.waiting.tags.length, 2);
	});

	it('changes nothing when a Node pin is on another version', () => {
		const patch = findNodePatch(bake('26.13.0', '26.13.1-trixie-slim'), releases, resolve);
		assert.deepEqual(patch.misaligned, ['DEBIAN_BUILDER_IMAGE']);
		assert.deepEqual(patch.pins, []);
	});
});

describe('nodeWaiting', () => {
	it('reports the Node version that waits, without platforms', () => {
		const waiting = { version: '26.14.2', tags: ['node:26.14.2-trixie-slim'], security: false };
		const result = nodeWaiting('variable "NODE_VERSION" { default = "26.13.1" }\n', waiting);
		assert.equal(result.source, 'NODE_VERSION');
		assert.equal(result.status, 'node-waiting');
		assert.equal(result.pinned, '26.13.1');
		assert.equal(result.newest, '26.14.2');
		assert.deepEqual(result.platforms, []);
		assert.equal(result.waiting, waiting);
	});
});

describe('nodeCheckFailed', () => {
	it('reports the failed Node patch check of the pinned Node version', () => {
		const result = nodeCheckFailed('variable "NODE_VERSION" { default = "26.13.0" }\n', 'timeout');
		assert.equal(result.source, 'NODE_VERSION');
		assert.equal(result.status, 'node-check-failed');
		assert.equal(result.pinned, '26.13.0');
		assert.deepEqual(result.platforms, []);
		assert.equal(result.error, 'timeout');
		assert.match(renderSummary([result]), /\| `NODE_VERSION` \| node-check-failed \|/);
	});
});

describe('findPythonPatch', () => {
	const bake = (version = '3.13.18', debianTag = `${version}-slim-trixie`) =>
		[
			`variable "PYTHON_IMAGE" {\n  default = "python:${version}-alpine3.25@${digest('a')}"\n}`,
			`variable "DEBIAN_PYTHON_IMAGE" {\n  default = "python:${debianTag}@${digest('b')}"\n}`,
		].join('\n');
	// What the moving tags 3-<suffix> and 3.13-<suffix> of both pins name.
	const found = ['3.15.3', '3.13.19', '3.15.3', '3.13.19'];
	const resolveFrom = (tags) => (repository, tag) =>
		tags.includes(`${repository}:${tag}`) ? digest(tag.includes('slim') ? 'f' : 'e') : null;

	it('fails the check when no moving tag names a Python version', () => {
		assert.throws(
			() => findPythonPatch(bake(), [], resolveFrom([])),
			/no moving Python tag names a PYTHON_VERSION/,
		);
	});

	it('goes to the newest minor at its newest patch, not to the next minor', () => {
		const update = findPythonPatch(
			bake(),
			[...found, '3.14.11'],
			resolveFrom(['python:3.15.3-alpine3.25', 'python:3.15.3-slim-trixie']),
		);
		assert.equal(update.from, '3.13.18');
		assert.equal(update.to, '3.15.3');
		assert.equal(update.kind, 'minor');
		assert.deepEqual(
			update.pins.map(({ pin, tag, digest: pinned }) => [pin.name, tag, pinned]),
			[
				['PYTHON_IMAGE', '3.15.3-alpine3.25', digest('e')],
				['DEBIAN_PYTHON_IMAGE', '3.15.3-slim-trixie', digest('f')],
			],
		);
		assert.equal(update.waiting, null);
	});

	it('takes a newer patch of the pinned minor while the newest minor waits for an image', () => {
		const update = findPythonPatch(
			bake(),
			found,
			resolveFrom([
				'python:3.15.3-alpine3.25',
				'python:3.13.19-alpine3.25',
				'python:3.13.19-slim-trixie',
			]),
		);
		assert.equal(update.to, '3.13.19');
		assert.equal(update.kind, 'patch');
		assert.deepEqual(update.waiting, {
			version: '3.15.3',
			tags: ['python:3.15.3-slim-trixie'],
			security: false,
		});
	});

	it('waits with no PR when no newer version has both images', () => {
		const update = findPythonPatch(bake(), found, resolveFrom(['python:3.13.19-alpine3.25']));
		assert.equal(update.to, null);
		assert.deepEqual(update.pins, []);
		assert.equal(update.waiting.version, '3.15.3');
	});

	it('finds no update when no moving tag names a newer version, or only a new major', () => {
		assert.equal(findPythonPatch(bake(), ['3.13.18', '4.0.1'], resolveFrom([])), null);
	});

	it('tells which pins are not on the Python version of PYTHON_IMAGE', () => {
		const update = findPythonPatch(bake('3.13.18', '3.13.17-slim-trixie'), found, () =>
			digest('e'),
		);
		assert.deepEqual(update.misaligned, ['DEBIAN_PYTHON_IMAGE']);
		assert.deepEqual(update.pins, []);
	});
});

describe('pythonMovingTags', () => {
	it('names the newest minor and the newest patch tags of the same distro', () => {
		assert.deepEqual(pythonMovingTags('3.13.18-alpine3.25', '3.13.18'), [
			'3-alpine3.25',
			'3.13-alpine3.25',
		]);
		assert.deepEqual(pythonMovingTags('3.13.18-slim-trixie', '3.13.18'), [
			'3-slim-trixie',
			'3.13-slim-trixie',
		]);
		assert.deepEqual(pythonMovingTags('3.13.17-slim-trixie', '3.13.18'), []);
	});
});

describe('envOf', () => {
	const image = (env) => ({ config: { Env: env } });

	it('reads an ENV variable from one image or from the image of each platform', () => {
		const env = ['PATH=/usr/local/bin', 'PYTHON_VERSION=3.15.3'];
		assert.equal(envOf(image(env), 'PYTHON_VERSION'), '3.15.3');
		assert.equal(envOf({ 'linux/386': {}, 'linux/amd64': image(env) }, 'PYTHON_VERSION'), '3.15.3');
	});

	it('returns null when no image sets the variable', () => {
		assert.equal(envOf(image(['PYTHON_SHA256=abc']), 'PYTHON_VERSION'), null);
		assert.equal(envOf(null, 'PYTHON_VERSION'), null);
	});
});

describe('holdUpdate', () => {
	it('holds both Python pins while one is not ready, and leaves the Node pins', () => {
		const pythonPatch = { from: '3.13.18', to: '3.13.19', kind: 'patch' };
		const node = { source: 'BUILDER_IMAGE', status: 'ready', nodePatch: { to: '26.13.1' } };
		const [alpine, debian, other] = holdUpdate(
			[
				{ source: 'PYTHON_IMAGE', status: 'ready', pythonPatch },
				{ source: 'DEBIAN_PYTHON_IMAGE', status: 'in-72h-gate', pythonPatch },
				node,
			],
			'pythonPatch',
		);
		assert.equal(alpine.status, 'in-72h-gate');
		assert.deepEqual(alpine.heldBy, ['DEBIAN_PYTHON_IMAGE']);
		assert.equal(debian.status, 'in-72h-gate');
		assert.equal(other, node);
	});
});

describe('holdNodePatch', () => {
	const member = (source, status) => ({
		source,
		status,
		nodePatch: { from: '26.13.0', to: '26.13.1' },
	});

	it('keeps a complete Node patch ready', () => {
		const results = [member('DEBIAN_BUILDER_IMAGE', 'ready'), member('BUILDER_IMAGE', 'ready')];
		assert.deepEqual(holdNodePatch(results), results);
	});

	it('holds every Node pin while one is not ready, and leaves the other sources', () => {
		const other = { source: 'PYTHON_IMAGE', status: 'ready' };
		const [debian, builder, python] = holdNodePatch([
			member('DEBIAN_BUILDER_IMAGE', 'ready'),
			member('BUILDER_IMAGE', 'in-72h-gate'),
			other,
		]);
		assert.equal(debian.status, 'in-72h-gate');
		assert.deepEqual(debian.heldBy, ['BUILDER_IMAGE']);
		assert.equal(builder.status, 'in-72h-gate');
		assert.equal(builder.heldBy, undefined);
		assert.equal(python, other);
	});
});

describe('reviewReasons', () => {
	const platforms = (addedPackages) => [{ platform: 'linux/amd64', addedPackages }];

	it('gives no reason for a digest that can auto-merge, also when it adds packages', () => {
		assert.deepEqual(reviewReasons({ platforms: platforms([]), publisher: {} }), []);
		assert.deepEqual(reviewReasons({ platforms: platforms(['curl']), publisher: {} }), []);
	});

	it('asks a person to check the Python sandbox for a new Python minor only', () => {
		assert.deepEqual(reviewReasons({ pythonPatch: { kind: 'minor' } }), [PYTHON_MINOR_REASON]);
		assert.deepEqual(reviewReasons({ pythonPatch: { kind: 'patch' } }), []);
	});

	it('gives each reason for a review', () => {
		assert.deepEqual(
			reviewReasons({
				pythonPatch: { kind: 'minor' },
				gateSkipped: true,
			}),
			['a manual run skipped the 72-hour gate', PYTHON_MINOR_REASON],
		);
	});

	it('accepts a pin without platforms or publisher', () => {
		assert.deepEqual(reviewReasons({ gateSkipped: false }), []);
	});

	it('names the hours of the gate that the pin skipped', () => {
		assert.deepEqual(reviewReasons({ gateSkipped: true, gateHours: 24 }), [
			'a manual run skipped the 24-hour gate',
		]);
	});
});

describe('Debian snapshots', () => {
	const bake = (snapshot, upgrades = '') =>
		`variable "DEBIAN_SNAPSHOT" { default = "${snapshot}" }\nvariable "DEBIAN_UPGRADES" { default = "${upgrades}" }\n`;

	it('writes a snapshot.debian.org timestamp rounded down to the hour, and reads it back', () => {
		assert.equal(toSnapshot(Date.parse('2026-12-24T13:47:11.500Z')), '20261224T130000Z');
		assert.equal(snapshotTime('20261224T130000Z'), Date.parse('2026-12-24T13:00:00Z'));
		assert.ok(Number.isNaN(snapshotTime('2026-12-24')));
	});

	it('moves the snapshot up to the build time of a new DEBIAN_IMAGE, rounded up, and never back', () => {
		assert.equal(
			moveSnapshot(bake('20261123T000000Z'), '2026-12-20T07:30:00Z'),
			bake('20261220T080000Z'),
		);
		assert.equal(
			moveSnapshot(bake('20261224T000000Z'), '2026-12-20T07:30:00Z'),
			bake('20261224T000000Z'),
		);
	});

	it('clears the package upgrades when the snapshot moves, because the new image has them', () => {
		assert.equal(
			moveSnapshot(bake('20261123T000000Z', 'libssl3t64=3.5.4-1~deb13u2'), '2026-12-20T07:30:00Z'),
			bake('20261220T080000Z'),
		);
		assert.equal(
			moveSnapshot(bake('20261224T000000Z', 'libssl3t64=3.5.4-1~deb13u2'), '2026-12-20T07:30:00Z'),
			bake('20261224T000000Z', 'libssl3t64=3.5.4-1~deb13u2'),
		);
	});
});

describe('gateHoursFromEnv', () => {
	it('uses the fallback when the workflow does not set the variable', () => {
		assert.equal(gateHoursFromEnv('UPSTREAM_GATE_HOURS', 72, {}), 72);
		assert.equal(gateHoursFromEnv('UPSTREAM_GATE_HOURS', 72, { UPSTREAM_GATE_HOURS: '' }), 72);
	});

	it('reads a whole number of hours, also 0', () => {
		assert.equal(gateHoursFromEnv('UPSTREAM_GATE_HOURS', 72, { UPSTREAM_GATE_HOURS: '96' }), 96);
		assert.equal(gateHoursFromEnv('REBUILD_GATE_HOURS', 24, { REBUILD_GATE_HOURS: '0' }), 0);
	});

	it('stops the run for a value that is not a whole number of hours', () => {
		for (const value of ['72.5', '-1', 'abc', ' 72', '1e3', '72h', '99999999999999999']) {
			assert.throws(
				() => gateHoursFromEnv('UPSTREAM_GATE_HOURS', 72, { UPSTREAM_GATE_HOURS: value }),
				{
					message: `UPSTREAM_GATE_HOURS must be a whole number of hours, 0 or more. It is "${value}".`,
				},
				value,
			);
		}
	});
});

describe('applyGate', () => {
	const now = Date.parse('2026-11-19T12:00:00Z');
	const candidate = (addedPackages = []) => ({
		source: 'ALPINE_IMAGE',
		status: 'candidate',
		platforms: [{ platform: 'linux/amd64', removed: [], added: [], addedPackages }],
	});
	const publisher = (publishedAt, verified = true) => ({
		publisher: 'docker-official',
		verified,
		publishedAt,
	});
	const hoursAgo = (hours) => new Date(now - hours * 60 * 60 * 1000).toISOString();

	it('keeps a digest with a failed publisher check out', () => {
		const result = applyGate(candidate(), publisher(hoursAgo(96), false), { now, skipGate: true });
		assert.equal(result.status, 'unverified');
	});

	it('holds an upstream digest until it is 72 hours old', () => {
		const published = publisher('2026-11-16T12:00:00.001Z');
		const result = applyGate(candidate(), published, { now, skipGate: false });
		assert.equal(result.status, 'in-72h-gate');
		assert.equal(result.gateHours, 72);
	});

	it('applies the hours that the workflow sets', () => {
		const held = applyGate(candidate(), publisher(hoursAgo(80)), {
			now,
			skipGate: false,
			gateHours: 96,
		});
		assert.equal(held.status, 'in-96h-gate');
		assert.equal(held.gateHours, 96);
		const ready = applyGate(candidate(), publisher(hoursAgo(30)), {
			now,
			skipGate: false,
			gateHours: 24,
		});
		assert.equal(ready.status, 'ready');
		assert.equal(ready.autoMerge, true);
		assert.equal(ready.gateHours, 24);
		const skipped = applyGate(candidate(), publisher(hoursAgo(80)), {
			now,
			skipGate: true,
			gateHours: 96,
		});
		assert.equal(skipped.gateSkipped, true);
		assert.equal(skipped.group, 'review');
	});

	it('lets every verified digest pass a gate of 0 hours, also without a publish time', () => {
		for (const publishedAt of [hoursAgo(0), null]) {
			const result = applyGate(candidate(), publisher(publishedAt), {
				now,
				skipGate: false,
				gateHours: 0,
			});
			assert.equal(result.status, 'ready');
			assert.equal(result.autoMerge, true);
			assert.equal(result.gateSkipped, false);
		}
	});

	it('releases a digest at exactly 72 hours', () => {
		const result = applyGate(candidate(), publisher(hoursAgo(72)), { now, skipGate: false });
		assert.equal(result.status, 'ready');
		assert.equal(result.autoMerge, true);
	});

	it('keeps a digest without a publication time out', () => {
		const result = applyGate(candidate(), publisher(null), { now, skipGate: false });
		assert.equal(result.status, 'no-publish-time');
	});

	it('skips the gate on a manual run, without auto-merge', () => {
		const young = applyGate(candidate(), publisher(hoursAgo(48)), { now, skipGate: true });
		const unknown = applyGate(candidate(), publisher(null), { now, skipGate: true });
		for (const result of [young, unknown]) {
			assert.equal(result.status, 'ready');
			assert.equal(result.autoMerge, false);
			assert.equal(result.gateSkipped, true);
		}
	});

	it('keeps auto-merge on a manual run for a digest older than 72 hours', () => {
		const result = applyGate(candidate(), publisher(hoursAgo(96)), { now, skipGate: true });
		assert.equal(result.autoMerge, true);
		assert.equal(result.gateSkipped, false);
	});

	it('puts a ready digest in the daily or the review group', () => {
		const daily = applyGate(candidate(), publisher(hoursAgo(96)), { now, skipGate: false });
		const review = applyGate(candidate(), publisher(hoursAgo(48)), { now, skipGate: true });
		assert.equal(daily.group, 'daily');
		assert.equal(review.group, 'review');
	});

	it('puts a Python update in the python group, with auto-merge for a patch only', () => {
		const update = (kind) => ({
			...candidate(),
			source: 'PYTHON_IMAGE',
			pythonPatch: { from: '3.13.18', to: kind === 'minor' ? '3.15.3' : '3.13.19', kind },
		});
		const patch = applyGate(update('patch'), publisher(hoursAgo(96)), { now, skipGate: false });
		assert.equal(patch.group, 'python');
		assert.equal(patch.autoMerge, true);
		const minor = applyGate(update('minor'), publisher(hoursAgo(96)), { now, skipGate: false });
		assert.equal(minor.status, 'ready');
		assert.equal(minor.group, 'python');
		assert.equal(minor.autoMerge, false);
		const young = applyGate(update('patch'), publisher(hoursAgo(48)), { now, skipGate: false });
		assert.equal(young.status, 'in-72h-gate');
	});

	it('puts a Node patch in the node group with auto-merge after 72 hours', () => {
		const patch = { ...candidate(), nodePatch: { from: '26.13.0', to: '26.13.1' } };
		const result = applyGate(patch, publisher(hoursAgo(96)), { now, skipGate: false });
		assert.equal(result.status, 'ready');
		assert.equal(result.autoMerge, true);
		assert.equal(result.group, 'node');
		assert.equal(result.gateSkipped, false);
	});

	it('keeps a Node patch in the node group without auto-merge when it skipped the gate', () => {
		const patch = { ...candidate(), nodePatch: { from: '26.13.0', to: '26.13.1' } };
		const result = applyGate(patch, publisher(hoursAgo(48)), { now, skipGate: true });
		assert.equal(result.autoMerge, false);
		assert.equal(result.group, 'node');
	});

	it('puts a digest that adds a package in the daily group with auto-merge', () => {
		const result = applyGate(candidate(['curl']), publisher(hoursAgo(96)), {
			now,
			skipGate: false,
		});
		assert.equal(result.status, 'ready');
		assert.equal(result.autoMerge, true);
		assert.equal(result.group, 'daily');
	});
});

describe('readEarlierResults', () => {
	it('reads the candidates file of each earlier artifact', (t) => {
		const dir = mkdtempSync(path.join(tmpdir(), 'earlier-candidates-'));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		for (const [id, content] of [
			['1', JSON.stringify([{ source: 'ALPINE_IMAGE' }])],
			['2', JSON.stringify([{ source: 'DEBIAN_IMAGE' }])],
			['3', 'not json'],
		]) {
			mkdirSync(path.join(dir, id));
			writeFileSync(path.join(dir, id, 'base-image-candidates.json'), content);
		}
		mkdirSync(path.join(dir, '4'));
		const sources = readEarlierResults(dir).map((result) => result.source);
		assert.deepEqual(sources.sort(), ['ALPINE_IMAGE', 'DEBIAN_IMAGE']);
	});

	it('returns no results without a directory', () => {
		assert.deepEqual(readEarlierResults(undefined), []);
		assert.deepEqual(readEarlierResults(path.join(tmpdir(), 'no-such-dir-for-this-test')), []);
	});
});

describe('seenDigests', () => {
	it('collects the newest and the gated digests of each tag', () => {
		const tag = 'alpine:3.24.3';
		const seen = seenDigests([
			{ source: 'ALPINE_IMAGE', newest: `${tag}@${digest('a')}` },
			{
				source: 'ALPINE_IMAGE',
				newest: `${tag}@${digest('b')}`,
				notPinned: { newest: `${tag}@${digest('c')}` },
			},
			{ source: 'NODE_VERSION', newest: '26.13.0' },
			{ source: 'DEBIAN_IMAGE', newest: `debian:trixie-slim@${digest('d')}` },
		]);
		assert.deepEqual([...seen.get(tag)], [digest('a'), digest('b'), digest('c')]);
		assert.deepEqual([...seen.get('debian:trixie-slim')], [digest('d')]);
		assert.equal(seen.size, 2);
	});
});

describe('pickFallback', () => {
	const now = Date.parse('2026-12-02T02:00:00Z');
	const checked = (char, publishedAt, verified = true) => ({
		digest: digest(char),
		publisher: { publisher: 'distroless', verified, publishedAt },
	});

	it('takes the newest earlier digest that passed the 72-hour gate', () => {
		const fallback = pickFallback(
			[
				checked('a', '2026-11-28T14:28:33.000Z'),
				checked('b', '2026-11-29T02:00:00.000Z'),
				checked('c', '2026-11-29T02:00:00.001Z'),
			],
			now,
		);
		assert.equal(fallback.digest, digest('b'));
	});

	it('skips a digest with a failed publisher check or no publish time', () => {
		const fallback = pickFallback(
			[
				checked('a', '2026-11-28T14:28:33.000Z'),
				checked('b', '2026-11-29T02:00:00.000Z', false),
				checked('c', null),
			],
			now,
		);
		assert.equal(fallback.digest, digest('a'));
	});

	it('returns null when no earlier digest passed the gate', () => {
		assert.equal(pickFallback([checked('a', '2026-12-01T20:00:00.000Z')], now), null);
		assert.equal(pickFallback([], now), null);
	});

	it('applies the hours that the workflow sets', () => {
		// 122 and 26 hours before `now`.
		const digests = [
			checked('a', '2026-11-27T00:00:00.000Z'),
			checked('b', '2026-12-01T00:00:00.000Z'),
		];
		assert.equal(pickFallback(digests, now, 24).digest, digest('b'));
		assert.equal(pickFallback(digests, now, 96).digest, digest('a'));
	});
});

describe('withNotPinned', () => {
	const tag = 'gcr.io/distroless/cc-debian13:latest';
	const earlier = {
		source: 'DISTROLESS_BASE_IMAGE',
		status: 'ready',
		newest: `${tag}@${digest('b')}`,
	};

	it('keeps the newest digest that is in the gate on the result', () => {
		const result = withNotPinned(earlier, {
			source: 'DISTROLESS_BASE_IMAGE',
			status: 'in-72h-gate',
			newest: `${tag}@${digest('c')}`,
			publisher: { verified: true, publishedAt: '2026-12-01T20:00:00.000Z' },
			gateHours: 72,
		});
		assert.equal(result.status, 'ready');
		assert.equal(result.newest, `${tag}@${digest('b')}`);
		assert.deepEqual(result.notPinned, {
			newest: `${tag}@${digest('c')}`,
			status: 'in-72h-gate',
			gateHours: 72,
			publishedAt: '2026-12-01T20:00:00.000Z',
			error: null,
		});
	});

	it('keeps the error of a newest digest that failed the publisher check', () => {
		const result = withNotPinned(earlier, {
			source: 'DISTROLESS_BASE_IMAGE',
			status: 'unverified',
			newest: `${tag}@${digest('c')}`,
			publisher: { verified: false, publishedAt: null, error: 'no signatures found' },
		});
		assert.equal(result.notPinned.status, 'unverified');
		assert.equal(result.notPinned.error, 'no signatures found');
		assert.equal(result.notPinned.publishedAt, null);
	});
});

describe('notPinnedReason', () => {
	it('names why the run did not pin the newest digest', () => {
		assert.equal(
			notPinnedReason({ status: 'in-72h-gate', publishedAt: '2026-12-01T20:00:00.000Z' }),
			'is less than 72 hours old (published 2026-12-01T20:00:00.000Z)',
		);
		assert.equal(
			notPinnedReason({ status: 'unverified', error: 'no signatures found' }),
			'failed the publisher check (no signatures found)',
		);
		assert.equal(
			notPinnedReason({ status: 'unverified', error: null }),
			'failed the publisher check',
		);
		assert.equal(notPinnedReason({ status: 'no-publish-time' }), 'has no publish time');
		assert.equal(
			notPinnedReason({
				status: 'in-96h-gate',
				gateHours: 96,
				publishedAt: '2026-12-01T20:00:00.000Z',
			}),
			'is less than 96 hours old (published 2026-12-01T20:00:00.000Z)',
		);
	});

	it('gives a fallback for each status that holds the newest digest back', () => {
		for (const status of ['in-72h-gate', 'in-96h-gate', 'unverified', 'no-publish-time'])
			assert.equal(isFallbackStatus(status), true, status);
		for (const status of ['ready', 'no-upstream-fix', 'in-gate', undefined])
			assert.equal(isFallbackStatus(status), false, String(status));
		assert.equal(isUpstreamGateStatus('in-0h-gate'), true);
	});
});

describe('renderSummary', () => {
	it('renders one row for each platform', () => {
		const result = evaluateSource(pin, digest('c'), [
			{
				platform: 'linux/amd64',
				pinned: summarizeReport(report([finding('CVE-1', 'openssl', 'CRITICAL')])),
				newest: summarizeReport(report([], ['curl'])),
			},
			{
				platform: 'linux/arm64',
				pinned: summarizeReport(report([finding('CVE-2', 'zlib', 'HIGH')])),
				newest: summarizeReport(report([])),
			},
		]);
		const ready = applyGate(
			result,
			{ publisher: 'docker-official', verified: true, publishedAt: '2026-11-17T00:00:00.000Z' },
			{ now: Date.parse('2026-11-18T00:00:00Z'), skipGate: true },
		);
		const summary = renderSummary([ready, evaluateSource(pin, digest('a'), [])]);
		assert.match(
			summary,
			/\| `ALPINE_IMAGE` \| ready \| 2026-11-17T00:00:00.000Z \| no \| linux\/amd64 \| 1 C \/ 0 H \/ 0 M \/ 0 L \/ 0 U \| 0 C \/ 0 H \/ 0 M \/ 0 L \/ 0 U \| 0 C \/ 0 H \/ 0 M \/ 0 L \/ 0 U \| curl \|/,
		);
		assert.match(
			summary,
			/\| `ALPINE_IMAGE` \| ready \| 2026-11-17T00:00:00.000Z \| no \| linux\/arm64 \| 0 C \/ 1 H \/ 0 M \/ 0 L \/ 0 U \| 0 C \/ 0 H \/ 0 M \/ 0 L \/ 0 U \| 0 C \/ 0 H \/ 0 M \/ 0 L \/ 0 U \| - \|/,
		);
		assert.match(summary, /\| `ALPINE_IMAGE` \| current \| - \| - \| - \| - \| - \| - \| - \|/);
	});

	it('lists the newest digests that the run did not pin', () => {
		const newest = `alpine:3.24.3@${digest('c')}`;
		const result = {
			...evaluateSource(pin, digest('a'), []),
			notPinned: { newest, status: 'unverified', publishedAt: null, error: 'no signatures found' },
		};
		const summary = renderSummary([result]);
		assert.match(summary, /### Earlier digests/);
		assert.ok(
			summary.includes(
				`- \`ALPINE_IMAGE\`: the newest digest \`${newest}\` failed the publisher check (no signatures found).`,
			),
		);
		assert.doesNotMatch(renderSummary([evaluateSource(pin, digest('a'), [])]), /Earlier digests/);
	});

	it('lists the sources that need a version update', () => {
		const fixed = { id: 'CVE-1', pkg: 'openssl', severity: 'HIGH' };
		const versionUpdate = classifyNoFix(
			{ source: 'ALPINE_IMAGE', status: 'no-fix', platforms: [] },
			{
				ref: 'alpine:3.24@sha256:d',
				platforms: [
					{ platform: 'linux/amd64', removed: [fixed], added: [], addedPackages: [] },
					{ platform: 'linux/arm64', removed: [fixed], added: [], addedPackages: [] },
				],
			},
		);
		const summary = renderSummary([versionUpdate]);
		assert.match(summary, /### Needs a person/);
		assert.match(
			summary,
			/- `ALPINE_IMAGE`: version update needed\. `alpine:3\.24@sha256:d` removes 0 C \/ 1 H \/ 0 M \/ 0 L \/ 0 U\./,
		);
	});

	it('lists the Node patch with its status and the patch that waits', () => {
		const nodePatch = { from: '26.13.0', to: '26.13.1', kind: 'patch', security: true };
		const results = [
			{ source: 'DEBIAN_BUILDER_IMAGE', status: 'ready', platforms: [], nodePatch },
			{ source: 'BUILDER_IMAGE', status: 'in-72h-gate', platforms: [], nodePatch },
		];
		const summary = renderSummary(results, {
			...nodePatch,
			waiting: { version: '26.13.2', tags: ['node:26.13.2-trixie-slim'] },
		});
		assert.match(summary, /### Node update/);
		assert.match(
			summary,
			/- Node `26\.13\.0` → `26\.13\.1` \(patch update, security release\): `DEBIAN_BUILDER_IMAGE` ready, `BUILDER_IMAGE` in-72h-gate\./,
		);
		assert.match(summary, /- Node `26\.13\.2` waits for: `node:26\.13\.2-trixie-slim`\./);
		assert.doesNotMatch(summary, /Needs a person/);
	});

	it('lists the Python update with its status and the version that waits', () => {
		const pythonPatch = { from: '3.13.18', to: '3.13.19', kind: 'patch' };
		const results = [
			{ source: 'PYTHON_IMAGE', status: 'ready', platforms: [], pythonPatch },
			{ source: 'DEBIAN_PYTHON_IMAGE', status: 'ready', platforms: [], pythonPatch },
		];
		const summary = renderSummary(results, null, {
			...pythonPatch,
			waiting: { version: '3.15.3', tags: ['python:3.15.3-slim-trixie'] },
		});
		assert.match(summary, /### Python update/);
		assert.match(summary, /- Python `3\.13\.18` → `3\.13\.19` \(patch update\): ready\./);
		assert.match(summary, /- Python `3\.15\.3` waits for: `python:3\.15\.3-slim-trixie`\./);
		assert.doesNotMatch(summary, /### Node update/);
		const misaligned = renderSummary([], null, {
			from: '3.13.18',
			misaligned: ['DEBIAN_PYTHON_IMAGE'],
		});
		assert.match(
			misaligned,
			/- The Python pins do not all use Python `3\.13\.18`: `DEBIAN_PYTHON_IMAGE`\. A person aligns them\./,
		);
	});

	it('lists Node pins that are not aligned', () => {
		const summary = renderSummary([], { from: '26.13.0', misaligned: ['DEBIAN_BUILDER_IMAGE'] });
		assert.match(
			summary,
			/- The Node pins do not all use `NODE_VERSION` `26\.13\.0`: `DEBIAN_BUILDER_IMAGE`\./,
		);
	});

	it('lists the publisher errors', () => {
		const unverified = applyGate(
			evaluateSource(pin, digest('c'), []),
			{
				publisher: 'docker-official',
				verified: false,
				publishedAt: null,
				error: 'the builder is missing',
			},
			{ now: 0, skipGate: false },
		);
		assert.match(renderSummary([unverified]), /- `ALPINE_IMAGE`: the builder is missing/);
	});
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
	GATE_MS,
	NODE_PINS,
	SOURCES,
	applyGate,
	classifyNoFix,
	findNodePatch,
	holdNodePatch,
	movingTagOf,
	newerVersions,
	compareVersions,
	updateKindOf,
	nodeCheckFailed,
	nodeWaiting,
	pickFallback,
	readEarlierResults,
	retag,
	reviewReasons,
	compareScans,
	evaluateSource,
	readPin,
	renderSummary,
	seenDigests,
	summarizeReport,
	FALLBACK_STATUSES,
	notPinnedReason,
	withNotPinned,
	distroOf,
	scanProblem,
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
	`variable "DHI_REF" {\n  default = "dhi.io/node:26.13.0-alpine3.24-dev@${digest('a')}"\n}\n`,
	'DHI_REF',
);

describe('readPin', () => {
	it('splits a pin into repository, tag and digest', () => {
		assert.deepEqual(pin, {
			name: 'DHI_REF',
			ref: `dhi.io/node:26.13.0-alpine3.24-dev@${digest('a')}`,
			repository: 'dhi.io/node',
			tag: '26.13.0-alpine3.24-dev',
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
		for (const name of SOURCES) assert.equal(readPin(hcl, name).name, name);
	});
});

describe('distroOf', () => {
	const at = `@sha256:${'a'.repeat(64)}`;

	it('reads the Alpine version', () => {
		assert.equal(distroOf(`dhi.io/node:26.13.1-alpine3.24-dev${at}`), 'alpine/3.24');
		assert.equal(distroOf(`python:3.13.18-alpine3.24${at}`), 'alpine/3.24');
		assert.equal(distroOf('node:26.13.1-alpine3.24'), 'alpine/3.24');
	});

	it('reads the Debian version from the number or the code name', () => {
		assert.equal(distroOf(`dhi.io/node:26.13.1-debian13-dev${at}`), 'debian/13');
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

	it('rejects a scan without an OS, as Trivy gives for the DHI Alpine os-release', () => {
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
		assert.equal(result.newest, `dhi.io/node:26.13.0-alpine3.24-dev@${digest('c')}`);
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
		assert.equal(movingTagOf('26.13.0-alpine3.24-dev'), '26.13-alpine3.24-dev');
		assert.equal(movingTagOf('3.13.18-slim-trixie'), '3.13-slim-trixie');
		assert.equal(movingTagOf('26.13.0'), '26.13');
	});

	it('returns null for a tag without a patch number', () => {
		assert.equal(movingTagOf('latest'), null);
		assert.equal(movingTagOf('26.13-alpine3.24-dev'), null);
	});
});

describe('classifyNoFix', () => {
	const noFix = { source: 'DHI_REF', status: 'no-fix', platforms: [] };
	const moving = (removed) => ({
		ref: `dhi.io/node:26.13-alpine3.24-dev@${digest('d')}`,
		platforms: [{ platform: 'linux/amd64', removed, added: [], addedPackages: [] }],
	});
	const fixed = { id: 'CVE-1', pkg: 'openssl', severity: 'HIGH' };

	it('asks for a version update when the moving tag removes a finding', () => {
		const result = classifyNoFix(noFix, moving([fixed]));
		assert.equal(result.status, 'version-update');
		assert.equal(result.versionUpdate.ref, `dhi.io/node:26.13-alpine3.24-dev@${digest('d')}`);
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
		assert.equal(retag('26.13.0-alpine3.24-dev', '26.13.0', '26.13.1'), '26.13.1-alpine3.24-dev');
		assert.equal(retag('26.13.0-trixie-slim', '26.13.0', '26.13.1'), '26.13.1-trixie-slim');
	});

	it('returns null for a tag of another version', () => {
		assert.equal(retag('26.13.1-alpine3.24', '26.13.0', '26.13.2'), null);
		assert.equal(retag('26.13.0', '26.13.0', '26.13.1'), null);
	});
});

describe('findNodePatch', () => {
	const bake = (version = '26.13.0', debianTag = `${version}-debian13-dev`) =>
		[
			`variable "NODE_VERSION" { default = "${version}" }`,
			`variable "DHI_REF" {\n  default = "dhi.io/node:${version}-alpine3.24-dev@${digest('a')}"\n}`,
			`variable "DEBIAN_DHI_REF" {\n  default = "dhi.io/node:${debianTag}@${digest('b')}"\n}`,
			`variable "BUILDER_IMAGE" {\n  default = "node:${version}-alpine3.24@${digest('c')}"\n}`,
			`variable "DEBIAN_BUILDER_IMAGE" {\n  default = "node:${version}-trixie-slim@${digest('d')}"\n}`,
		].join('\n');
	const releases = [
		{ version: 'v26.13.2', security: false },
		{ version: 'v26.13.1', security: true },
		{ version: 'v26.13.0', security: false },
	];
	// Every tag of 26.13.1 exists. 26.13.2 has no Debian DHI image yet.
	const published = new Set([
		'dhi.io/node:26.13.1-alpine3.24-dev',
		'dhi.io/node:26.13.1-debian13-dev',
		'node:26.13.1-alpine3.24',
		'node:26.13.1-trixie-slim',
		'dhi.io/node:26.13.2-alpine3.24-dev',
		'node:26.13.2-alpine3.24',
		'node:26.13.2-trixie-slim',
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
				['DHI_REF', '26.13.1-alpine3.24-dev'],
				['DEBIAN_DHI_REF', '26.13.1-debian13-dev'],
				['BUILDER_IMAGE', '26.13.1-alpine3.24'],
				['DEBIAN_BUILDER_IMAGE', '26.13.1-trixie-slim'],
			],
		);
		assert.deepEqual(patch.waiting, {
			version: '26.13.2',
			tags: ['dhi.io/node:26.13.2-debian13-dev'],
			security: true,
		});
	});

	it('covers all the Node pins', () => {
		assert.deepEqual(NODE_PINS, [
			'DHI_REF',
			'DEBIAN_DHI_REF',
			'BUILDER_IMAGE',
			'DEBIAN_BUILDER_IMAGE',
		]);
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
		assert.equal(patch.waiting.tags.length, 4);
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
		assert.equal(patch.pins[0].tag, '26.14.2-alpine3.24-dev');
	});

	it('takes a newer patch while the newer minor waits for a Node pin', () => {
		const withMinor = [{ version: 'v26.14.2', security: false }, ...releases];
		const patch = findNodePatch(bake(), withMinor, resolve);
		assert.equal(patch.to, '26.13.1');
		assert.equal(patch.kind, 'patch');
		assert.equal(patch.waiting.version, '26.14.2');
		assert.equal(patch.waiting.tags.length, 4);
	});

	it('changes nothing when a Node pin is on another version', () => {
		const patch = findNodePatch(bake('26.13.0', '26.13.1-debian13-dev'), releases, resolve);
		assert.deepEqual(patch.misaligned, ['DEBIAN_DHI_REF']);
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

describe('holdNodePatch', () => {
	const member = (source, status) => ({
		source,
		status,
		nodePatch: { from: '26.13.0', to: '26.13.1' },
	});

	it('keeps a complete Node patch ready', () => {
		const results = [member('DHI_REF', 'ready'), member('BUILDER_IMAGE', 'ready')];
		assert.deepEqual(holdNodePatch(results), results);
	});

	it('holds every Node pin while one is not ready, and leaves the other sources', () => {
		const other = { source: 'PYTHON_IMAGE', status: 'ready' };
		const [dhi, builder, python] = holdNodePatch([
			member('DHI_REF', 'ready'),
			member('BUILDER_IMAGE', 'in-24h-gate'),
			other,
		]);
		assert.equal(dhi.status, 'in-24h-gate');
		assert.deepEqual(dhi.heldBy, ['BUILDER_IMAGE']);
		assert.equal(builder.status, 'in-24h-gate');
		assert.equal(builder.heldBy, undefined);
		assert.equal(python, other);
	});
});

describe('reviewReasons', () => {
	const platforms = (addedPackages) => [{ platform: 'linux/amd64', addedPackages }];

	it('gives no reason for a digest that can auto-merge', () => {
		assert.deepEqual(reviewReasons({ platforms: platforms([]), publisher: {} }), []);
	});

	it('gives each reason for a review, and none for a DHI log time', () => {
		assert.deepEqual(
			reviewReasons({
				platforms: platforms(['curl']),
				gateSkipped: true,
				publisher: { timeSource: 'dhi-log' },
			}),
			['a pin adds packages to the image', 'a manual run skipped the 24-hour gate'],
		);
		assert.deepEqual(
			reviewReasons({ platforms: platforms([]), publisher: { timeSource: 'dhi-log' } }),
			[],
		);
	});

	it('accepts a pin without platforms or publisher', () => {
		assert.deepEqual(reviewReasons({ gateSkipped: false }), []);
	});
});

describe('applyGate', () => {
	const now = Date.parse('2026-11-19T12:00:00Z');
	const candidate = (addedPackages = []) => ({
		source: 'DHI_REF',
		status: 'candidate',
		platforms: [{ platform: 'linux/amd64', removed: [], added: [], addedPackages }],
	});
	const publisher = (publishedAt, verified = true) => ({ publisher: 'dhi', verified, publishedAt });
	const hoursAgo = (hours) => new Date(now - hours * 60 * 60 * 1000).toISOString();

	it('keeps a digest with a failed publisher check out', () => {
		const result = applyGate(candidate(), publisher(hoursAgo(48), false), { now, skipGate: true });
		assert.equal(result.status, 'unverified');
	});

	it('keeps a digest younger than 24 hours in the gate', () => {
		const result = applyGate(candidate(), publisher(hoursAgo(23)), { now, skipGate: false });
		assert.equal(result.status, 'in-24h-gate');
	});

	it('releases a digest at exactly 24 hours', () => {
		const publishedAt = new Date(now - GATE_MS).toISOString();
		const result = applyGate(candidate(), publisher(publishedAt), { now, skipGate: false });
		assert.equal(result.status, 'ready');
		assert.equal(result.autoMerge, true);
	});

	it('keeps a digest without a publication time out', () => {
		const result = applyGate(candidate(), publisher(null), { now, skipGate: false });
		assert.equal(result.status, 'no-publish-time');
	});

	it('skips the gate on a manual run, without auto-merge', () => {
		const young = applyGate(candidate(), publisher(hoursAgo(1)), { now, skipGate: true });
		const unknown = applyGate(candidate(), publisher(null), { now, skipGate: true });
		for (const result of [young, unknown]) {
			assert.equal(result.status, 'ready');
			assert.equal(result.autoMerge, false);
			assert.equal(result.gateSkipped, true);
		}
	});

	it('keeps auto-merge on a manual run for a digest older than 24 hours', () => {
		const result = applyGate(candidate(), publisher(hoursAgo(48)), { now, skipGate: true });
		assert.equal(result.autoMerge, true);
		assert.equal(result.gateSkipped, false);
	});

	it('puts a ready digest in the daily or the review group', () => {
		const daily = applyGate(candidate(), publisher(hoursAgo(48)), { now, skipGate: false });
		const review = applyGate(candidate(), publisher(hoursAgo(1)), { now, skipGate: true });
		assert.equal(daily.group, 'daily');
		assert.equal(review.group, 'review');
	});

	it('puts a Node patch in the node group with auto-merge after 24 hours', () => {
		const patch = { ...candidate(), nodePatch: { from: '26.13.0', to: '26.13.1' } };
		const result = applyGate(patch, publisher(hoursAgo(48)), { now, skipGate: false });
		assert.equal(result.status, 'ready');
		assert.equal(result.autoMerge, true);
		assert.equal(result.group, 'node');
		assert.equal(result.gateSkipped, false);
	});

	it('keeps a Node patch in the node group without auto-merge when it skipped the gate', () => {
		const patch = { ...candidate(), nodePatch: { from: '26.13.0', to: '26.13.1' } };
		const result = applyGate(patch, publisher(hoursAgo(1)), { now, skipGate: true });
		assert.equal(result.autoMerge, false);
		assert.equal(result.group, 'node');
	});

	it('keeps auto-merge on for a publish time from the DHI log', () => {
		const result = applyGate(
			candidate(),
			{ ...publisher(hoursAgo(48)), timeSource: 'dhi-log' },
			{ now, skipGate: false },
		);
		assert.equal(result.status, 'ready');
		assert.equal(result.autoMerge, true);
		assert.equal(result.group, 'daily');
	});

	it('keeps a digest with a DHI log time younger than 24 hours in the gate', () => {
		const result = applyGate(
			candidate(),
			{ ...publisher(hoursAgo(5)), timeSource: 'dhi-log' },
			{ now, skipGate: false },
		);
		assert.equal(result.status, 'in-24h-gate');
	});

	it('keeps auto-merge on for a Node patch with a publish time from the DHI log', () => {
		const patch = { ...candidate(), nodePatch: { from: '26.13.0', to: '26.13.1' } };
		const result = applyGate(
			patch,
			{ ...publisher(hoursAgo(48)), timeSource: 'dhi-log' },
			{ now, skipGate: false },
		);
		assert.equal(result.autoMerge, true);
		assert.equal(result.group, 'node');
	});

	it('turns auto-merge off for a digest that adds a package', () => {
		const result = applyGate(candidate(['curl']), publisher(hoursAgo(48)), {
			now,
			skipGate: false,
		});
		assert.equal(result.status, 'ready');
		assert.equal(result.autoMerge, false);
	});
});

describe('readEarlierResults', () => {
	it('reads the candidates file of each earlier artifact', (t) => {
		const dir = mkdtempSync(path.join(tmpdir(), 'earlier-candidates-'));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		for (const [id, content] of [
			['1', JSON.stringify([{ source: 'DHI_REF' }])],
			['2', JSON.stringify([{ source: 'DEBIAN_DHI_REF' }])],
			['3', 'not json'],
		]) {
			mkdirSync(path.join(dir, id));
			writeFileSync(path.join(dir, id, 'base-image-candidates.json'), content);
		}
		mkdirSync(path.join(dir, '4'));
		const sources = readEarlierResults(dir).map((result) => result.source);
		assert.deepEqual(sources.sort(), ['DEBIAN_DHI_REF', 'DHI_REF']);
	});

	it('returns no results without a directory', () => {
		assert.deepEqual(readEarlierResults(undefined), []);
		assert.deepEqual(readEarlierResults(path.join(tmpdir(), 'no-such-dir-for-this-test')), []);
	});
});

describe('seenDigests', () => {
	it('collects the newest and the gated digests of each tag', () => {
		const tag = 'dhi.io/node:26.13.1-alpine3.24-dev';
		const seen = seenDigests([
			{ source: 'DHI_REF', newest: `${tag}@${digest('a')}` },
			{
				source: 'DHI_REF',
				newest: `${tag}@${digest('b')}`,
				notPinned: { newest: `${tag}@${digest('c')}` },
			},
			{ source: 'NODE_VERSION', newest: '26.13.0' },
			{ source: 'DEBIAN_DHI_REF', newest: `dhi.io/node:26.13.1-debian13-dev@${digest('d')}` },
		]);
		assert.deepEqual([...seen.get(tag)], [digest('a'), digest('b'), digest('c')]);
		assert.deepEqual([...seen.get('dhi.io/node:26.13.1-debian13-dev')], [digest('d')]);
		assert.equal(seen.size, 2);
	});
});

describe('pickFallback', () => {
	const now = Date.parse('2026-12-02T02:00:00Z');
	const checked = (char, publishedAt, verified = true) => ({
		digest: digest(char),
		publisher: { publisher: 'dhi', verified, publishedAt },
	});

	it('takes the newest earlier digest that passed the 24-hour gate', () => {
		const fallback = pickFallback(
			[
				checked('a', '2026-11-29T14:28:33.000Z'),
				checked('b', '2026-11-30T21:03:47.000Z'),
				checked('c', '2026-12-01T20:00:00.000Z'),
			],
			now,
		);
		assert.equal(fallback.digest, digest('b'));
	});

	it('skips a digest with a failed publisher check or no publish time', () => {
		const fallback = pickFallback(
			[
				checked('a', '2026-11-29T14:28:33.000Z'),
				checked('b', '2026-11-30T21:03:47.000Z', false),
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
});

describe('withNotPinned', () => {
	const tag = 'dhi.io/node:26.13.1-alpine3.24-dev';
	const earlier = { source: 'DHI_REF', status: 'ready', newest: `${tag}@${digest('b')}` };

	it('keeps the newest digest that is in the gate on the result', () => {
		const result = withNotPinned(earlier, {
			source: 'DHI_REF',
			status: 'in-24h-gate',
			newest: `${tag}@${digest('c')}`,
			publisher: { verified: true, publishedAt: '2026-12-01T20:00:00.000Z' },
		});
		assert.equal(result.status, 'ready');
		assert.equal(result.newest, `${tag}@${digest('b')}`);
		assert.deepEqual(result.notPinned, {
			newest: `${tag}@${digest('c')}`,
			status: 'in-24h-gate',
			publishedAt: '2026-12-01T20:00:00.000Z',
			error: null,
		});
	});

	it('keeps the error of a newest digest that failed the publisher check', () => {
		const result = withNotPinned(earlier, {
			source: 'DHI_REF',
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
			notPinnedReason({ status: 'in-24h-gate', publishedAt: '2026-12-01T20:00:00.000Z' }),
			'is less than 24 hours old (published 2026-12-01T20:00:00.000Z)',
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
	});

	it('covers each status that gets a fallback', () => {
		assert.deepEqual(FALLBACK_STATUSES, ['in-24h-gate', 'unverified', 'no-publish-time']);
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
			{ publisher: 'dhi', verified: true, publishedAt: '2026-11-17T00:00:00.000Z' },
			{ now: Date.parse('2026-11-19T00:00:00Z'), skipGate: false },
		);
		const summary = renderSummary([ready, evaluateSource(pin, digest('a'), [])]);
		assert.match(
			summary,
			/\| `DHI_REF` \| ready \| 2026-11-17T00:00:00.000Z \| no \| linux\/amd64 \| 1 C \/ 0 H \/ 0 M \/ 0 L \/ 0 U \| 0 C \/ 0 H \/ 0 M \/ 0 L \/ 0 U \| 0 C \/ 0 H \/ 0 M \/ 0 L \/ 0 U \| curl \|/,
		);
		assert.match(
			summary,
			/\| `DHI_REF` \| ready \| 2026-11-17T00:00:00.000Z \| no \| linux\/arm64 \| 0 C \/ 1 H \/ 0 M \/ 0 L \/ 0 U \| 0 C \/ 0 H \/ 0 M \/ 0 L \/ 0 U \| 0 C \/ 0 H \/ 0 M \/ 0 L \/ 0 U \| - \|/,
		);
		assert.match(summary, /\| `DHI_REF` \| current \| - \| - \| - \| - \| - \| - \| - \|/);
	});

	it('lists the newest digests that the run did not pin', () => {
		const newest = `dhi.io/node:26.13.1-alpine3.24-dev@${digest('c')}`;
		const result = {
			...evaluateSource(pin, digest('a'), []),
			notPinned: { newest, status: 'unverified', publishedAt: null, error: 'no signatures found' },
		};
		const summary = renderSummary([result]);
		assert.match(summary, /### Earlier digests/);
		assert.ok(
			summary.includes(
				`- \`DHI_REF\`: the newest digest \`${newest}\` failed the publisher check (no signatures found).`,
			),
		);
		assert.doesNotMatch(renderSummary([evaluateSource(pin, digest('a'), [])]), /Earlier digests/);
	});

	it('lists the sources that need a version update', () => {
		const fixed = { id: 'CVE-1', pkg: 'openssl', severity: 'HIGH' };
		const versionUpdate = classifyNoFix(
			{ source: 'DHI_REF', status: 'no-fix', platforms: [] },
			{
				ref: 'dhi.io/node:26.13-alpine3.24-dev@sha256:d',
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
			/- `DHI_REF`: version update needed\. `dhi\.io\/node:26\.13-alpine3\.24-dev@sha256:d` removes 0 C \/ 1 H \/ 0 M \/ 0 L \/ 0 U\./,
		);
	});

	it('lists the Node patch with its status and the patch that waits', () => {
		const nodePatch = { from: '26.13.0', to: '26.13.1', kind: 'patch', security: true };
		const results = [
			{ source: 'DHI_REF', status: 'ready', platforms: [], nodePatch },
			{ source: 'BUILDER_IMAGE', status: 'in-24h-gate', platforms: [], nodePatch },
		];
		const summary = renderSummary(results, {
			...nodePatch,
			waiting: { version: '26.13.2', tags: ['dhi.io/node:26.13.2-debian13-dev'] },
		});
		assert.match(summary, /### Node update/);
		assert.match(
			summary,
			/- Node `26\.13\.0` → `26\.13\.1` \(patch update, security release\): `DHI_REF` ready, `BUILDER_IMAGE` in-24h-gate\./,
		);
		assert.match(summary, /- Node `26\.13\.2` waits for: `dhi\.io\/node:26\.13\.2-debian13-dev`\./);
		assert.doesNotMatch(summary, /Needs a person/);
	});

	it('lists Node pins that are not aligned', () => {
		const summary = renderSummary([], { from: '26.13.0', misaligned: ['DEBIAN_DHI_REF'] });
		assert.match(
			summary,
			/- The Node pins do not all use `NODE_VERSION` `26\.13\.0`: `DEBIAN_DHI_REF`\./,
		);
	});

	it('lists the publisher errors', () => {
		const unverified = applyGate(
			evaluateSource(pin, digest('c'), []),
			{ publisher: 'dhi', verified: false, publishedAt: null, error: 'no signatures found' },
			{ now: 0, skipGate: false },
		);
		assert.match(renderSummary([unverified]), /- `DHI_REF`: no signatures found/);
	});
});

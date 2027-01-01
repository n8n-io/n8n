import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readVariable, setVariable } from './base-image-candidates.mjs';
import {
	ALPINE_NEW_PACKAGES,
	baseFindingsOf,
	diffUpgrades,
	parseCandidates,
	parseUpgrades,
	pinnedFindings,
	planDebian,
	planUpgrades,
	upgradeState,
	renderBody,
	renderSection,
	renderUpgrades,
	scopeFindings,
	targetsOf,
} from './base-image-upgrades.mjs';

const HOUR = 60 * 60 * 1000;
const now = Date.parse('2026-12-24T12:00:00Z');
const hcl = readFileSync(new URL('../../../docker/docker-bake.hcl', import.meta.url), 'utf8');

const finding = (id, pkg, fixed, severity = 'HIGH') => ({
	id,
	pkg,
	severity,
	installed: '1.38.0-r9',
	fixed,
});
const busybox = finding('CVE-1', 'busybox', '1.38.0-r10');
const busyboxLow = finding('CVE-2', 'busybox', '1.38.0-r12', 'LOW');
const sslClient = finding('CVE-1', 'ssl_client', '1.38.0-r10');
const apkTools = finding('CVE-3', 'apk-tools', '3.0.5-r0');

/** The candidates of one platform: package -> [version, hours since the build, fixed versions]. */
const repo = (entries) =>
	new Map(
		Object.entries(entries).map(([pkg, [version, hoursAgo, fixed]]) => [
			pkg,
			{ version, builtAt: now - hoursAgo * HOUR, fixed },
		]),
	);
const both = (entries) =>
	new Map([
		['linux/amd64', repo(entries)],
		['linux/arm64', repo(entries)],
	]);
const plan = (current, findings, available, gateHours = 24) =>
	planUpgrades({ current: parseUpgrades(current), findings, available, now, gateHours });

describe('parseUpgrades and renderUpgrades', () => {
	it('reads a list of pkg>=version and writes it sorted by package', () => {
		const upgrades = parseUpgrades(' ssl_client>=1.38.0-r13  busybox>=1.38.0-r13 ');
		assert.deepEqual(
			[...upgrades],
			[
				['ssl_client', '1.38.0-r13'],
				['busybox', '1.38.0-r13'],
			],
		);
		assert.equal(renderUpgrades(upgrades), 'busybox>=1.38.0-r13 ssl_client>=1.38.0-r13');
		assert.equal(renderUpgrades(parseUpgrades('')), '');
	});

	it('stops at an entry that is not pkg>=version', () => {
		assert.throws(() => parseUpgrades('busybox=1.38.0-r13'), /busybox=1\.38\.0-r13 is not/);
	});

	it('reads and writes the pkg=version entries of Debian, with epochs and tildes', () => {
		const upgrades = parseUpgrades('libssl3t64=3.5.10-1~deb13u1 git=1:2.47.3-0+deb13u1', '=');
		assert.deepEqual(
			[...upgrades],
			[
				['libssl3t64', '3.5.10-1~deb13u1'],
				['git', '1:2.47.3-0+deb13u1'],
			],
		);
		assert.equal(
			renderUpgrades(upgrades, '='),
			'git=1:2.47.3-0+deb13u1 libssl3t64=3.5.10-1~deb13u1',
		);
		assert.throws(
			() => parseUpgrades('libc6>=2.41', '='),
			/libc6>=2\.41 is not <package>=<version>/,
		);
	});
});

describe('setVariable', () => {
	it('writes the list into the bake file', () => {
		// The refresh PRs change the list on master, so the test starts from an empty list.
		const empty = setVariable(hcl, 'ALPINE_UPGRADES', '');
		const next = setVariable(empty, 'ALPINE_UPGRADES', 'busybox>=1.38.0-r13');
		assert.equal(readVariable(next, 'ALPINE_UPGRADES'), 'busybox>=1.38.0-r13');
		assert.equal(next.length, empty.length + 'busybox>=1.38.0-r13'.length);
	});

	it('stops when the bake file has no such variable', () => {
		assert.throws(() => setVariable(hcl, 'NO_UPGRADES', 'x>=1'), /0 plain string defaults/);
	});
});

describe('scopeFindings', () => {
	it('takes the findings of the pinned OS image for the packages that the base still has', () => {
		const platform = (name) => ({
			platform: name,
			// The newest digest fixes apk-tools, but the pinned digest still has it.
			removed: [apkTools],
			added: [finding('CVE-9', 'zlib', '1.4-r0')],
			remaining: [busybox, sslClient, finding('CVE-9', 'zlib', '1.4-r0')],
		});
		assert.deepEqual(
			pinnedFindings(platform('linux/amd64')).map((f) => `${f.id} ${f.pkg}`),
			['CVE-1 busybox', 'CVE-1 ssl_client', 'CVE-3 apk-tools'],
		);
		const source = { platforms: [platform('linux/amd64'), platform('linux/arm64')] };
		// The base removes apk-tools, and ssl_client is only on amd64 here.
		const basePackages = new Map([
			['linux/amd64', new Set(['busybox', 'ssl_client', 'zlib'])],
			['linux/arm64', new Set(['busybox', 'zlib'])],
		]);
		assert.deepEqual(
			scopeFindings(source, basePackages).map((f) => `${f.id} ${f.pkg} ${f.platforms.join('+')}`),
			['CVE-1 busybox linux/amd64+linux/arm64', 'CVE-1 ssl_client linux/amd64'],
		);
	});

	it('takes each finding of the OS image without a pinned base, less the packages that the image removes', () => {
		const platform = (name) => ({
			platform: name,
			removed: [busybox],
			added: [],
			remaining: [sslClient, apkTools],
		});
		const source = { platforms: [platform('linux/amd64'), platform('linux/arm64')] };
		assert.deepEqual(
			scopeFindings(source, null, ['apk-tools']).map(
				(f) => `${f.id} ${f.pkg} ${f.platforms.join('+')}`,
			),
			['CVE-1 ssl_client linux/amd64+linux/arm64', 'CVE-1 busybox linux/amd64+linux/arm64'],
		);
	});
});

describe('targetsOf', () => {
	it('keeps the list of the runners out of the PR of the bases', () => {
		const variables = (group) => targetsOf(group).map(({ variable }) => variable);
		assert.deepEqual(variables('base'), ['ALPINE_UPGRADES', 'DEBIAN_UPGRADES']);
		assert.deepEqual(variables('runners'), ['PYTHON_ALPINE_UPGRADES']);
		assert.throws(() => targetsOf('node'), /node is not a group of upgrades: base, runners/);
	});

	it('names variables that the bake file has, so a plan can write them', () => {
		for (const { variable } of [...targetsOf('base'), ...targetsOf('runners')]) {
			const next = setVariable(hcl, variable, 'busybox>=1.38.0-r13');
			assert.equal(readVariable(next, variable), 'busybox>=1.38.0-r13');
		}
	});
});

describe('parseCandidates', () => {
	it('reads one line for each fixed version that the repository version reaches', () => {
		const candidates = parseCandidates(
			'busybox 1.38.0-r10 1.38.0-r13 1797523615\nbusybox 1.38.0-r12 1.38.0-r13 1797523615\n',
		);
		assert.deepEqual(candidates.get('busybox'), {
			version: '1.38.0-r13',
			builtAt: 1797523615000,
			fixed: ['1.38.0-r10', '1.38.0-r12'],
		});
	});
});

describe('planUpgrades', () => {
	it('upgrades to the repository version when it passed the package gate on each platform', () => {
		const available = both({
			busybox: ['1.38.0-r13', 25, ['1.38.0-r10']],
			ssl_client: ['1.38.0-r13', 25, ['1.38.0-r10']],
		});
		const { upgrades, waiting } = plan('', [busybox, sslClient], available);
		assert.equal(renderUpgrades(upgrades), 'busybox>=1.38.0-r13 ssl_client>=1.38.0-r13');
		assert.deepEqual(waiting, []);
	});

	it('waits while the version is in the gate on one platform', () => {
		const available = new Map([
			['linux/amd64', repo({ busybox: ['1.38.0-r13', 30, ['1.38.0-r10']] })],
			['linux/arm64', repo({ busybox: ['1.38.0-r13', 20, ['1.38.0-r10']] })],
		]);
		const { upgrades, waiting } = plan('', [busybox], available);
		assert.equal(upgrades.size, 0);
		assert.deepEqual(waiting, [
			{ pkg: 'busybox', reason: '`1.38.0-r13` is in the 24-hour package gate', gate: true },
		]);
		// The workflow sets the hours of the gate.
		assert.equal(plan('', [busybox], available, 12).upgrades.get('busybox'), '1.38.0-r13');
	});

	it('waits when the platforms have different versions, or one has no fix', () => {
		const different = new Map([
			['linux/amd64', repo({ busybox: ['1.38.0-r13', 30, ['1.38.0-r10']] })],
			['linux/arm64', repo({ busybox: ['1.38.0-r12', 30, ['1.38.0-r10']] })],
		]);
		assert.match(plan('', [busybox], different).waiting[0].reason, /different versions/);
		const missing = new Map([
			['linux/amd64', repo({ busybox: ['1.38.0-r13', 30, ['1.38.0-r10']] })],
			['linux/arm64', repo({})],
		]);
		assert.equal(
			plan('', [busybox], missing).waiting[0].reason,
			'the repository has no version with the fix',
		);
	});

	it('upgrades only when the version fixes each finding of the package', () => {
		// r11 fixes CVE-1 (r10), but not CVE-2 (r12).
		const available = both({ busybox: ['1.38.0-r11', 30, ['1.38.0-r10']] });
		const { upgrades, waiting } = plan('', [busybox, busyboxLow], available);
		assert.equal(upgrades.size, 0);
		assert.equal(waiting[0].reason, 'the repository has no version with the fix');
	});

	it('keeps the current entry while a newer version is in the gate', () => {
		const available = both({ busybox: ['1.38.0-r15', 2, ['1.38.0-r10', '1.38.0-r12']] });
		const { upgrades } = plan('busybox>=1.38.0-r13', [busybox, busyboxLow], available);
		assert.equal(renderUpgrades(upgrades), 'busybox>=1.38.0-r13');
	});

	it('removes a package when the OS image no longer has a finding for it', () => {
		const available = both({ ssl_client: ['1.38.0-r13', 30, ['1.38.0-r10']] });
		const { upgrades } = plan('busybox>=1.38.0-r13 ssl_client>=1.38.0-r13', [sslClient], available);
		assert.equal(renderUpgrades(upgrades), 'ssl_client>=1.38.0-r13');
	});
});

describe('planDebian', () => {
	const libc = {
		...finding('CVE-7', 'libc6', '2.41-12+deb13u7'),
		platforms: ['linux/amd64', 'linux/arm64'],
	};
	const git = {
		...finding('CVE-8', 'git', '1:2.47.3-0+deb13u2'),
		platforms: ['linux/amd64', 'linux/arm64'],
	};
	/** The candidates of the snapshot on both platforms: package -> [version, fixed versions]. */
	const snapshot = (entries) => {
		const candidates = new Map(
			Object.entries(entries).map(([pkg, [version, fixed]]) => [pkg, { version, fixed }]),
		);
		return new Map([
			['linux/amd64', candidates],
			['linux/arm64', candidates],
		]);
	};
	const debian = (overrides) =>
		planDebian({
			currentSnapshot: '20261210T000000Z',
			current: new Map(),
			baseFindings: [libc, git],
			findings: [libc],
			available: snapshot({}),
			candidate: '20261223T120000Z',
			imageCreated: Date.parse('2026-11-23T00:00:00Z'),
			...overrides,
		});

	it('moves the snapshot when it fixes a finding of the base, and pins the inherited packages', () => {
		const plan = debian({
			available: snapshot({
				libc6: ['2.41-12+deb13u7', ['2.41-12+deb13u7']],
				git: ['1:2.47.3-0+deb13u2', ['1:2.47.3-0+deb13u2']],
			}),
		});
		assert.equal(plan.snapshot, '20261223T120000Z');
		// git is a package that the base installs: the new snapshot fixes it, with no entry.
		assert.equal(renderUpgrades(plan.upgrades, '='), 'libc6=2.41-12+deb13u7');
		assert.deepEqual(
			plan.fixes.map((f) => f.pkg),
			['libc6', 'git'],
		);
	});

	it('keeps the snapshot and the list while no fix passed the gate', () => {
		const plan = debian({ current: new Map([['libc6', '2.41-12+deb13u6']]) });
		assert.equal(plan.snapshot, '20261210T000000Z');
		assert.equal(renderUpgrades(plan.upgrades, '='), 'libc6=2.41-12+deb13u6');
		// The OS image has the fix now: the entry leaves the list.
		assert.equal(
			debian({ current: new Map([['libc6', '2.41-12+deb13u6']]), findings: [] }).upgrades.size,
			0,
		);
	});

	it('moves a snapshot that is older than the build time of DEBIAN_IMAGE, and never moves it back', () => {
		const old = debian({ currentSnapshot: '20261120T000000Z' });
		assert.equal(old.snapshot, '20261223T120000Z');
		assert.deepEqual(old.fixes, []);
		assert.equal(debian({ currentSnapshot: '' }).snapshot, '20261223T120000Z');
		const later = debian({
			currentSnapshot: '20261224T000000Z',
			available: snapshot({ libc6: ['2.41-12+deb13u7', ['2.41-12+deb13u7']] }),
		});
		assert.equal(later.snapshot, '20261224T000000Z');
	});

	/** A snapshot where libc6 has a fix only on amd64, and git a fix on both platforms. */
	const skewed = () => {
		const gitEntry = ['git', { version: '1:2.47.3-0+deb13u2', fixed: ['1:2.47.3-0+deb13u2'] }];
		return new Map([
			[
				'linux/amd64',
				new Map([['libc6', { version: '2.41-12+deb13u7', fixed: ['2.41-12+deb13u7'] }], gitEntry]),
			],
			['linux/arm64', new Map([gitEntry])],
		]);
	};

	it('leaves out an inherited package that the new snapshot does not have on each platform', () => {
		const plan = debian({
			available: skewed(),
			baseFindings: [git, { ...libc, platforms: ['linux/amd64'] }],
		});
		assert.equal(plan.snapshot, '20261223T120000Z');
		assert.equal(plan.upgrades.size, 0);
		assert.match(
			plan.waiting[0].reason,
			/the snapshot 20261223T120000Z has no version with the fix/,
		);
		// The finding of libc6 stays: the list does not upgrade the package.
		assert.deepEqual(
			plan.fixes.map((f) => f.pkg),
			['git'],
		);
	});

	it('does not move the snapshot when a listed package has no version to pin in the new one', () => {
		const plan = debian({
			current: new Map([['libc6', '2.41-12+deb13u6']]),
			available: skewed(),
			baseFindings: [git, { ...libc, platforms: ['linux/amd64'] }],
		});
		assert.equal(plan.snapshot, '20261210T000000Z');
		assert.equal(renderUpgrades(plan.upgrades, '='), 'libc6=2.41-12+deb13u6');
	});
});

describe('upgradeState', () => {
	it('tells the report which findings the upgrades PR fixes and which wait for the gate', () => {
		const state = upgradeState({
			source: 'DEBIAN_IMAGE',
			current: parseUpgrades('libc6=2.41-12+deb13u6', '='),
			next: parseUpgrades('libc6=2.41-12+deb13u7', '='),
			changed: true,
			findings: [finding('CVE-7', 'libc6', '2.41-12+deb13u7')],
			fixes: [finding('CVE-8', 'git', '1:2.47.3')],
			gate: [finding('CVE-9', 'tar', '1.35'), finding('CVE-8', 'git', '1:2.47.3')],
		});
		assert.deepEqual(state, {
			source: 'DEBIAN_IMAGE',
			pr: ['CVE-7 libc6', 'CVE-8 git'],
			gate: ['CVE-9 tar'],
			listed: ['libc6'],
		});
	});

	it('keeps a Debian finding in the gate when the snapshot version fixes only another finding of its package', () => {
		const state = upgradeState({
			source: 'DEBIAN_IMAGE',
			current: new Map(),
			next: parseUpgrades('libc6=2.41-12+deb13u7', '='),
			changed: true,
			findings: [
				finding('CVE-7', 'libc6', '2.41-12+deb13u7'),
				finding('CVE-9', 'libc6', '2.41-12+deb13u8'),
			],
			fixes: [finding('CVE-7', 'libc6', '2.41-12+deb13u7')],
			gate: [finding('CVE-9', 'libc6', '2.41-12+deb13u8')],
			exact: true,
		});
		assert.deepEqual(state.pr, ['CVE-7 libc6']);
		assert.deepEqual(state.gate, ['CVE-9 libc6']);
	});

	it('lists no PR finding when the list does not change', () => {
		const current = parseUpgrades('busybox>=1.38.0-r13');
		const state = upgradeState({
			source: 'ALPINE_IMAGE',
			current,
			next: current,
			changed: false,
			findings: [busybox],
		});
		assert.deepEqual(state.pr, []);
		assert.deepEqual(state.listed, ['busybox']);
	});
});

describe('baseFindingsOf', () => {
	it('lists each finding of the base once, with its platforms', () => {
		const scans = new Map([
			['linux/amd64', { findings: [busybox, sslClient] }],
			['linux/arm64', { findings: [busybox] }],
		]);
		assert.deepEqual(
			baseFindingsOf(scans).map((f) => `${f.pkg} ${f.platforms.join('+')}`),
			['busybox linux/amd64+linux/arm64', 'ssl_client linux/amd64'],
		);
	});
});

describe('renderBody', () => {
	const runUrl = 'https://github.com/n8n-io/n8n/actions/runs/9';

	it('lists each upgrade with the findings that it removes, and the packages that leave', () => {
		const current = parseUpgrades('busybox>=1.38.0-r13 zlib>=1.4-r0');
		const next = parseUpgrades('busybox>=1.38.0-r15 ssl_client>=1.38.0-r13');
		assert.deepEqual(
			Object.values(diffUpgrades(current, next)).map((entries) => entries.map(([pkg]) => pkg)),
			[['ssl_client'], ['busybox'], ['zlib']],
		);
		const section = renderSection({
			variable: 'ALPINE_UPGRADES',
			current,
			next,
			findings: [busyboxLow, busybox, sslClient],
			gateHours: 24,
		});
		const body = renderBody([section], { runUrl });
		assert.match(body, /\*\*Ready for auto-merge: yes\.\*\*/);
		assert.match(body, /### `ALPINE_UPGRADES`/);
		assert.match(body, /\| `ssl_client` \| `>=1\.38\.0-r13` \| CVE-1 \(HIGH\) \|/);
		assert.match(
			body,
			/\| `busybox` \| `>=1\.38\.0-r13` → `>=1\.38\.0-r15` \| CVE-1 \(HIGH\), CVE-2 \(LOW\) \|/,
		);
		assert.match(body, /these packages leave the list: `zlib`\./);
		assert.match(body, /passed the 24-hour package gate/);
		assert.match(body, /\(\[run\]\(https:\/\/github\.com\/n8n-io\/n8n\/actions\/runs\/9\)\)/);
	});

	it('writes one introduction and one auto-merge line for both bases', () => {
		const alpine = renderSection({
			variable: 'ALPINE_UPGRADES',
			current: new Map(),
			next: parseUpgrades('busybox>=1.38.0-r13'),
			findings: [busybox],
			gateHours: 24,
		});
		const debian = renderSection({
			variable: 'DEBIAN_UPGRADES',
			current: new Map(),
			next: parseUpgrades('libc6=2.41-12+deb13u7', '='),
			findings: [finding('CVE-7', 'libc6', '2.41-12+deb13u7')],
			gateHours: 24,
			op: '=',
			snapshot: {
				variable: 'DEBIAN_SNAPSHOT',
				from: '20261210T000000Z',
				to: '20261223T120000Z',
				fixes: [finding('CVE-7', 'libc6', '2.41-12+deb13u7'), finding('CVE-8', 'git', '1:2.47.3')],
			},
		});
		const body = renderBody([alpine, debian], { runUrl });
		assert.equal(body.match(/Ready for auto-merge/g).length, 1);
		assert.equal(body.match(/This PR upgrades/g).length, 1);
		assert.match(body, /### `ALPINE_UPGRADES`[\s\S]*### `DEBIAN_UPGRADES`/);
		assert.match(body, /`DEBIAN_SNAPSHOT`: `20261210T000000Z` → `20261223T120000Z`\./);
		assert.match(body, /older than the 24-hour package gate/);
		assert.match(body, /It fixes: CVE-7 \(libc6\), CVE-8 \(git\)\./);
		assert.match(body, /\| `libc6` \| `=2\.41-12\+deb13u7` \| CVE-7 \(HIGH\) \|/);
	});

	it('tells that the runners PR needs no pin PR, and when a release branch keeps a package', () => {
		const section = renderSection({
			variable: 'PYTHON_ALPINE_UPGRADES',
			current: parseUpgrades('busybox>=1.38.0-r13 sqlite-libs>=3.54.1-r1'),
			next: parseUpgrades('busybox>=1.38.0-r13'),
			findings: [busybox],
			gateHours: 24,
		});
		const body = renderBody([section], { group: 'runners', runUrl });
		assert.match(
			body,
			/^This PR upgrades inherited OS packages of the Alpine `n8nio\/runners` image/,
		);
		assert.match(body, /No pin PR is necessary\./);
		assert.doesNotMatch(body, /the chain PR pins it/);
		assert.match(body, /these packages leave the list: `sqlite-libs`\./);
		assert.match(
			body,
			/Keep a package in the list of a release branch until the `PYTHON_IMAGE` of that branch has the fix\./,
		);
	});

	it('lists the new packages of an upgrade and stays ready for auto-merge', () => {
		const body = renderBody([], { newPackages: ['libfoo', 'libbar'], runUrl });
		assert.match(body, /\*\*Ready for auto-merge: yes\.\*\*/);
		assert.match(body, /New packages: `libfoo`, `libbar`\./);
		assert.doesNotMatch(renderBody([], { runUrl }), /New packages/);
	});
});

describe('the upgrades of a run', () => {
	const script = fileURLToPath(new URL('./base-image-upgrades.mjs', import.meta.url));

	/** Runs the script for the runners in a new directory, and returns its outputs. */
	function runRunners(bake, platforms) {
		const dir = mkdtempSync(path.join(tmpdir(), 'upgrades-run-'));
		try {
			mkdirSync(path.join(dir, 'docker'));
			writeFileSync(path.join(dir, 'docker/docker-bake.hcl'), bake);
			writeFileSync(
				path.join(dir, 'candidates.json'),
				JSON.stringify([{ source: 'PYTHON_IMAGE', status: 'unverified', platforms }]),
			);
			const args = ['--group', 'runners', '--candidates', 'candidates.json', '--body', 'body.md'];
			execFileSync(process.execPath, [script, ...args, '--plan', 'plan.json'], {
				cwd: dir,
				env: { ...process.env, GITHUB_OUTPUT: path.join(dir, 'output'), GITHUB_STEP_SUMMARY: '' },
				stdio: 'ignore',
			});
			return {
				bake: readFileSync(path.join(dir, 'docker/docker-bake.hcl'), 'utf8'),
				output: readFileSync(path.join(dir, 'output'), 'utf8'),
				plan: JSON.parse(readFileSync(path.join(dir, 'plan.json'), 'utf8')),
			};
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	const amd64 = { platform: 'linux/amd64', removed: [], added: [], remaining: [] };
	const arm64 = { ...amd64, platform: 'linux/arm64' };
	const listed = setVariable(hcl, 'PYTHON_ALPINE_UPGRADES', 'busybox>=1.38.0-r13');

	it('keeps the list when a platform of the OS image has no scan', () => {
		// A Python update that fails the publisher check has no scans.
		for (const platforms of [[], [amd64]]) {
			const run = runRunners(listed, platforms);
			assert.equal(run.bake, listed);
			assert.match(run.output, /^changed=false$/m);
			assert.deepEqual(run.plan, [
				{ source: 'PYTHON_IMAGE', pr: [], gate: [], listed: ['busybox'] },
			]);
		}
	});

	it('empties the list when the scans of both platforms have no finding', () => {
		const run = runRunners(listed, [amd64, arm64]);
		assert.equal(readVariable(run.bake, 'PYTHON_ALPINE_UPGRADES'), '');
		assert.match(run.output, /^changed=true$/m);
	});
});

/** Runs a package script with a fake package manager that runs `add`. */
function runWithFake(script, name, add, args) {
	const dir = mkdtempSync(path.join(tmpdir(), 'fake-pm-'));
	try {
		const fake = path.join(dir, name);
		writeFileSync(fake, `#!/bin/sh\ncase "$1" in add|install) ${add} ;; esac\nexit 0\n`);
		chmodSync(fake, 0o755);
		return execFileSync('sh', ['-c', script, 'sh', ...args], {
			encoding: 'utf8',
			env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
			stdio: ['ignore', 'pipe', 'ignore'],
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe('ALPINE_NEW_PACKAGES', () => {
	it('prints the packages that the upgrade adds', () => {
		const add =
			"printf '(1/2) Upgrading busybox (1.37.0-r9 -> 1.37.0-r13)\\n(2/2) Installing libfoo (1.0-r0)\\n'";
		assert.equal(runWithFake(ALPINE_NEW_PACKAGES, 'apk', add, ['busybox>=1.37.0-r13']), 'libfoo\n');
	});

	it('fails when apk cannot simulate the upgrade, so no PR is ready without a check', () => {
		assert.throws(() => runWithFake(ALPINE_NEW_PACKAGES, 'apk', 'exit 1', ['busybox>=9']));
	});
});

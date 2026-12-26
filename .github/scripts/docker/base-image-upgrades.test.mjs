import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readVariable } from './base-image-chain-pr.mjs';
import {
	ALPINE_NEW_PACKAGES,
	diffUpgrades,
	parseCandidates,
	parseUpgrades,
	pinnedFindings,
	planUpgrades,
	renderBody,
	renderUpgrades,
	scopeFindings,
	setVariable,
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
			{ pkg: 'busybox', reason: '`1.38.0-r13` is in the 24-hour package gate' },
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

describe('renderBody', () => {
	const runUrl = 'https://github.com/n8n-io/n8n/actions/runs/9';

	it('lists each upgrade with the findings that it removes, and the packages that leave', () => {
		const current = parseUpgrades('busybox>=1.38.0-r13 zlib>=1.4-r0');
		const next = parseUpgrades('busybox>=1.38.0-r15 ssl_client>=1.38.0-r13');
		assert.deepEqual(
			Object.values(diffUpgrades(current, next)).map((entries) => entries.map(([pkg]) => pkg)),
			[['ssl_client'], ['busybox'], ['zlib']],
		);
		const body = renderBody({
			variable: 'ALPINE_UPGRADES',
			current,
			next,
			findings: [busyboxLow, busybox, sslClient],
			newPackages: [],
			runUrl,
			gateHours: 24,
		});
		assert.match(body, /\*\*Ready for auto-merge: yes\.\*\*/);
		assert.match(body, /\| `ssl_client` \| `>=1\.38\.0-r13` \| CVE-1 \(HIGH\) \|/);
		assert.match(
			body,
			/\| `busybox` \| `>=1\.38\.0-r13` → `>=1\.38\.0-r15` \| CVE-1 \(HIGH\), CVE-2 \(LOW\) \|/,
		);
		assert.match(body, /these packages leave the list: `zlib`\./);
		assert.match(body, /passed the 24-hour package gate/);
	});

	it('makes the PR not ready for auto-merge when an upgrade adds a package', () => {
		const body = renderBody({
			variable: 'ALPINE_UPGRADES',
			current: new Map(),
			next: parseUpgrades('busybox>=1.38.0-r13'),
			findings: [busybox],
			newPackages: ['libfoo'],
			runUrl,
			gateHours: 24,
		});
		assert.match(
			body,
			/\*\*Ready for auto-merge: no\.\*\* .* Reasons: an upgrade adds packages to the image \(libfoo\)\./,
		);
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

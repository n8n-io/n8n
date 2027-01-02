import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
	NODE_WAIT_MS,
	REPEAT_MS,
	STALE_MS,
	WAIT_MS,
	branchesOf,
	chainsOf,
	collectPullRequests,
	joinBackports,
	upgradesCovered,
	nodeMismatch,
	planAlerts,
	renderAlerts,
} from './base-image-alerts.mjs';

const digest = (char) => `sha256:${char.repeat(64)}`;
const now = Date.parse('2026-11-23T02:00:00Z');
const ago = (ms) => new Date(now - ms).toISOString();
const DAY = 24 * 60 * 60 * 1000;

const finding = (id, severity = 'HIGH', pkg = 'zlib') => ({
	id,
	pkg,
	severity,
	installed: '1.0',
	fixed: '1.1',
});

const result = (source, status, extra = {}) => ({
	source,
	status,
	pinned: `alpine:3.24.3@${digest('a')}`,
	newest: `alpine:3.24.3@${digest('b')}`,
	platforms: [],
	...extra,
});

const withRemaining = (source, status, findings) =>
	result(source, status, {
		platforms: [
			{ platform: 'linux/amd64', removed: [], added: [], addedPackages: [], remaining: findings },
			{ platform: 'linux/arm64', removed: [], added: [], addedPackages: [], remaining: findings },
		],
	});

describe('planAlerts', () => {
	it('alerts on each run when a publisher check fails', () => {
		const failed = result('DEBIAN_IMAGE', 'unverified', {
			publisher: { verified: false, error: 'the builder is missing' },
		});
		const first = planAlerts([failed], {}, { now });
		const second = planAlerts([failed], first.state, { now: now + DAY });
		assert.equal(first.alerts.length, 1);
		assert.match(first.alerts[0], /publisher check failed .*the builder is missing/);
		assert.equal(second.alerts.length, 1);
	});

	it('alerts when the newest digest fails the publisher check and an earlier digest is pinned', () => {
		const pinned = result('DISTROLESS_BASE_IMAGE', 'ready', {
			notPinned: {
				newest: `gcr.io/distroless/cc-debian13:latest@${digest('c')}`,
				status: 'unverified',
				publishedAt: null,
				error: 'no signatures found',
			},
		});
		const { alerts } = planAlerts([pinned], {}, { now });
		assert.equal(alerts.length, 1);
		assert.match(
			alerts[0],
			/`DISTROLESS_BASE_IMAGE`: the publisher check failed for `sha256:cccccccccccc…`: no signatures found\. The refresh pins an earlier digest of the tag instead\.$/,
		);
	});

	it('sends no alert when the newest digest only waits for the gate', () => {
		const pinned = result('DISTROLESS_BASE_IMAGE', 'ready', {
			notPinned: {
				newest: `gcr.io/distroless/cc-debian13:latest@${digest('c')}`,
				status: 'in-72h-gate',
				publishedAt: '2026-12-01T20:00:00.000Z',
				error: null,
			},
		});
		assert.deepEqual(planAlerts([pinned], {}, { now }).alerts, []);
	});

	it('sends no publisher alert for a Node pin that only waits for another Node pin', () => {
		const held = result('DEBIAN_BUILDER_IMAGE', 'unverified', { heldBy: ['BUILDER_IMAGE'] });
		const missing = result('BUILDER_IMAGE', 'no-publish-time', {
			heldBy: ['DEBIAN_BUILDER_IMAGE'],
		});
		const first = planAlerts([held, missing], {}, { now });
		const second = planAlerts([held, missing], first.state, { now: now + DAY });
		assert.deepEqual(first.alerts, []);
		assert.deepEqual(second.alerts, []);
	});

	it('alerts when the Node patch check fails for 2 runs', () => {
		const failed = result('NODE_VERSION', 'node-check-failed', { error: 'fetch failed' });
		const first = planAlerts([failed], {}, { now });
		const second = planAlerts([failed], first.state, { now: now + DAY });
		const back = planAlerts([], second.state, { now: now + 2 * DAY });
		assert.deepEqual(first.alerts, []);
		assert.match(second.alerts[0], /could not check for a Node patch for 2 runs: fetch failed/);
		assert.equal(back.state.nodeCheckFailed, 0);
	});

	it('alerts when the publish time stays missing for 2 runs', () => {
		const missing = result('DISTROLESS_BASE_IMAGE', 'no-publish-time');
		const first = planAlerts([missing], {}, { now });
		const second = planAlerts([missing], first.state, { now: now + DAY });
		assert.deepEqual(first.alerts, []);
		assert.match(second.alerts[0], /no publish time after 2 runs/);
	});

	it('counts the missing publish time by source, when the digest changes', () => {
		const missing = (char) =>
			result('DISTROLESS_BASE_IMAGE', 'no-publish-time', {
				newest: `gcr.io/distroless/cc-debian13@${digest(char)}`,
			});
		const first = planAlerts([missing('c')], {}, { now });
		const second = planAlerts([missing('d')], first.state, { now: now + DAY });
		assert.match(second.alerts[0], /`sha256:dddddddddddd…` has no publish time after 2 runs/);
	});

	it('starts the count again when the publish time comes back', () => {
		const missing = result('DISTROLESS_BASE_IMAGE', 'no-publish-time');
		const first = planAlerts([missing], {}, { now });
		const back = planAlerts([result('DISTROLESS_BASE_IMAGE', 'in-72h-gate')], first.state, {
			now: now + DAY,
		});
		const again = planAlerts([missing], back.state, { now: now + 2 * DAY });
		assert.deepEqual(again.alerts, []);
	});

	it('alerts on a manual run that skipped the gate, with the actor', () => {
		const skipped = result('ALPINE_IMAGE', 'ready', { gateSkipped: true, autoMerge: false });
		const { alerts } = planAlerts([skipped], {}, { now, manual: true, actor: 'octocat' });
		assert.match(alerts[0], /manual run by @octocat skipped the 72-hour gate/);
		const longer = planAlerts([{ ...skipped, gateHours: 96 }], {}, { now, manual: true });
		assert.match(longer.alerts[0], /a manual run skipped the 96-hour gate/);
		assert.match(alerts[0], /The pin is in the review PR\./);
		assert.deepEqual(planAlerts([skipped], {}, { now }).alerts, []);
		const node = { ...skipped, group: 'node' };
		assert.match(planAlerts([node], {}, { now, manual: true }).alerts[0], /in the Node PR\./);
	});

	it('alerts on a runner Python version update, then again after 7 days', () => {
		const update = result('PYTHON_IMAGE', 'version-update', {
			versionUpdate: {
				ref: `python:3.13.18-alpine3.25@${digest('c')}`,
				platforms: [
					{ platform: 'linux/amd64', removed: [finding('CVE-1')] },
					{ platform: 'linux/arm64', removed: [finding('CVE-1')] },
				],
			},
		});
		const first = planAlerts([update], {}, { now });
		const quiet = planAlerts([update], first.state, { now: now + DAY });
		const repeat = planAlerts([update], first.state, { now: now + REPEAT_MS });
		assert.match(
			first.alerts[0],
			/version update needed\. `python:3\.13\.18-alpine3\.25` removes 1 finding\./,
		);
		assert.deepEqual(quiet.alerts, []);
		assert.equal(repeat.alerts.length, 1);
	});

	it('counts a fixable finding from the first run that saw it', () => {
		const source = withRemaining('ALPINE_IMAGE', 'no-upstream-fix', [finding('CVE-1')]);
		const first = planAlerts([source], {}, { now });
		const early = planAlerts([source], first.state, { now: now + STALE_MS - DAY });
		const stale = planAlerts([source], first.state, { now: now + STALE_MS });
		assert.deepEqual(first.alerts, []);
		assert.deepEqual(early.alerts, []);
		assert.match(
			stale.alerts[0],
			/1 finding fixable for 7 days or more without a new digest: CVE-1 \(HIGH: zlib\)\./,
		);
	});

	it('repeats a stale finding every 7 days and drops a fixed one', () => {
		const state = { findings: { 'ALPINE_IMAGE CVE-1 zlib': ago(STALE_MS) } };
		const source = withRemaining('ALPINE_IMAGE', 'no-upstream-fix', [finding('CVE-1')]);
		const first = planAlerts([source], state, { now });
		const quiet = planAlerts([source], first.state, { now: now + DAY });
		const fixed = planAlerts([withRemaining('ALPINE_IMAGE', 'current', [])], first.state, {
			now: now + DAY,
		});
		assert.equal(first.alerts.length, 1);
		assert.deepEqual(quiet.alerts, []);
		assert.deepEqual(fixed.state.findings, {});
		assert.deepEqual(fixed.state.lastAlert, {});
	});

	it('groups the packages of a stale finding, and lists the first 10 findings', () => {
		const findings = Array.from({ length: 12 }, (_, i) => [
			finding(`CVE-${i}`, 'HIGH', 'libkrb5-3'),
			finding(`CVE-${i}`, 'HIGH', 'libk5crypto3'),
		]).flat();
		const state = {
			findings: Object.fromEntries(
				findings.map((f) => [`DEBIAN_IMAGE ${f.id} ${f.pkg}`, ago(STALE_MS)]),
			),
		};
		const source = withRemaining('DEBIAN_IMAGE', 'no-upstream-fix', findings);
		const [alert] = planAlerts([source], state, { now }).alerts;
		assert.match(alert, /12 findings fixable/);
		assert.match(alert, /CVE-0 \(HIGH: libkrb5-3, libk5crypto3\)/);
		assert.match(alert, /CVE-9 .* and 2 more\.$/);
		assert.doesNotMatch(alert, /CVE-10/);
	});

	it('leaves a source that needs a version update to the version-update alert', () => {
		const state = { findings: { 'ALPINE_IMAGE CVE-1 zlib': ago(STALE_MS) } };
		const source = {
			...withRemaining('ALPINE_IMAGE', 'version-update', [finding('CVE-1')]),
			versionUpdate: { ref: `alpine:3.24@${digest('c')}`, platforms: [] },
		};
		const { alerts, state: next } = planAlerts([source], state, { now });
		assert.equal(alerts.length, 1);
		assert.match(alerts[0], /version update needed/);
		assert.equal(next.findings['ALPINE_IMAGE CVE-1 zlib'], ago(STALE_MS));
	});

	it('alerts on a stale finding of any severity', () => {
		const state = { findings: { 'ALPINE_IMAGE CVE-2 zlib': ago(STALE_MS) } };
		const source = withRemaining('ALPINE_IMAGE', 'no-upstream-fix', [finding('CVE-2', 'LOW')]);
		const [alert] = planAlerts([source], state, { now }).alerts;
		assert.match(alert, /CVE-2 \(LOW: zlib\)/);
	});

	it('alerts on stale packages inherited from the runner Python image', () => {
		const state = { findings: { 'PYTHON_IMAGE CVE-1 zlib': ago(STALE_MS) } };
		const source = withRemaining('PYTHON_IMAGE', 'no-upstream-fix', [finding('CVE-1')]);
		const { alerts, state: next } = planAlerts([source], state, { now });
		assert.match(alerts[0], /`PYTHON_IMAGE`: 1 finding fixable for 7 days/);
		assert.equal(next.findings['PYTHON_IMAGE CVE-1 zlib'], ago(STALE_MS));
	});
});

describe('nodeMismatch', () => {
	const bake = (versions) =>
		[
			`variable "NODE_VERSION" { default = "26.13.1" }`,
			...Object.entries(versions).map(
				([name, tag]) => `variable "${name}" {\n  default = "repo:${tag}@${digest('a')}"\n}`,
			),
		].join('\n');
	const aligned = {
		ALPINE_IMAGE: '3.24.3',
		DEBIAN_IMAGE: 'trixie-slim',
		BUILDER_IMAGE: '26.13.1-alpine3.24',
		DEBIAN_BUILDER_IMAGE: '26.13.1-trixie-slim',
		RUNTIME_IMAGE: `26.13.1-${'a'.repeat(40)}`,
		DEBIAN_RUNTIME_IMAGE: `26.13.1-debian-${'a'.repeat(40)}`,
		N8N_BUILDER_IMAGE: `26.13.1-${'a'.repeat(40)}-dev`,
		N8N_DEBIAN_BUILDER_IMAGE: `26.13.1-debian-${'a'.repeat(40)}-dev`,
		PC_BUILDER_IMAGE: `26.13.1-${'a'.repeat(40)}-dev`,
	};

	it('finds no pin when all are on NODE_VERSION', () => {
		assert.deepEqual(nodeMismatch(bake(aligned)), { version: '26.13.1', lagging: [] });
	});

	it('lists the pins on another Node version', () => {
		const stopped = {
			...aligned,
			N8N_BUILDER_IMAGE: `26.13.0-${'b'.repeat(40)}-dev`,
			N8N_DEBIAN_BUILDER_IMAGE: `26.13.0-debian-${'b'.repeat(40)}-dev`,
			PC_BUILDER_IMAGE: `26.13.0-${'b'.repeat(40)}-dev`,
		};
		assert.deepEqual(nodeMismatch(bake(stopped)).lagging, [
			'N8N_BUILDER_IMAGE',
			'N8N_DEBIAN_BUILDER_IMAGE',
			'PC_BUILDER_IMAGE',
		]);
	});
});

describe('planAlerts for the Node pins', () => {
	const node = { version: '26.13.1', lagging: ['N8N_BUILDER_IMAGE'] };

	it('alerts when a Node pin stays on another version for 48 hours, then every 7 days', () => {
		const first = planAlerts([], {}, { now, node });
		const early = planAlerts([], first.state, { now: now + DAY, node });
		const late = planAlerts([], early.state, { now: now + WAIT_MS, node });
		const quiet = planAlerts([], late.state, { now: now + WAIT_MS + DAY, node });
		const repeat = planAlerts([], quiet.state, { now: now + WAIT_MS + REPEAT_MS, node });
		assert.deepEqual(first.alerts, []);
		assert.deepEqual(early.alerts, []);
		assert.match(
			late.alerts[0],
			/`NODE_VERSION` is `26\.13\.1`, but `N8N_BUILDER_IMAGE` still use another Node version after 2 days/,
		);
		assert.deepEqual(quiet.alerts, []);
		assert.equal(repeat.alerts.length, 1);
	});

	it('starts the count again when the pins are aligned', () => {
		const first = planAlerts([], {}, { now, node });
		const aligned = planAlerts([], first.state, {
			now: now + DAY,
			node: { version: '26.13.1', lagging: [] },
		});
		const again = planAlerts([], aligned.state, { now: now + WAIT_MS, node });
		assert.equal(aligned.state.nodeMismatchSince, undefined);
		assert.deepEqual(again.alerts, []);
	});

	it('skips the check when the Node pins could not be read', () => {
		assert.deepEqual(planAlerts([], {}, { now, node: [] }).alerts, []);
	});
});

describe('collectPullRequests', () => {
	it('reads the auto-merge decision from the branch, not from the PR body', async (t) => {
		process.env.GITHUB_REPOSITORY = 'n8n-io/n8n';
		t.after(() => delete process.env.GITHUB_REPOSITORY);
		t.mock.method(globalThis, 'fetch', async (url) => {
			const branch = /head=n8n-io:([^&]+)/.exec(String(url))?.[1];
			if (!branch) return Response.json({ check_runs: [], statuses: [] });
			const bodies = {
				'base-image-refresh/python': '**Ready for auto-merge: no.**',
				'base-image-refresh/review-python': '**Ready for auto-merge: yes.**',
			};
			if (!bodies[branch]) return Response.json([]);
			return Response.json([{ head: { ref: branch, sha: 'a' }, body: bodies[branch] }]);
		});
		const prs = await collectPullRequests();
		assert.deepEqual(
			prs.map(({ branch, ready }) => [branch, ready]),
			[
				['base-image-refresh/python', true],
				['base-image-refresh/review-python', false],
			],
		);
	});
});

describe('branchesOf', () => {
	it('gives the auto-merge branch and the review branch of a ready result', () => {
		assert.deepEqual(branchesOf({ group: 'node' }), [
			'base-image-refresh/node',
			'base-image-refresh/review-node',
		]);
	});
});

describe('planAlerts for a Python update', () => {
	const waiting = {
		source: 'PYTHON_VERSION',
		status: 'python-waiting',
		platforms: [],
		waiting: { version: '3.15.3', tags: ['python:3.15.3-slim-trixie'], security: false },
	};

	it('alerts after 3 days when a Python pin does not publish the new tag', () => {
		const first = planAlerts([waiting], {}, { now });
		const early = planAlerts([waiting], first.state, { now: now + 2 * DAY });
		const late = planAlerts([waiting], first.state, { now: now + NODE_WAIT_MS });
		assert.deepEqual(first.alerts, []);
		assert.deepEqual(early.alerts, []);
		assert.deepEqual(late.alerts, [
			'Python `3.15.3` waits for 3 days, because these tags are missing: `python:3.15.3-slim-trixie`. Check the tags, or update the Python pins by hand.',
		]);
	});

	it('alerts when the Python check fails for 2 runs, and keeps the start of the wait', () => {
		const failed = {
			source: 'PYTHON_VERSION',
			status: 'python-check-failed',
			platforms: [],
			error: 'unauthorized',
		};
		const first = planAlerts([waiting], {}, { now });
		const once = planAlerts([failed], first.state, { now: now + DAY });
		const twice = planAlerts([failed], once.state, { now: now + 2 * DAY });
		assert.deepEqual(once.alerts, []);
		assert.deepEqual(once.state.pythonWaiting, first.state.pythonWaiting);
		assert.deepEqual(twice.alerts, [
			'The refresh could not check for a Python update for 2 runs: unauthorized. It opens no Python PR until it can.',
		]);
	});

	it('does not repeat the waiting alert early after a run that could not check for a Python update', () => {
		const failed = {
			source: 'PYTHON_VERSION',
			status: 'python-check-failed',
			platforms: [],
			error: 'timeout',
		};
		const first = planAlerts([waiting], {}, { now });
		const late = planAlerts([waiting], first.state, { now: now + NODE_WAIT_MS });
		const gap = planAlerts([failed], late.state, { now: now + NODE_WAIT_MS + DAY });
		const after = planAlerts([waiting], gap.state, { now: now + NODE_WAIT_MS + 2 * DAY });
		assert.equal(late.alerts.length, 1);
		assert.deepEqual(after.alerts, []);
	});

	it('names the Python PR for a manual run that skipped the gate', () => {
		const skipped = result('PYTHON_IMAGE', 'ready', { gateSkipped: true, group: 'python' });
		const { alerts } = planAlerts([skipped], {}, { now, manual: true });
		assert.match(alerts[0], /The pin is in the Python PR\./);
	});

	it('sends no version-update alert for a Python pin that has no fix', () => {
		const { alerts } = planAlerts([result('PYTHON_IMAGE', 'no-upstream-fix')], {}, { now });
		assert.deepEqual(alerts, []);
	});
});

describe('planAlerts for the package upgrades', () => {
	const stale = withRemaining('ALPINE_IMAGE', 'no-upstream-fix', [
		finding('CVE-1', 'HIGH', 'busybox'),
		finding('CVE-2', 'HIGH', 'musl'),
	]);
	const old = {
		findings: {
			'ALPINE_IMAGE CVE-1 busybox': ago(STALE_MS),
			'ALPINE_IMAGE CVE-2 musl': ago(STALE_MS),
		},
	};

	it('sends no 7-day alert for a finding that the upgrades of the base cover', () => {
		const covered = new Map([['ALPINE_IMAGE', new Set(['busybox'])]]);
		const { alerts, state } = planAlerts([stale], old, { now, covered });
		assert.equal(alerts.length, 1);
		assert.match(
			alerts[0],
			/1 finding fixable for 7 days or more without a new digest: CVE-2 \(HIGH: musl\)\./,
		);
		// The count of the covered finding goes on, in case the upgrade stops.
		assert.equal(state.findings['ALPINE_IMAGE CVE-1 busybox'], ago(STALE_MS));
	});

	it('reads the covered packages from the bake file on master and from the open upgrades PR', async () => {
		const bake = (alpine, debian) =>
			`variable "ALPINE_UPGRADES" { default = "${alpine}" }\nvariable "DEBIAN_UPGRADES" { default = "${debian}" }\n`;
		const prs = [{ branch: 'base-image-refresh/upgrades', sha: 'c'.repeat(40) }];
		const asked = [];
		const covered = await upgradesCovered(bake('busybox>=1.38.0-r13', ''), prs, async (sha) => {
			asked.push(sha);
			return bake('ssl_client>=1.38.0-r13', 'libc6=2.41-12+deb13u7');
		});
		assert.deepEqual(asked, ['c'.repeat(40)]);
		assert.deepEqual([...covered.get('ALPINE_IMAGE')].sort(), ['busybox', 'ssl_client']);
		assert.deepEqual([...covered.get('DEBIAN_IMAGE')], ['libc6']);
		const none = await upgradesCovered(bake('', ''), [], async () => {
			throw new Error('no PR to read');
		});
		assert.equal(none.get('ALPINE_IMAGE').size, 0);
	});

	it('reads the covered packages of the runners from their own PR', async () => {
		const bake = (alpine, python) =>
			`variable "ALPINE_UPGRADES" { default = "${alpine}" }\nvariable "PYTHON_ALPINE_UPGRADES" {\n  default = "${python}"\n}\n`;
		const bakes = {
			base: bake('busybox>=1.38.0-r13', ''),
			runners: bake('', 'sqlite-libs>=3.54.1-r1'),
		};
		const prs = [
			{ branch: 'base-image-refresh/upgrades', sha: 'base' },
			{ branch: 'base-image-refresh/runners-upgrades', sha: 'runners' },
		];
		const covered = await upgradesCovered(bake('', 'zlib>=1.4-r0'), prs, async (sha) => bakes[sha]);
		assert.deepEqual([...covered.get('PYTHON_IMAGE')].sort(), ['sqlite-libs', 'zlib']);
		assert.deepEqual([...covered.get('ALPINE_IMAGE')], ['busybox']);
	});

	const upgradesBranches = ['base-image-refresh/upgrades', 'base-image-refresh/runners-upgrades'];
	for (const branch of upgradesBranches) {
		it(`alerts when the PR of ${branch} stays open for 48 hours`, () => {
			const pr = {
				number: 45006,
				url: 'https://github.com/n8n-io/n8n/pull/45006',
				branch,
				createdAt: ago(WAIT_MS),
				ready: true,
				failedChecks: [],
			};
			assert.deepEqual(planAlerts([], {}, { now, prs: [pr] }).alerts, [
				'<https://github.com/n8n-io/n8n/pull/45006|#45006> is open for 2 days without a merge.',
			]);
		});
	}
});

describe('planAlerts for a Node update that waits', () => {
	const waiting = (security = false) => ({
		source: 'NODE_VERSION',
		status: 'node-waiting',
		platforms: [],
		waiting: { version: '26.14.2', tags: ['node:26.14.2-alpine3.24'], security },
	});

	it('alerts after 3 days, then every 7 days', () => {
		const first = planAlerts([waiting()], {}, { now });
		const early = planAlerts([waiting()], first.state, { now: now + 2 * DAY });
		const late = planAlerts([waiting()], first.state, { now: now + NODE_WAIT_MS });
		const quiet = planAlerts([waiting()], late.state, { now: now + NODE_WAIT_MS + DAY });
		assert.deepEqual(first.alerts, []);
		assert.deepEqual(first.state.nodeWaiting, {
			version: '26.14.2',
			since: new Date(now).toISOString(),
		});
		assert.deepEqual(early.alerts, []);
		assert.deepEqual(late.alerts, [
			'Node `26.14.2` waits for 3 days, because these tags are missing: `node:26.14.2-alpine3.24`. Check the tags, or update the Node pins by hand.',
		]);
		assert.deepEqual(quiet.alerts, []);
	});

	it('alerts after 48 hours for a security release', () => {
		const first = planAlerts([waiting(true)], {}, { now });
		const late = planAlerts([waiting(true)], first.state, { now: now + WAIT_MS });
		assert.match(late.alerts[0], /^Node `26\.14\.2` \(security release\) waits for 2 days/);
	});

	it('keeps the start of the wait through a run that could not check for a Node update', () => {
		const failed = {
			source: 'NODE_VERSION',
			status: 'node-check-failed',
			platforms: [],
			error: 'timeout',
		};
		const first = planAlerts([waiting()], {}, { now });
		const gap = planAlerts([failed], first.state, { now: now + DAY });
		const late = planAlerts([waiting()], gap.state, { now: now + NODE_WAIT_MS });
		assert.deepEqual(gap.state.nodeWaiting, first.state.nodeWaiting);
		assert.match(late.alerts[0], /^Node `26\.14\.2` waits for 3 days/);
	});

	it('does not repeat the waiting alert early after a run that could not check for a Node update', () => {
		const failed = {
			source: 'NODE_VERSION',
			status: 'node-check-failed',
			platforms: [],
			error: 'timeout',
		};
		const first = planAlerts([waiting()], {}, { now });
		const late = planAlerts([waiting()], first.state, { now: now + NODE_WAIT_MS });
		const gap = planAlerts([failed], late.state, { now: now + NODE_WAIT_MS + DAY });
		const after = planAlerts([waiting()], gap.state, { now: now + NODE_WAIT_MS + 2 * DAY });
		assert.equal(late.alerts.length, 1);
		assert.deepEqual(after.alerts, []);
	});

	it('starts again for a new version, and forgets a version that no longer waits', () => {
		const first = planAlerts([waiting()], {}, { now });
		const other = { ...waiting(), waiting: { ...waiting().waiting, version: '26.14.3' } };
		const next = planAlerts([other], first.state, { now: now + NODE_WAIT_MS });
		const done = planAlerts([], first.state, { now: now + NODE_WAIT_MS });
		assert.deepEqual(next.alerts, []);
		assert.equal(next.state.nodeWaiting.version, '26.14.3');
		assert.equal(done.state.nodeWaiting, undefined);
	});
});

describe('planAlerts for the refresh PRs and the chains', () => {
	const pr = (branch, extra = {}) => ({
		number: 45000,
		url: 'https://github.com/n8n-io/n8n/pull/45000',
		branch,
		createdAt: ago(DAY),
		ready: branch !== 'base-image-refresh/review',
		failedChecks: [],
		...extra,
	});

	it('alerts on a refresh PR with failed checks, then again after 7 days', () => {
		const prs = [
			pr('base-image-refresh/daily', { createdAt: ago(0), failedChecks: ['Build: Docker'] }),
		];
		const first = planAlerts([], {}, { now, prs });
		const quiet = planAlerts([], first.state, { now: now + DAY, prs });
		const repeat = planAlerts([], first.state, { now: now + REPEAT_MS, prs });
		assert.deepEqual(first.alerts, [
			'<https://github.com/n8n-io/n8n/pull/45000|#45000> has failed checks: Build: Docker.',
		]);
		assert.deepEqual(quiet.alerts, []);
		// After 7 days, the daily PR also stays open for more than 48 hours.
		assert.deepEqual(repeat.alerts, [
			'<https://github.com/n8n-io/n8n/pull/45000|#45000> has failed checks: Build: Docker.',
			'<https://github.com/n8n-io/n8n/pull/45000|#45000> is open for 7 days without a merge.',
		]);
	});

	it('alerts at once on a PR that needs a review, because auto-merge does not take it', () => {
		const prs = [pr('base-image-refresh/review-python', { createdAt: ago(0), ready: false })];
		const { alerts, state } = planAlerts([], {}, { now, prs });
		assert.deepEqual(alerts, [
			'<https://github.com/n8n-io/n8n/pull/45000|#45000> waits for a review.',
		]);
		assert.deepEqual(planAlerts([], state, { now: now + DAY, prs }).alerts, []);
	});

	it('alerts when the daily, the review, the Node or the rebuild PR stays open for 48 hours', () => {
		const old = { createdAt: ago(WAIT_MS + DAY) };
		const young = planAlerts([], {}, { now, prs: [pr('base-image-refresh/daily')] });
		const review = planAlerts([], {}, { now, prs: [pr('base-image-refresh/review', old)] });
		const daily = planAlerts([], {}, { now, prs: [pr('base-image-refresh/daily', old)] });
		const node = planAlerts([], {}, { now, prs: [pr('base-image-refresh/node', old)] });
		const held = planAlerts(
			[],
			{},
			{
				now,
				prs: [pr('base-image-refresh/review-node', { ...old, ready: false })],
			},
		);
		const rebuild = planAlerts([], {}, { now, prs: [pr('base-image-refresh/rebuild', old)] });
		const chain = planAlerts(
			[],
			{},
			{
				now,
				prs: [pr('base-image-refresh/chain-build-base-image', old)],
			},
		);
		assert.deepEqual(young.alerts, []);
		assert.match(review.alerts[0], /#45000> waits for a review\. It is open for 3 days\./);
		assert.match(daily.alerts[0], /#45000> is open for 3 days without a merge\./);
		assert.match(node.alerts[0], /#45000> is open for 3 days without a merge\./);
		assert.match(held.alerts[0], /#45000> waits for a review\. It is open for 3 days\./);
		assert.match(rebuild.alerts[0], /#45000> is open for 3 days without a merge\./);
		assert.deepEqual(chain.alerts, []);
		assert.deepEqual(chain.state.lastAlert, {});
	});

	it('alerts when a chain stops for 48 hours after the publish', () => {
		const chain = (publishedAt, lagging) => ({
			workflow: 'build-base-image.yml',
			sha: 'f'.repeat(40),
			runUrl: 'https://github.com/n8n-io/n8n/actions/runs/4',
			publishedAt,
			lagging,
		});
		const early = planAlerts([], {}, { now, chains: [chain(ago(DAY), ['RUNTIME_IMAGE'])] });
		const pinned = planAlerts([], {}, { now, chains: [chain(ago(WAIT_MS), [])] });
		const stopped = planAlerts(
			[],
			{},
			{
				now,
				chains: [chain(ago(WAIT_MS), ['RUNTIME_IMAGE', 'DEBIAN_RUNTIME_IMAGE'])],
			},
		);
		assert.deepEqual(early.alerts, []);
		assert.deepEqual(pinned.alerts, []);
		assert.equal(
			stopped.alerts[0],
			'The chain stopped: `build-base-image.yml` published `fffffff` more than 48 hours ago (<https://github.com/n8n-io/n8n/actions/runs/4|run>), but `RUNTIME_IMAGE`, `DEBIAN_RUNTIME_IMAGE` still pin older images.',
		);
	});
});

const mergedPr = (extra = {}) => ({
	number: 48888,
	url: 'https://github.com/n8n-io/n8n/pull/48888',
	title: 'build: Update Python to 3.15.3',
	mergedAt: ago(60 * 60 * 1000),
	labels: ['Backport to v2', 'Backport to Beta'],
	noBackport: false,
	backports: [],
	...extra,
});
const copy = (number, branch, extra = {}) => ({
	number,
	url: `https://github.com/n8n-io/n8n/pull/${number}`,
	branch,
	state: 'open',
	draft: false,
	createdAt: ago(60 * 60 * 1000),
	failedChecks: [],
	...extra,
});
const source = '<https://github.com/n8n-io/n8n/pull/48888|#48888>';

describe('planAlerts for the backports', () => {
	const alertsOf = (pr, state = {}, at = now) =>
		planAlerts([], state, { now: at, merged: { prs: [pr] } }).alerts;

	it('alerts at once on a backport with conflicts, then again after 7 days', () => {
		const pr = mergedPr({ labels: [], backports: [copy(49000, '2.x', { draft: true })] });
		const first = planAlerts([], {}, { now, merged: { prs: [pr] } });
		const conflict = `<https://github.com/n8n-io/n8n/pull/49000|#49000>, the backport of ${source} to \`2.x\`, has conflicts. Resolve them and merge the PR, or close it.`;
		assert.deepEqual(first.alerts, [conflict]);
		assert.deepEqual(alertsOf(pr, first.state, now + DAY), []);
		assert.deepEqual(alertsOf(pr, first.state, now + REPEAT_MS), [conflict]);
	});

	it('does not repeat an alert early after a run that could not read the merged PRs', () => {
		const conflict = mergedPr({ labels: [], backports: [copy(49000, '2.x', { draft: true })] });
		const unlabelled = mergedPr({ number: 48861, labels: [], noBackport: true });
		const merged = { prs: [conflict, unlabelled] };
		const first = planAlerts([], {}, { now, merged });
		assert.equal(first.alerts.length, 2);
		// A failed lookup gives an empty list (see collect).
		const failed = planAlerts([], first.state, { now: now + DAY, merged: [] });
		assert.deepEqual(planAlerts([], failed.state, { now: now + 2 * DAY, merged }).alerts, []);
	});

	it('alerts at once on a backport with failed checks', () => {
		const backports = [copy(49001, 'release-candidate/3.7.x', { failedChecks: ['E2E'] })];
		assert.deepEqual(alertsOf(mergedPr({ labels: [], backports })), [
			`<https://github.com/n8n-io/n8n/pull/49001|#49001>, the backport of ${source} to \`3.7.x\`, has failed checks: E2E.`,
		]);
	});

	it('alerts on a backport that is open for 48 hours, and not before', () => {
		const pr = (createdAt) =>
			mergedPr({ labels: [], backports: [copy(49000, '2.x', { createdAt })] });
		assert.deepEqual(alertsOf(pr(ago(DAY))), []);
		assert.deepEqual(alertsOf(pr(ago(WAIT_MS))), [
			`<https://github.com/n8n-io/n8n/pull/49000|#49000>, the backport of ${source} to \`2.x\`, is open for 2 days without a merge.`,
		]);
	});

	it('alerts when a label has no backport PR 48 hours after the merge', () => {
		const pr = (mergedAt) =>
			mergedPr({ mergedAt, backports: [copy(49000, '2.x', { state: 'merged' })] });
		assert.deepEqual(alertsOf(pr(ago(DAY))), []);
		assert.deepEqual(alertsOf(pr(ago(WAIT_MS))), [
			`${source} has 2 backport labels, but 1 backport PR. Beta and Stable share one PR while they are the same release. Otherwise, run "Util: Backport pull request changes" for it.`,
		]);
		// The lookup of the closed backports covers only 14 days.
		assert.deepEqual(alertsOf(pr(ago(15 * DAY))), []);
	});

	it('alerts on a merged PR that got no backport labels because a Dockerfile changed', () => {
		assert.deepEqual(alertsOf(mergedPr({ labels: [], noBackport: true })), [
			`${source} merged without backport labels, because a Dockerfile changed. A person decides how the release branches get these images.`,
		]);
	});
});

describe('planAlerts for the merged PRs', () => {
	it('lists each PR that merged since the last run one time, with the state of its backports', () => {
		const pr = mergedPr({
			backports: [
				copy(49000, '2.x', { state: 'merged' }),
				copy(48999, 'release-candidate/3.8.x'),
				copy(49001, 'release-candidate/3.7.x', { state: 'closed' }),
			],
		});
		const old = mergedPr({ number: 1, mergedAt: ago(3 * DAY), labels: [] });
		const first = planAlerts([], { lastRun: ago(DAY) }, { now, merged: { prs: [pr, old] } });
		assert.deepEqual(first.news, [
			`${source} build: Update Python to 3.15.3. Backports: \`2.x\` merged (<https://github.com/n8n-io/n8n/pull/49000|#49000>), \`3.8.x\` open (<https://github.com/n8n-io/n8n/pull/48999|#48999>), \`3.7.x\` closed (<https://github.com/n8n-io/n8n/pull/49001|#49001>).`,
		]);
		const second = planAlerts([], first.state, { now: now + DAY, merged: { prs: [pr, old] } });
		assert.deepEqual(second.news, []);
	});

	it('tells when a PR has no backport', () => {
		const news = (pr) => planAlerts([], {}, { now, merged: { prs: [pr] } }).news;
		assert.match(news(mergedPr({ labels: [] }))[0], /3\.15\.3\. No backport labels\.$/);
		assert.match(news(mergedPr())[0], /3\.15\.3\. No backport PR yet\.$/);
	});

	it('lists a PR in the next run when this run could not read the merged PRs', () => {
		// A failed lookup gives an empty list (see collect).
		const failed = planAlerts([], { lastRun: ago(DAY) }, { now, merged: [] });
		const next = planAlerts([], failed.state, { now: now + DAY, merged: { prs: [mergedPr()] } });
		assert.equal(next.news.length, 1);
	});
});

describe('joinBackports', () => {
	const pull = (number, mergedAt, extra = {}) => ({
		number,
		html_url: `https://github.com/n8n-io/n8n/pull/${number}`,
		title: 'build: Update Python to 3.15.3',
		merged_at: mergedAt,
		labels: [{ name: 'Backport to v2' }, { name: 'cla-signed' }],
		body: '',
		...extra,
	});
	const issue = (number, of, branch, extra = {}) => ({
		number,
		html_url: `https://github.com/n8n-io/n8n/pull/${number}`,
		state: 'open',
		draft: false,
		created_at: ago(DAY),
		pull_request: { merged_at: null },
		body: `# Description\nBackport of #${of} to \`${branch}\`.\n\n# Original description\nBackport of #1 to \`9.x\`.`,
		...extra,
	});

	it('gives each merged refresh PR its backports', () => {
		const [pr, ...rest] = joinBackports(
			[pull(48888, ago(DAY)), pull(48000, null)],
			[
				issue(49000, 48888, '2.x', { state: 'closed', pull_request: { merged_at: ago(0) } }),
				issue(49001, 48888, 'release-candidate/3.7.x', { state: 'closed' }),
				issue(49004, 48626, '2.x'),
			],
			now,
		);
		assert.deepEqual(rest, []);
		assert.deepEqual(pr.labels, ['Backport to v2']);
		assert.deepEqual(
			pr.backports.map(({ number, branch, state }) => [number, branch, state]),
			[
				[49000, '2.x', 'merged'],
				[49001, 'release-candidate/3.7.x', 'closed'],
			],
		);
	});

	it('keeps an old PR only while a backport of it is open', () => {
		const old = ago(30 * DAY);
		const prs = joinBackports(
			[pull(46903, old), pull(46877, old)],
			[
				issue(46920, 46903, '2.x', { draft: true }),
				issue(46900, 46877, '2.x', { state: 'closed' }),
			],
			now,
		);
		assert.deepEqual(
			prs.map(({ number }) => number),
			[46903],
		);
	});

	it('reads from the body that a PR got no backport labels', () => {
		const body = 'Intro\n\n**Backport labels: no.** The Dockerfile changed.\n';
		// The oldest merge comes first.
		const prs = joinBackports([pull(1, ago(DAY), { body }), pull(2, ago(2 * DAY))], [], now);
		assert.deepEqual(
			prs.map(({ number, noBackport }) => [number, noBackport]),
			[
				[2, false],
				[1, true],
			],
		);
	});
});

describe('chainsOf', () => {
	it('makes one chain for each publish run, so each base names the run that published it', () => {
		const run = (char) => ({
			head_sha: char.repeat(40),
			html_url: `https://github.com/n8n-io/n8n/actions/runs/${char}`,
			updated_at: `2026-11-2${char === 'a' ? 1 : 2}T00:00:00Z`,
		});
		const chains = chainsOf('build-base-image.yml', [
			{ source: 'RUNTIME_IMAGE', run: run('a') },
			{ source: 'DEBIAN_RUNTIME_IMAGE', run: run('b') },
		]);
		assert.deepEqual(chains, [
			{
				workflow: 'build-base-image.yml',
				sha: 'a'.repeat(40),
				runUrl: 'https://github.com/n8n-io/n8n/actions/runs/a',
				publishedAt: '2026-11-21T00:00:00Z',
				lagging: ['RUNTIME_IMAGE'],
			},
			{
				workflow: 'build-base-image.yml',
				sha: 'b'.repeat(40),
				runUrl: 'https://github.com/n8n-io/n8n/actions/runs/b',
				publishedAt: '2026-11-22T00:00:00Z',
				lagging: ['DEBIAN_RUNTIME_IMAGE'],
			},
		]);
	});

	it('keeps the pins of one run in one chain', () => {
		const run = { head_sha: 'a'.repeat(40), html_url: 'u', updated_at: 't' };
		const chains = chainsOf('build-base-image.yml', [
			{ source: 'RUNTIME_IMAGE', run },
			{ source: 'DEBIAN_RUNTIME_IMAGE', run },
		]);
		assert.deepEqual(
			chains.map((chain) => chain.lagging),
			[['RUNTIME_IMAGE', 'DEBIAN_RUNTIME_IMAGE']],
		);
	});
});

describe('renderAlerts', () => {
	it('links the run and lists each alert', () => {
		const text = renderAlerts(['`ALPINE_IMAGE`: one.', '`DEBIAN_IMAGE`: two.'], {
			runUrl: 'https://github.com/n8n-io/n8n/actions/runs/3',
		});
		assert.equal(
			text,
			[
				'*Base image refresh needs a person* (<https://github.com/n8n-io/n8n/actions/runs/3|run>)',
				'• `ALPINE_IMAGE`: one.',
				'• `DEBIAN_IMAGE`: two.',
			].join('\n'),
		);
	});

	it('puts the merged PRs in their own section, also without an alert', () => {
		const options = { runUrl: 'https://x/1', news: ['#1 merged.'] };
		const merged =
			'*Base image refresh: merged since the last run* (<https://x/1|run>)\n• #1 merged.';
		assert.equal(renderAlerts([], options), merged);
		assert.equal(
			renderAlerts(['Look.'], options),
			`*Base image refresh needs a person* (<https://x/1|run>)\n• Look.\n\n${merged}`,
		);
	});
});

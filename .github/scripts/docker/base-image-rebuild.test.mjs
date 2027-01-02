import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readPin } from './base-image-candidates.mjs';
import {
	RETRY_MS,
	TARGETS,
	lastPullRequest,
	planTarget,
	rebuildFindings,
	renderBody,
	sourceKeys,
} from './base-image-rebuild.mjs';

const DAY = 24 * 60 * 60 * 1000;
const now = Date.parse('2026-11-25T02:00:00Z');
const ago = (ms) => new Date(now - ms).toISOString();
const digest = (char) => `sha256:${char.repeat(64)}`;
const sha = 'e'.repeat(40);
const hcl = readFileSync(new URL('../../../docker/docker-bake.hcl', import.meta.url), 'utf8');
const base = TARGETS.find((spec) => spec.target === 'base');
const buildInputs = hcl.split('target "')[0];
const pin = readPin(hcl, 'RUNTIME_IMAGE');
const alpinePin = readPin(hcl, 'ALPINE_IMAGE');
const pinnedBase = `${pin.repository}@${pin.digest}`;
const rebuiltBase = `n8nio/base@${digest('b')}`;

const finding = (id, pkg, fixed = '1.1-r0') => ({
	id,
	pkg,
	severity: 'HIGH',
	installed: '1.0-r0',
	fixed,
});
const openssh = finding('CVE-1', 'openssh-client-common', '10.3_p1-r2');
const tiff = finding('CVE-2', 'tiff', '4.7.2-r0');
const musl = finding('CVE-3', 'musl');

const upstream = (status = 'no-upstream-fix', remaining = [musl], source = 'ALPINE_IMAGE') => ({
	source,
	status,
	pinned: readPin(hcl, source).ref,
	platforms: ['linux/amd64', 'linux/arm64'].map((platform) => ({
		platform,
		removed: [],
		added: [],
		addedPackages: [],
		remaining,
	})),
});

/** Fake lookups: each scan returns the findings of its ref, for all platforms or by platform. */
const fakes = (overrides = {}) => {
	const calls = { available: [], distros: [] };
	const scans = {
		[pinnedBase]: [openssh, tiff, musl],
		[rebuiltBase]: [musl],
		...overrides.scans,
	};
	return {
		calls,
		deps: {
			scan: (ref, platform, distro) => {
				calls.distros.push(distro);
				const found = scans[ref];
				return { findings: Array.isArray(found) ? found : found[platform], packages: [] };
			},
			available: (distro, ref, platform, findings) => {
				calls.available.push({ distro, ref, platform, pkgs: findings.map((f) => f.pkg) });
				const fixed = overrides.available ?? new Set(['openssh-client-common']);
				return typeof fixed === 'function' ? fixed(platform) : fixed;
			},
			findRun: async () => overrides.run ?? null,
			bakeFileAt: async () => overrides.bake ?? buildInputs,
			resolve: () => ('digest' in overrides ? overrides.digest : digest('b')),
			lastPullRequest: async () => overrides.pr ?? null,
		},
	};
};

const plan = (
	deps,
	{ entry, tried, results = [upstream()], skipGate = false, at = now, spec = base, gateHours } = {},
) => planTarget(spec, { hcl, results, entry, tried, now: at, skipGate, gateHours, deps });

describe('lastPullRequest', () => {
	const answer = (t, pulls) => {
		process.env.GITHUB_REPOSITORY = 'n8n-io/n8n';
		t.after(() => delete process.env.GITHUB_REPOSITORY);
		t.mock.method(globalThis, 'fetch', async (url) => {
			const branch = /head=n8n-io:([^&]+)/.exec(String(url))[1];
			return Response.json(pulls[branch] ?? []);
		});
	};

	it('gives the newest PR of the auto-merge branch and the review branch', async (t) => {
		answer(t, {
			'base-image-refresh/rebuild': [
				{ state: 'closed', merged_at: ago(3 * DAY), created_at: ago(4 * DAY) },
			],
			'base-image-refresh/review-rebuild': [
				{ state: 'closed', merged_at: null, created_at: ago(DAY) },
			],
		});
		assert.deepEqual(await lastPullRequest(), {
			closed: true,
			merged: false,
			createdAt: ago(DAY),
		});
	});

	it('gives null when no branch had a PR', async (t) => {
		answer(t, {});
		assert.equal(await lastPullRequest(), null);
	});
});

describe('TARGETS', () => {
	it('rebuilds only the Alpine base: the Debian base gets its fixes from the snapshot', () => {
		assert.deepEqual(
			TARGETS.map((spec) => spec.target),
			['base'],
		);
	});
});

describe('sourceKeys', () => {
	it('gives the findings of the pinned OS image, not those of the newest digest', () => {
		const keys = sourceKeys({
			removed: [finding('CVE-1', 'a')],
			added: [finding('CVE-2', 'b')],
			remaining: [finding('CVE-2', 'b'), finding('CVE-3', 'c')],
		});
		assert.deepEqual([...keys].sort(), ['CVE-1 a', 'CVE-3 c']);
	});
});

describe('rebuildFindings', () => {
	it('keeps the findings that the upstream image does not have, with their platforms', () => {
		const findings = rebuildFindings(
			[
				{ platform: 'linux/amd64', base: { findings: [openssh, musl] } },
				{ platform: 'linux/arm64', base: { findings: [openssh, tiff, musl] } },
			],
			upstream(),
		);
		assert.deepEqual(
			findings.map((f) => `${f.id} ${f.platforms.join('+')}`),
			['CVE-1 linux/amd64+linux/arm64', 'CVE-2 linux/arm64'],
		);
	});
});

describe('planTarget: find a rebuild', () => {
	it('dispatches a rebuild when the OS repository has a fix for a package that the base installs', async () => {
		const { deps, calls } = fakes();
		const result = await plan(deps);
		assert.equal(result.dispatch, true);
		assert.deepEqual(result.entry.keys, ['CVE-1 openssh-client-common']);
		assert.equal(result.entry.pinned, pin.ref);
		assert.equal(result.entry.dispatchedAt, ago(0));
		// The package manager of the pinned OS image checks only the findings of the base packages.
		assert.deepEqual(calls.available[0], {
			distro: 'alpine',
			ref: alpinePin.ref,
			platform: 'linux/amd64',
			pkgs: ['openssh-client-common', 'tiff'],
		});
		assert.deepEqual(
			calls.available.map((call) => call.platform),
			['linux/amd64', 'linux/arm64'],
		);
		assert.ok(calls.distros.length > 0);
		for (const distro of calls.distros) assert.match(distro, /^alpine\/\d+\.\d+$/);
	});

	it('rebuilds for a finding that only one platform has a fix for', async () => {
		const { deps, calls } = fakes({
			scans: { [pinnedBase]: { 'linux/amd64': [musl], 'linux/arm64': [openssh, musl] } },
			available: (platform) =>
				platform === 'linux/arm64' ? new Set(['openssh-client-common']) : new Set(),
		});
		const result = await plan(deps);
		assert.equal(result.dispatch, true);
		assert.deepEqual(result.entry.findings[0].platforms, ['linux/arm64']);
		assert.deepEqual(
			calls.available.map((call) => `${call.platform}: ${call.pkgs.join(',')}`),
			['linux/amd64: ', 'linux/arm64: openssh-client-common'],
		);
	});

	it('does not rebuild when the OS repository has no fix yet', async () => {
		const { deps } = fakes({ available: new Set() });
		const result = await plan(deps);
		assert.equal(result.dispatch, undefined);
		assert.equal(result.entry, undefined);
		assert.match(result.note, /no fix yet/);
	});

	it('waits for the Alpine pin when a rebuild cannot update zlib', async () => {
		const zlib = finding('CVE-4', 'zlib');
		const { deps } = fakes({ scans: { [pinnedBase]: [zlib] }, available: new Set(['zlib']) });
		const results = [upstream('no-upstream-fix', [zlib])];
		const result = await plan(deps, { results });
		assert.equal(result.dispatch, undefined);
		assert.equal(result.entry, undefined);
	});

	it('does not rebuild when each finding comes from the upstream image', async () => {
		const { deps, calls } = fakes({ scans: { [pinnedBase]: [musl] } });
		const result = await plan(deps);
		assert.equal(result.dispatch, undefined);
		assert.equal(calls.available.length, 0);
	});

	it('leaves the base to a refresh PR of the OS pin', async () => {
		for (const status of ['ready', 'in-72h-gate']) {
			const { deps, calls } = fakes();
			const result = await plan(deps, { results: [upstream(status)] });
			assert.equal(result.dispatch, undefined);
			assert.equal(calls.available.length, 0);
		}
	});

	it('leaves both bases to a pending Node refresh even when the OS pins are current', async () => {
		for (const status of ['ready', 'in-72h-gate']) {
			const { deps } = fakes();
			const results = [
				upstream(),
				{ source: 'BUILDER_IMAGE', status, nodePatch: { to: '26.16.0' } },
			];
			const result = await plan(deps, { results });
			assert.equal(result.dispatch, undefined);
			assert.match(result.note, /Node/);
		}
	});

	it('waits for the Node chain even when the OS pin did not change', async () => {
		const bake = buildInputs.replace(
			/^variable "NODE_VERSION" .*$/m,
			'variable "NODE_VERSION" { default = "26.1.0" }',
		);
		const { deps } = fakes({ bake });
		const result = await plan(deps);
		assert.equal(result.dispatch, undefined);
		assert.match(result.note, /chain PR is due/);
	});

	it('waits for the chain PR when the base is not built from the OS pin', async () => {
		const older = buildInputs.replace(alpinePin.digest, digest('0'));
		const { deps } = fakes({ bake: older });
		const result = await plan(deps);
		assert.equal(result.dispatch, undefined);
		assert.match(result.note, /chain PR is due/);
	});

	it('does not rebuild for the same findings within 7 days', async () => {
		const keys = ['CVE-1 openssh-client-common'];
		const { deps } = fakes();
		const recent = await plan(deps, { tried: { keys, at: ago(RETRY_MS - DAY) } });
		const old = await plan(deps, { tried: { keys, at: ago(RETRY_MS) } });
		const other = await plan(deps, { tried: { keys: ['CVE-9 x'], at: ago(DAY) } });
		assert.equal(recent.dispatch, undefined);
		assert.equal(old.dispatch, true);
		assert.equal(other.dispatch, true);
	});
});

describe('planTarget: follow a rebuild', () => {
	const pending = (extra = {}) => ({
		pinned: pin.ref,
		keys: ['CVE-1 openssh-client-common'],
		dispatchedAt: ago(DAY),
		runId: 7,
		...extra,
	});
	const run = (extra = {}) => ({
		id: 7,
		status: 'completed',
		conclusion: 'success',
		head_sha: sha,
		html_url: 'https://github.com/n8n-io/n8n/actions/runs/7',
		updated_at: ago(DAY - 60_000),
		...extra,
	});

	it('waits while the rebuild runs', async () => {
		const { deps } = fakes({ run: run({ status: 'in_progress', conclusion: null }) });
		const result = await plan(deps, { entry: pending() });
		assert.equal(result.entry.built, undefined);
		assert.deepEqual(result.events, []);
	});

	it('alerts and waits 7 days when the rebuild fails', async () => {
		const { deps } = fakes({ run: run({ conclusion: 'failure' }) });
		const result = await plan(deps, { entry: pending() });
		assert.equal(result.entry, undefined);
		assert.deepEqual(result.tried, { keys: ['CVE-1 openssh-client-common'], at: ago(0) });
		assert.match(
			result.events[0],
			/^`base`: the rebuild of `n8nio\/base` failed \(<https:.*\|run>\)\./,
		);
	});

	it('alerts when no rebuild run started after a day', async () => {
		const { deps } = fakes();
		const result = await plan(deps, { entry: pending({ runId: null }) });
		assert.match(result.events[0], /did not start/);
	});

	it('alerts when the rebuild published no image', async () => {
		const { deps } = fakes({ run: run(), digest: null });
		const result = await plan(deps, { entry: pending() });
		assert.match(result.events[0], /published no `n8nio\/base:[0-9.]+-e{40}`/);
	});

	it('alerts when the rebuilt base removes no finding', async () => {
		const { deps } = fakes({ run: run(), scans: { [rebuiltBase]: [openssh, tiff, musl] } });
		const result = await plan(deps, { entry: pending() });
		assert.match(result.events[0], /did not reduce the findings/);
		assert.equal(result.entry, undefined);
	});

	it('alerts when the rebuilt base adds more findings than it removes', async () => {
		const added = [finding('CVE-4', 'libpng'), finding('CVE-5', 'freetype')];
		const { deps } = fakes({ run: run(), scans: { [rebuiltBase]: [tiff, musl, ...added] } });
		const result = await plan(deps, { entry: pending() });
		assert.match(result.events[0], /did not reduce the findings/);
		assert.equal(result.change, undefined);
	});

	it('scans each base with the Alpine of the OS pin at the commit that built it', async () => {
		const { deps, calls } = fakes({ run: run() });
		// The pinned base was built before ALPINE_IMAGE moved to a newer Alpine.
		const builtFrom = /-([0-9a-f]{40})@/.exec(pin.ref)[1];
		const older = buildInputs.replace(alpinePin.ref, `alpine:3.1.0@${digest('0')}`);
		deps.bakeFileAt = async (ref) => (ref === builtFrom ? older : buildInputs);
		await plan(deps, { entry: pending() });
		const current = `alpine/${alpinePin.tag.split('.').slice(0, 2).join('.')}`;
		assert.deepEqual(new Set(calls.distros), new Set(['alpine/3.1', current]));
	});

	it('keeps the rebuilt base in the 24-hour gate, then pins it', async () => {
		const { deps } = fakes({ run: run() });
		const first = await plan(deps, { entry: pending() });
		assert.match(first.entry.built.ref, new RegExp(`^n8nio/base:[0-9.]+-${sha}@${digest('b')}$`));
		assert.equal(first.change, undefined);
		const at = Date.parse(first.entry.built.publishedAt) + DAY;
		const later = await plan(deps, { entry: first.entry, at });
		assert.equal(later.change.source, 'RUNTIME_IMAGE');
		assert.equal(later.change.pinned, pin.ref);
		assert.equal(later.change.newest, first.entry.built.ref);
		assert.equal(later.change.gateSkipped, false);
	});

	it('applies the hours of the rebuild gate that the workflow sets', async () => {
		const { deps } = fakes({ run: run() });
		const first = await plan(deps, { entry: pending(), gateHours: 48 });
		const publishedAt = Date.parse(first.entry.built.publishedAt);
		const held = await plan(deps, { entry: first.entry, at: publishedAt + DAY, gateHours: 48 });
		assert.equal(held.change, undefined);
		assert.equal(held.note, 'the rebuilt base is in the 48-hour gate');
		const later = await plan(deps, {
			entry: first.entry,
			at: publishedAt + 2 * DAY,
			gateHours: 48,
		});
		assert.equal(later.change.gateHours, 48);
		assert.equal(later.change.gateSkipped, false);
		// A gate of 0 hours pins the rebuilt base in the same run.
		const off = await plan(deps, { entry: pending(), gateHours: 0 });
		assert.equal(off.change.gateSkipped, false);
	});

	it('lets a manual run skip the 24-hour gate', async () => {
		const { deps } = fakes({ run: run() });
		const result = await plan(deps, { entry: pending(), skipGate: true });
		assert.equal(result.change.gateSkipped, true);
	});

	it('stops when a person closed the rebuild PR', async () => {
		const built = { ref: `n8nio/base:x@${digest('b')}`, publishedAt: ago(2 * DAY), platforms: [] };
		const { deps } = fakes({ pr: { closed: true, merged: false, createdAt: ago(DAY) } });
		const result = await plan(deps, { entry: pending({ built }) });
		assert.equal(result.entry, undefined);
		assert.equal(result.change, undefined);
		assert.deepEqual(result.tried.keys, ['CVE-1 openssh-client-common']);
	});

	it('ends when the pin changes', async () => {
		const { deps } = fakes();
		const result = await plan(deps, { entry: pending({ pinned: 'n8nio/base:old@sha256:0' }) });
		assert.equal(result.entry, undefined);
		assert.equal(result.dispatch, undefined);
	});
});

describe('renderBody', () => {
	it('lists the removed findings of each pin', () => {
		const body = renderBody(
			[
				{
					source: 'RUNTIME_IMAGE',
					pinned: 'n8nio/base:26.13.0-a@sha256:1',
					newest: 'n8nio/base:26.13.0-b@sha256:2',
					publishedAt: '2026-11-24T02:30:00Z',
					runUrl: 'https://github.com/n8n-io/n8n/actions/runs/7',
					gateSkipped: false,
					platforms: [{ platform: 'linux/amd64', removed: [openssh], addedPackages: ['libfido2'] }],
				},
			],
			{ runUrl: 'https://github.com/n8n-io/n8n/actions/runs/8' },
		);
		assert.match(body, /### `RUNTIME_IMAGE`/);
		assert.match(
			body,
			/\| CVE-1 \| HIGH \| openssh-client-common \| 1\.0-r0 \| 10\.3_p1-r2 \| linux\/amd64 \|/,
		);
		assert.doesNotMatch(body, /skipped the 24-hour gate/);
		assert.match(body, /\*\*Ready for auto-merge: yes\.\*\*/);
		assert.match(body, /New packages: `libfido2`\./);
	});

	it('tells why the PR gets no backport labels', () => {
		const pins = [
			{
				source: 'RUNTIME_IMAGE',
				pinned: 'n8nio/base:26.13.0-a@sha256:1',
				newest: 'n8nio/base:26.13.0-b@sha256:2',
				publishedAt: '2026-11-24T02:30:00Z',
				runUrl: 'https://github.com/n8n-io/n8n/actions/runs/7',
				gateSkipped: false,
				platforms: [{ platform: 'linux/amd64', removed: [openssh] }],
			},
		];
		const runUrl = 'https://github.com/n8n-io/n8n/actions/runs/8';
		assert.match(
			renderBody(pins, { runUrl, otherBuild: ['RUNTIME_IMAGE'] }),
			/^\*\*Backport labels: no\.\*\* The Dockerfile of `RUNTIME_IMAGE` changed/m,
		);
		assert.doesNotMatch(renderBody(pins, { runUrl }), /Backport labels/);
	});

	it('lists the findings that the rebuilt base adds', () => {
		const body = renderBody(
			[
				{
					source: 'RUNTIME_IMAGE',
					pinned: 'n8nio/base:26.13.0-a@sha256:1',
					newest: 'n8nio/base:26.13.0-b@sha256:2',
					publishedAt: '2026-11-24T02:30:00Z',
					runUrl: 'https://github.com/n8n-io/n8n/actions/runs/7',
					gateSkipped: false,
					platforms: [{ platform: 'linux/amd64', removed: [openssh, tiff], added: [musl] }],
				},
			],
			{ runUrl: 'https://github.com/n8n-io/n8n/actions/runs/8' },
		);
		const addedAt = body.indexOf('Added findings:');
		assert.ok(addedAt > body.indexOf('Removed findings:'));
		assert.match(
			body.slice(addedAt),
			/\| CVE-3 \| HIGH \| musl \| 1\.0-r0 \| 1\.1-r0 \| linux\/amd64 \|/,
		);
	});

	it('makes the PR not ready for auto-merge when a rebuilt image skipped the gate', () => {
		const change = (source, gateSkipped) => ({
			source,
			pinned: `n8nio/base:26.13.0-a@sha256:${source}1`,
			newest: `n8nio/base:26.13.0-b@sha256:${source}2`,
			publishedAt: '2026-11-24T02:30:00Z',
			runUrl: 'https://github.com/n8n-io/n8n/actions/runs/7',
			gateSkipped,
			platforms: [{ platform: 'linux/amd64', removed: [openssh] }],
		});
		const body = renderBody(
			[change('RUNTIME_IMAGE', false), change('DEBIAN_RUNTIME_IMAGE', true)],
			{
				runUrl: 'https://github.com/n8n-io/n8n/actions/runs/8',
			},
		);
		assert.match(
			body,
			/\*\*Ready for auto-merge: no\.\*\* .* Reasons: a manual run skipped the 24-hour gate\./,
		);
		const longer = renderBody([{ ...change('RUNTIME_IMAGE', true), gateHours: 48 }], {
			runUrl: 'https://github.com/n8n-io/n8n/actions/runs/8',
		});
		assert.match(longer, /Reasons: a manual run skipped the 48-hour gate\./);
		assert.match(
			longer,
			/A manual run skipped the 48-hour gate: this image is less than 48 hours old\./,
		);
	});
});

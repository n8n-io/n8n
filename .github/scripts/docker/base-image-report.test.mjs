import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readPin } from './base-image-candidates.mjs';
import { commitOf } from './base-image-chain-pr.mjs';
import {
	IMAGES,
	LINES,
	buildReport,
	chainFixes,
	parseTags,
	renderSummary,
	resolveVersion,
	statusOf,
	runtimeDistro,
} from './base-image-report.mjs';

const finding = (id, severity = 'HIGH', pkg = 'zlib') => ({
	id,
	pkg,
	severity,
	installed: '1.0',
	fixed: '1.1',
});

const platform = (removed = [], remaining = []) => ({
	platform: 'linux/amd64',
	removed,
	added: [],
	addedPackages: [],
	remaining,
});

const n8n = IMAGES.find((image) => image.name === 'n8n');
const runUrl = 'https://github.com/n8n-io/n8n/actions/runs/5';
const prs = [
	{ branch: 'base-image-refresh/daily', url: 'https://github.com/n8n-io/n8n/pull/45000' },
	{ branch: 'base-image-refresh/review', url: 'https://github.com/n8n-io/n8n/pull/45001' },
	{ branch: 'base-image-refresh/node', url: 'https://github.com/n8n-io/n8n/pull/45002' },
	{ branch: 'base-image-refresh/python', url: 'https://github.com/n8n-io/n8n/pull/45005' },
];
const context = (results, nightlyKeys = new Set(['CVE-1 zlib'])) => ({
	results,
	nightlyKeys,
	prs,
	runUrl,
});

describe('statusOf', () => {
	it('marks a finding that the nightly image no longer has as fix-merged', () => {
		assert.deepEqual(statusOf('CVE-1 zlib', n8n, context([], new Set())), {
			status: 'fix-merged',
		});
	});

	it('links the daily or the review PR of a ready digest that removes the finding', () => {
		const ready = (autoMerge) => ({
			source: 'ALPINE_IMAGE',
			status: 'ready',
			autoMerge,
			platforms: [platform([finding('CVE-1')])],
		});
		assert.deepEqual(statusOf('CVE-1 zlib', n8n, context([ready(true)])), {
			status: 'pr-open',
			link: 'https://github.com/n8n-io/n8n/pull/45000',
		});
		assert.deepEqual(statusOf('CVE-1 zlib', n8n, context([ready(false)])), {
			status: 'pr-open',
			link: 'https://github.com/n8n-io/n8n/pull/45001',
		});
	});

	it('links the Node PR of a ready Node patch that removes the finding', () => {
		const distroless = IMAGES.find((image) => image.name === 'runners-distroless');
		const node = {
			source: 'DEBIAN_BUILDER_IMAGE',
			status: 'ready',
			autoMerge: false,
			group: 'node',
			platforms: [platform([finding('CVE-1', 'HIGH', 'libatomic1')])],
		};
		const ctx = context([node], new Set(['CVE-1 libatomic1']));
		assert.deepEqual(statusOf('CVE-1 libatomic1', distroless, ctx), {
			status: 'pr-open',
			link: 'https://github.com/n8n-io/n8n/pull/45002',
		});
	});

	it('links the review PR of a Node update when an older Node PR is still open', () => {
		const distroless = IMAGES.find((image) => image.name === 'runners-distroless');
		const pin = (source, gateSkipped) => ({
			source,
			status: 'ready',
			group: 'node',
			gateSkipped,
			platforms: [platform([finding('CVE-1', 'HIGH', 'libatomic1')])],
		});
		// One pin skipped the gate, so a person reviews the PR of all the Node pins.
		const results = [pin('DEBIAN_BUILDER_IMAGE', false), pin('NODE_IMAGE', true)];
		const review = {
			branch: 'base-image-refresh/review-node',
			url: 'https://github.com/n8n-io/n8n/pull/45009',
		};
		const ctx = context(results, new Set(['CVE-1 libatomic1']));
		assert.deepEqual(statusOf('CVE-1 libatomic1', distroless, { ...ctx, prs: [...prs, review] }), {
			status: 'pr-open',
			link: 'https://github.com/n8n-io/n8n/pull/45009',
		});
	});

	it('links the Python PR of a Python update that removes the finding', () => {
		const runners = IMAGES.find((image) => image.name === 'runners');
		const python = {
			source: 'PYTHON_IMAGE',
			status: 'ready',
			group: 'python',
			platforms: [platform([finding('CVE-1', 'HIGH', 'sqlite-libs')])],
		};
		const ctx = context([python], new Set(['CVE-1 sqlite-libs']));
		assert.deepEqual(statusOf('CVE-1 sqlite-libs', runners, ctx), {
			status: 'pr-open',
			link: 'https://github.com/n8n-io/n8n/pull/45005',
		});
	});

	it('gives the gate status of a digest that removes the finding', () => {
		const held = (status) => [
			{ source: 'ALPINE_IMAGE', status, platforms: [platform([finding('CVE-1')])] },
		];
		assert.equal(statusOf('CVE-1 zlib', n8n, context(held('in-72h-gate'))).status, 'in-72h-gate');
		// The status name follows UPSTREAM_GATE_HOURS.
		assert.equal(statusOf('CVE-1 zlib', n8n, context(held('in-96h-gate'))).status, 'in-96h-gate');
		assert.equal(
			statusOf('CVE-1 zlib', n8n, context(held('unverified'))).status,
			'publisher-check-failed',
		);
		assert.equal(
			statusOf('CVE-1 zlib', n8n, context(held('no-publish-time'))).status,
			'no-publish-time',
		);
	});

	it('links the run for a version update that removes the finding', () => {
		const results = [
			{
				source: 'ALPINE_IMAGE',
				status: 'version-update',
				platforms: [platform([], [finding('CVE-1')])],
				versionUpdate: { platforms: [platform([finding('CVE-1')])] },
			},
		];
		assert.deepEqual(statusOf('CVE-1 zlib', n8n, context(results)), {
			status: 'version-update',
			link: runUrl,
		});
	});

	it('tells a finding of the upstream image from a package that the base installs', () => {
		const results = [
			{
				source: 'ALPINE_IMAGE',
				status: 'no-upstream-fix',
				platforms: [platform([], [finding('CVE-1', 'HIGH', 'musl')])],
			},
		];
		const ctx = context(results, new Set(['CVE-1 musl']));
		assert.equal(statusOf('CVE-1 musl', n8n, ctx).status, 'no-upstream-fix');
		assert.equal(
			statusOf('CVE-2 openssh', n8n, context(results, new Set(['CVE-2 openssh']))).status,
			'needs-rebuild',
		);
	});

	it('links the chain PR of the base for a finding that its new base removes', () => {
		// The refresh PR merged: the OS pin no longer has CVE-1, but the base pin lags it.
		const merged = [{ source: 'ALPINE_IMAGE', status: 'current', platforms: [platform()] }];
		const link = 'https://github.com/n8n-io/n8n/pull/45003';
		const ctx = (chains) => ({
			...context(merged, new Set(['CVE-1 zlib', 'CVE-2 musl'])),
			chains,
		});
		const alpineChain = { RUNTIME_IMAGE: { link, removed: new Set(['CVE-1 zlib']) } };
		assert.deepEqual(statusOf('CVE-1 zlib', n8n, ctx(alpineChain)), { status: 'pr-open', link });
		// The new base still has it: the chain PR does not fix it.
		assert.equal(statusOf('CVE-2 musl', n8n, ctx(alpineChain)).status, 'needs-rebuild');
		// No chain PR pins this base.
		assert.equal(statusOf('CVE-1 zlib', n8n, ctx({})).status, 'needs-rebuild');
		assert.equal(
			statusOf('CVE-1 zlib', n8n, ctx({ DEBIAN_RUNTIME_IMAGE: alpineChain.RUNTIME_IMAGE })).status,
			'needs-rebuild',
		);
		// A package that the base upgrades: the new base removes it.
		const debian = IMAGES.find((image) => image.name === 'n8n-debian');
		const debianCtx = (removed) => ({
			...context(
				[{ source: 'DEBIAN_IMAGE', status: 'current', platforms: [platform()] }],
				new Set(['CVE-5 libc6']),
			),
			chains: { DEBIAN_RUNTIME_IMAGE: { link, removed: new Set(removed) } },
		});
		assert.deepEqual(statusOf('CVE-5 libc6', debian, debianCtx(['CVE-5 libc6'])), {
			status: 'pr-open',
			link,
		});
		assert.equal(statusOf('CVE-5 libc6', debian, debianCtx([])).status, 'needs-rebuild');
	});

	it('keeps no-upstream-fix while the base of the chain PR still has the finding', () => {
		const results = [
			{
				source: 'ALPINE_IMAGE',
				status: 'no-upstream-fix',
				platforms: [platform([], [finding('CVE-1')])],
			},
		];
		const ctx = {
			...context(results),
			chains: {
				RUNTIME_IMAGE: {
					link: 'https://github.com/n8n-io/n8n/pull/45003',
					removed: new Set(['CVE-2 musl']),
				},
			},
		};
		assert.equal(statusOf('CVE-1 zlib', n8n, ctx).status, 'no-upstream-fix');
	});

	it('gives the states of the package upgrades of the base', () => {
		const inOs = [
			{
				source: 'ALPINE_IMAGE',
				status: 'no-upstream-fix',
				platforms: [
					platform([], [finding('CVE-1', 'HIGH', 'busybox'), finding('CVE-2', 'HIGH', 'musl')]),
				],
			},
		];
		const upgradesPr = {
			branch: 'base-image-refresh/upgrades',
			url: 'https://github.com/n8n-io/n8n/pull/45006',
		};
		const keys = new Set(['CVE-1 busybox', 'CVE-2 musl', 'CVE-3 zlib']);
		const ctx = (upgrades, extraPrs = [upgradesPr], chains = {}) => ({
			...context(inOs, keys),
			prs: [...prs, ...extraPrs],
			upgrades,
			chains,
		});
		const state = {
			source: 'ALPINE_IMAGE',
			pr: ['CVE-1 busybox'],
			gate: ['CVE-2 musl'],
			listed: [],
		};
		assert.deepEqual(statusOf('CVE-1 busybox', n8n, ctx([state])), {
			status: 'pr-open',
			link: 'https://github.com/n8n-io/n8n/pull/45006',
		});
		assert.deepEqual(statusOf('CVE-2 musl', n8n, ctx([state])), { status: 'in-package-gate' });
		// The list on master has busybox: the next build of the base and its chain PR take it.
		const merged = { source: 'ALPINE_IMAGE', pr: [], gate: [], listed: ['busybox'] };
		assert.equal(statusOf('CVE-1 busybox', n8n, ctx([merged])).status, 'needs-rebuild');
		const chains = {
			RUNTIME_IMAGE: {
				link: 'https://github.com/n8n-io/n8n/pull/45007',
				removed: new Set(['CVE-1 busybox']),
			},
		};
		assert.equal(
			statusOf('CVE-1 busybox', n8n, ctx([merged], [], chains)).link,
			'https://github.com/n8n-io/n8n/pull/45007',
		);
		// No fix in the OS repository, and no upgrade.
		assert.equal(statusOf('CVE-2 musl', n8n, ctx([merged])).status, 'no-upstream-fix');
		// The upgrades PR comes before a new OS digest that waits for the upstream gate.
		const waiting = [
			{
				source: 'ALPINE_IMAGE',
				status: 'in-24h-gate',
				platforms: [platform([finding('CVE-1', 'HIGH', 'busybox')], [])],
			},
		];
		assert.deepEqual(statusOf('CVE-1 busybox', n8n, { ...ctx([state]), results: waiting }), {
			status: 'pr-open',
			link: 'https://github.com/n8n-io/n8n/pull/45006',
		});
		// The upgrades of one OS image do not apply to another image.
		const debian = IMAGES.find((image) => image.name === 'n8n-debian');
		assert.notEqual(statusOf('CVE-1 busybox', debian, ctx([state])).status, 'pr-open');
	});

	it('gives the states of the package upgrades of the Alpine runners image', () => {
		const packages = ['busybox', 'sqlite-libs', 'zlib', 'musl'];
		const inPython = {
			source: 'PYTHON_IMAGE',
			status: 'no-upstream-fix',
			platforms: [
				platform(
					[],
					packages.map((pkg) => finding('CVE-1', 'HIGH', pkg)),
				),
			],
		};
		const link = 'https://github.com/n8n-io/n8n/pull/45008';
		const ctx = {
			...context([inPython], new Set(packages.map((pkg) => `CVE-1 ${pkg}`))),
			prs: [
				{ branch: 'base-image-refresh/upgrades', url: 'https://github.com/n8n-io/n8n/pull/45006' },
				{ branch: 'base-image-refresh/runners-upgrades', url: link },
			],
			upgrades: [
				{ source: 'ALPINE_IMAGE', pr: ['CVE-1 musl'], gate: [], listed: [] },
				{
					source: 'PYTHON_IMAGE',
					pr: ['CVE-1 busybox'],
					gate: ['CVE-1 sqlite-libs'],
					listed: ['zlib'],
				},
			],
		};
		const runners = IMAGES.find((image) => image.name === 'runners');
		assert.deepEqual(statusOf('CVE-1 busybox', runners, ctx), { status: 'pr-open', link });
		assert.equal(statusOf('CVE-1 sqlite-libs', runners, ctx).status, 'in-package-gate');
		// The list on master has zlib: the next build of the runners image takes it.
		assert.equal(statusOf('CVE-1 zlib', runners, ctx).status, 'needs-rebuild');
		// The upgrades of the base do not apply to the runners.
		assert.equal(statusOf('CVE-1 musl', runners, ctx).status, 'no-upstream-fix');
	});

	it('reports a rebuild for every package of the Debian base, which the snapshot covers', () => {
		const result = {
			source: 'ALPINE_IMAGE',
			status: 'no-upstream-fix',
			platforms: [platform([], [finding('CVE-1')])],
		};
		assert.equal(statusOf('CVE-1 zlib', n8n, context([result])).status, 'no-upstream-fix');
		const debian = IMAGES.find((image) => image.name === 'n8n-debian');
		const packages = ['libc6', 'libzstd1', 'libssl3t64', 'bash'];
		const remaining = packages.map((pkg) => finding('CVE-2', 'HIGH', pkg));
		const upstream = { ...result, source: 'DEBIAN_IMAGE', platforms: [platform([], remaining)] };
		const ctx = context([upstream], new Set(packages.map((pkg) => `CVE-2 ${pkg}`)));
		assert.equal(statusOf('CVE-2 libc6', debian, ctx).status, 'needs-rebuild');
		assert.equal(statusOf('CVE-2 libzstd1', debian, ctx).status, 'needs-rebuild');
		assert.equal(statusOf('CVE-2 libssl3t64', debian, ctx).status, 'needs-rebuild');
		assert.equal(statusOf('CVE-2 bash', debian, ctx).status, 'needs-rebuild');
	});

	it('does not attribute other distroless packages to the Node builder', () => {
		const image = IMAGES.find((image) => image.name === 'runners-distroless');
		const result = {
			source: 'DEBIAN_BUILDER_IMAGE',
			status: 'ready',
			platforms: [platform([finding('CVE-1')])],
		};
		assert.equal(statusOf('CVE-1 zlib', image, context([result])).status, 'needs-rebuild');
	});

	it('ignores the pins of other images', () => {
		const results = [
			{
				source: 'DEBIAN_IMAGE',
				status: 'ready',
				autoMerge: true,
				platforms: [platform([finding('CVE-1')])],
			},
		];
		assert.equal(statusOf('CVE-1 zlib', n8n, context(results)).status, 'needs-rebuild');
	});
});

describe('chainFixes', () => {
	const hcl = readFileSync(new URL('../../../docker/docker-bake.hcl', import.meta.url), 'utf8');
	const alpine = readPin(hcl, 'ALPINE_IMAGE');
	const pinned = readPin(hcl, 'RUNTIME_IMAGE').ref;
	const builtCommit = commitOf(pinned);
	const newCommit = 'c'.repeat(40);
	const movePin = (name) => {
		const { ref } = readPin(hcl, name);
		return hcl.replace(ref, ref.replace(builtCommit, newCommit));
	};
	const chainPr = {
		branch: 'base-image-refresh/chain-build-base-image',
		url: 'https://github.com/n8n-io/n8n/pull/45003',
	};
	// The Alpine base pin was built from an older Alpine pin. The chain PR branch decides.
	const bakeAt = (branchHcl) => async (ref) =>
		({
			[builtCommit]: hcl.replace(alpine.digest, `sha256:${'0'.repeat(64)}`),
			[newCommit]: hcl,
			[chainPr.branch]: branchHcl,
		})[ref];
	const scanned = [];
	// The new base removes CVE-1 zlib and CVE-4 git. It still has CVE-3 busybox.
	const scanImage = (ref, platform) => {
		scanned.push([ref, platform]);
		const kept = [finding('CVE-3', 'LOW', 'busybox')];
		return ref === pinned ? [finding('CVE-1'), finding('CVE-4', 'HIGH', 'git'), ...kept] : kept;
	};

	it('gives the chain PR of the base and the findings that its new base removes', async () => {
		scanned.length = 0;
		const chains = await chainFixes(hcl, [...prs, chainPr], {
			bakeFileAt: bakeAt(movePin('RUNTIME_IMAGE')),
			scanImage,
		});
		assert.deepEqual(chains, {
			RUNTIME_IMAGE: { link: chainPr.url, removed: new Set(['CVE-1 zlib', 'CVE-4 git']) },
		});
		const moved = pinned.replace(builtCommit, newCommit);
		assert.deepEqual(scanned, [
			[moved, 'linux/amd64'],
			[pinned, 'linux/amd64'],
			[moved, 'linux/arm64'],
			[pinned, 'linux/arm64'],
		]);
	});

	it('gives no entry when the open chain PR pins only the other base', async () => {
		scanned.length = 0;
		const chains = await chainFixes(hcl, [chainPr], {
			bakeFileAt: bakeAt(movePin('DEBIAN_RUNTIME_IMAGE')),
			scanImage,
		});
		assert.deepEqual(chains, {});
		assert.deepEqual(scanned, []);
	});

	it('scans nothing when no chain PR is open', async () => {
		scanned.length = 0;
		assert.deepEqual(await chainFixes(hcl, prs, { bakeFileAt: bakeAt(hcl), scanImage }), {});
		assert.deepEqual(scanned, []);
	});
});

describe('buildReport', () => {
	const scans = (release, nightly) =>
		['linux/amd64', 'linux/arm64'].map((name) => ({
			platform: name,
			release: { findings: release, packages: [] },
			nightly: nightly ? { findings: nightly, packages: [] } : null,
		}));

	it('lists each finding once with its platforms and status, the most severe first', () => {
		const report = buildReport({
			line: 'stable',
			version: '2.48.8',
			image: n8n,
			ref: 'n8nio/n8n:2.48.8@sha256:a',
			nightlyRef: 'n8nio/n8n:nightly@sha256:b',
			scans: scans([finding('CVE-2', 'LOW'), finding('CVE-1', 'CRITICAL')], []),
			results: [],
			prs,
			runUrl,
		});
		assert.deepEqual(
			report.findings.map((f) => `${f.severity} ${f.id} ${f.platforms.join('+')} ${f.status}`),
			[
				'CRITICAL CVE-1 linux/amd64+linux/arm64 fix-merged',
				'LOW CVE-2 linux/amd64+linux/arm64 fix-merged',
			],
		);
	});

	it('does not claim fix-merged without a nightly image', () => {
		const report = buildReport({
			line: 'stable',
			version: '2.48.8',
			image: n8n,
			ref: 'n8nio/n8n:2.48.8@sha256:a',
			nightlyRef: null,
			scans: scans([finding('CVE-1')], null),
			results: [],
			prs,
			runUrl,
		});
		assert.equal(report.findings[0].status, 'needs-rebuild');
	});
});

describe('parseTags', () => {
	it('maps each tag to its commit, and an annotated tag to the commit it points to', () => {
		const tags = parseTags(
			[
				'aaa\trefs/tags/stable',
				'aaa\trefs/tags/n8n@2.49.5',
				'ttt\trefs/tags/n8n@3.4.0',
				'ccc\trefs/tags/n8n@3.4.0^{}',
				'',
			].join('\n'),
		);
		assert.deepEqual(
			[...tags],
			[
				['stable', 'aaa'],
				['n8n@2.49.5', 'aaa'],
				['n8n@3.4.0', 'ccc'],
			],
		);
	});
});

describe('resolveVersion', () => {
	const tags = new Map([
		['stable', 'c1'],
		['beta', 'c2'],
		['n8n@3.3.0', 'c1'],
		['n8n@3.4.0', 'c1'],
		['n8n@3.5.0', 'c2'],
		['n8n@3.6.0', 'c3'],
	]);
	const [stable, beta] = LINES;
	const labels = (map) => (ref) => map[ref] ?? null;

	it('returns the newest version on each track commit', () => {
		const label = labels({ 'n8nio/n8n:3.4.0': '3.4.0', 'n8nio/n8n:3.5.0': '3.5.0' });
		assert.equal(resolveVersion(stable, tags, { label }), '3.4.0');
		assert.equal(resolveVersion(beta, tags, { label }), '3.5.0');
	});

	it('fails when the image of a track version has another label', () => {
		const label = labels({ 'n8nio/n8n:3.4.0': 'nightly' });
		assert.throws(() => resolveVersion(stable, tags, { label }), /matching version label/);
	});

	it('fails when the track tag does not exist', () => {
		assert.throws(() => resolveVersion(beta, new Map()), /beta tag does not exist/);
	});
});

describe('renderSummary', () => {
	it('counts the findings and the statuses of each image', () => {
		const summary = renderSummary([
			{
				line: 'stable',
				image: 'n8nio/n8n:2.48.8@sha256:a',
				findings: [
					{ ...finding('CVE-1', 'HIGH'), status: 'pr-open' },
					{ ...finding('CVE-2', 'HIGH'), status: 'pr-open' },
					{ ...finding('CVE-3', 'LOW'), status: 'no-upstream-fix' },
				],
			},
		]);
		assert.match(
			summary,
			/\| stable \| `n8nio\/n8n:2\.48\.8` \| 0 \| 2 \| 0 \| 1 \| 0 \| pr-open: 2, no-upstream-fix: 1 \|/,
		);
	});
});

describe('runtimeDistro', () => {
	const hcl = readFileSync(new URL('../../../docker/docker-bake.hcl', import.meta.url), 'utf8');
	const sha = 'c'.repeat(40);
	const at = `@sha256:${'a'.repeat(64)}`;
	const pin = (name, ref) => `variable "${name}" {\n  default = "${ref}"\n}\n`;

	it('gives a distro for each variant of the bake file', async () => {
		for (const image of IMAGES) {
			const distro = await runtimeDistro(image, 'master', { bakeFileAt: async () => hcl });
			assert.match(distro ?? '', /^(alpine|debian)\//, image.name);
		}
	});

	it('uses the Alpine pin from the build commit, not the release commit', async () => {
		const release =
			pin('RUNTIME_IMAGE', `n8nio/base:26.13.1-${sha}${at}`) +
			pin('ALPINE_IMAGE', `alpine:3.24.3${at}`);
		const built = pin('ALPINE_IMAGE', `alpine:3.23.1${at}`);
		const bakes = { 'n8n@3.5.4': release, [sha]: built };
		const distro = await runtimeDistro(n8n, 'n8n@3.5.4', { bakeFileAt: async (ref) => bakes[ref] });
		assert.equal(distro, 'alpine/3.23');
	});

	it('uses the runtime source of older builds, not an unrelated builder pin', async () => {
		const release = pin('RUNTIME_IMAGE', `n8nio/base:26.13.1-${sha}${at}`);
		const built = [
			pin('ALPINE_IMAGE', `alpine:3.24.3${at}`),
			pin('OLD_RUNTIME', `node:26.13.1-alpine3.23-dev${at}`),
			'target "base" {',
			'  tags = tags(BASE_TAGS, "n8nio/base:${node_version(OLD_RUNTIME)}")',
			'}',
		].join('\n');
		const bakeFileAt = async (ref) => (ref === sha ? built : release);
		assert.equal(await runtimeDistro(n8n, 'n8n@3.5.4', { bakeFileAt }), 'alpine/3.23');
	});

	it('takes the OS of other runtimes from their own pin', async () => {
		const bake = pin('DISTROLESS_BASE_IMAGE', `gcr.io/distroless/cc-debian13:latest${at}`);
		const distroless = IMAGES.find((image) => image.name === 'runners-distroless');
		assert.equal(
			await runtimeDistro(distroless, 'master', { bakeFileAt: async () => bake }),
			'debian/13',
		);
	});
});

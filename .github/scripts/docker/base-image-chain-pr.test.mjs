import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readPin } from './base-image-candidates.mjs';
import {
	baseRuns,
	CHAIN,
	NODE_CHAIN,
	baseLag,
	chainAction,
	chainBranchOf,
	commitOf,
	fetchWithRetry,
	findPublishedRun,
	isNodeCommit,
	isRefreshCommit,
	planBasePins,
	planNodeChain,
	planPins,
	renderBody,
	rebuiltFromOther,
} from './base-image-chain-pr.mjs';

const digest = (char) => `sha256:${char.repeat(64)}`;
const sha = 'f'.repeat(40);
const hcl = readFileSync(new URL('../../../docker/docker-bake.hcl', import.meta.url), 'utf8');

describe('isRefreshCommit', () => {
	it('accepts the squash merge of a refresh PR', () => {
		assert.ok(isRefreshCommit('build: Update base image digests with fewer OS findings (#45000)'));
		assert.ok(isRefreshCommit('build: Update base image digests that need a review (#45003)'));
	});

	it('accepts the squash merge of the Node PR', () => {
		assert.ok(isRefreshCommit('build: Update Node to 26.13.1 (#45004)'));
	});

	it('rejects other commits', () => {
		assert.ok(!isRefreshCommit('build: Update Docker base images to Node 26.14.0 (#45002)'));
		assert.ok(!isRefreshCommit('build: Pin the base images that master published (#45001)'));
		assert.ok(!isRefreshCommit(''));
	});
});

describe('isNodeCommit', () => {
	it('accepts only the squash merge of the Node PR', () => {
		assert.ok(isNodeCommit('build: Update Node to 26.13.1 (#45004)'));
		assert.ok(!isNodeCommit('build: Update base image digests with fewer OS findings (#45000)'));
		assert.ok(!isNodeCommit('build: Update Node tooling (#45005)'));
	});
});

describe('chainBranchOf', () => {
	it('names one branch for each workflow, and one for the Node update', () => {
		assert.equal(
			chainBranchOf('build-base-image.yml'),
			'base-image-refresh/chain-build-base-image',
		);
		assert.equal(NODE_CHAIN.branch, 'base-image-refresh/chain-node');
	});
});

describe('baseLag', () => {
	const alpine = readPin(hcl, 'ALPINE_IMAGE');
	const debian = readPin(hcl, 'DEBIAN_IMAGE');
	const builtCommit = commitOf(readPin(hcl, 'RUNTIME_IMAGE').ref);
	const olderAlpine = hcl.replace(alpine.digest, digest('0'));

	it('lags when the OS pin at the commit in the tag is not the current OS pin', async () => {
		const asked = [];
		const bakeAt = async (commit) => {
			asked.push(commit);
			return olderAlpine;
		};
		const alpineBase = await baseLag(hcl, { pin: 'RUNTIME_IMAGE', source: 'ALPINE_IMAGE' }, bakeAt);
		assert.equal(alpineBase.lags, true);
		assert.equal(alpineBase.built, olderAlpine);
		assert.deepEqual(asked, [builtCommit]);
		// The Debian base compares only its own OS pin.
		const debianBase = await baseLag(
			hcl,
			{ pin: 'DEBIAN_RUNTIME_IMAGE', source: 'DEBIAN_IMAGE' },
			bakeAt,
		);
		assert.equal(debianBase.lags, false);
	});

	it('does not lag when the base is built from the current OS pin', async () => {
		const result = await baseLag(
			hcl,
			{ pin: 'DEBIAN_RUNTIME_IMAGE', source: 'DEBIAN_IMAGE' },
			async () => hcl.replace(alpine.digest, digest('0')),
		);
		assert.equal(result.lags, false);
		const olderDebian = hcl.replace(debian.digest, digest('0'));
		const lagging = await baseLag(
			hcl,
			{ pin: 'DEBIAN_RUNTIME_IMAGE', source: 'DEBIAN_IMAGE' },
			async () => olderDebian,
		);
		assert.equal(lagging.lags, true);
	});

	it('lags when the upgrades of the base changed after the build', async () => {
		// The refresh PRs change the list on master, so the test sets its own values.
		const withList = (list) =>
			hcl.replace(/(variable "ALPINE_UPGRADES" \{ default = ")[^"]*/, `$1${list}`);
		const empty = withList('');
		const upgraded = withList('busybox>=1.38.0-r13');
		assert.notEqual(upgraded, empty);
		const spec = { pin: 'RUNTIME_IMAGE', source: 'ALPINE_IMAGE', args: ['ALPINE_UPGRADES'] };
		assert.equal((await baseLag(upgraded, spec, async () => empty)).lags, true);
		assert.equal((await baseLag(upgraded, spec, async () => upgraded)).lags, false);
		// The Debian base follows its snapshot and its list.
		const debianSpec = {
			pin: 'DEBIAN_RUNTIME_IMAGE',
			source: 'DEBIAN_IMAGE',
			args: ['DEBIAN_SNAPSHOT', 'DEBIAN_UPGRADES'],
		};
		const moved = hcl.replace(
			/(variable "DEBIAN_SNAPSHOT" \{ default = ")[^"]+/,
			'$120991231T000000Z',
		);
		assert.notEqual(moved, hcl);
		assert.equal((await baseLag(moved, debianSpec, async () => hcl)).lags, true);
		// A bake file from before the variable reads as an empty list.
		const older = empty.replace('variable "ALPINE_UPGRADES" { default = "" }\n', '');
		assert.notEqual(older, empty);
		assert.equal((await baseLag(empty, spec, async () => older)).lags, false);
	});

	it('lags when the tag of the base has no commit', async () => {
		const pin = readPin(hcl, 'RUNTIME_IMAGE');
		const untagged = hcl.replace(pin.ref, `n8nio/base:26.15.1@${pin.digest}`);
		const result = await baseLag(untagged, { pin: 'RUNTIME_IMAGE', source: 'ALPINE_IMAGE' }, () => {
			throw new Error('no commit to read');
		});
		assert.deepEqual(result, { lags: true, built: null });
	});
});

describe('chainAction', () => {
	const alpine = readPin(hcl, 'ALPINE_IMAGE');
	const lagging = async () => hcl.replace(alpine.digest, digest('0'));
	const current = async () => hcl;
	const action = (workflow, subject, bakeAt, anyCommit = false) =>
		chainAction({ workflow, subject, anyCommit, hcl, bakeAt });

	it('continues the base chain while a base pin lags its OS pin, whatever the commit subject', async () => {
		assert.equal(
			await action('build-base-image.yml', 'build: Edited title (#45100)', lagging),
			'pin',
		);
		assert.equal(
			await action('build-base-image.yml', 'fix(core): Other PR (#45101)', lagging),
			'pin',
		);
	});

	it('stops the base chain when each base pin is built from its OS pin', async () => {
		assert.equal(
			await action(
				'build-base-image.yml',
				'build: Update base image digests with fewer OS findings (#45000)',
				current,
			),
			null,
		);
	});

	it('starts the Node chain from the merge of the Node PR', async () => {
		assert.equal(
			await action('build-base-image.yml', 'build: Update Node to 26.16.0 (#45004)', lagging),
			'node',
		);
		assert.equal(
			await action('build-node-pc-image.yml', 'build: Update Node to 26.16.0 (#45004)', current),
			'node',
		);
	});

	it('continues the Node builder chain only from the merge of a refresh PR', async () => {
		assert.equal(
			await action(
				'build-node-pc-image.yml',
				'build: Update base image digests with fewer OS findings (#45000)',
				current,
			),
			'pin',
		);
		assert.equal(
			await action('build-node-pc-image.yml', 'build: Edited title (#45100)', lagging),
			null,
		);
	});

	it('plans the pins of any commit for a preview', async () => {
		assert.equal(await action('build-base-image.yml', '', current, true), 'pin');
	});
});

describe('planNodeChain', () => {
	const publishedHcl = hcl.replace(
		/^variable "NODE_VERSION" \{ default = "[^"]+" \}$/m,
		'variable "NODE_VERSION" { default = "26.13.9" }',
	);

	it('waits while one workflow has not published its images', async () => {
		const plan = await planNodeChain(hcl, sha, {
			publishedHcl,
			resolve: (tag) => (tag.startsWith('n8nio/base:') ? digest('b') : null),
			contains: async () => true,
		});
		assert.deepEqual(plan.changes, []);
		assert.deepEqual(plan.missing, [
			`n8nio/node-patched:26.13.9-${sha}-dev`,
			`n8nio/node-patched:26.13.9-debian-${sha}-dev`,
			`n8nio/node-pc:26.13.9-${sha}-dev`,
		]);
	});

	it('pins the images of every workflow in one PR when all published', async () => {
		const plan = await planNodeChain(hcl, sha, {
			publishedHcl,
			resolve: () => digest('b'),
			contains: async () => true,
		});
		assert.deepEqual(plan.missing, []);
		assert.deepEqual(
			plan.changes.map((change) => change.source),
			[
				'RUNTIME_IMAGE',
				'DEBIAN_RUNTIME_IMAGE',
				'N8N_BUILDER_IMAGE',
				'N8N_DEBIAN_BUILDER_IMAGE',
				'PC_BUILDER_IMAGE',
			],
		);
	});
});

describe('planPins', () => {
	it('pins the bases that master published', async () => {
		const tags = [];
		const changes = await planPins(hcl, 'build-base-image.yml', sha, {
			resolve: (tag) => {
				tags.push(tag);
				return digest('b');
			},
			contains: async () => true,
		});
		assert.ok(tags.every((tag) => tag.startsWith('n8nio/base:') && tag.includes(sha)));
		assert.ok(tags.some((tag) => tag.includes(`-debian-${sha}`)));
		assert.deepEqual(
			changes.map((change) => change.source),
			['RUNTIME_IMAGE', 'DEBIAN_RUNTIME_IMAGE'],
		);
		assert.match(changes[0].newest, new RegExp(`^n8nio/base:[0-9.]+-${sha}@${digest('b')}$`));
	});

	it('skips the images that the run did not publish', async () => {
		const changes = await planPins(hcl, 'build-base-image.yml', sha, {
			resolve: (tag) => (tag.includes('-debian-') ? digest('d') : null),
			contains: async () => true,
		});
		assert.deepEqual(
			changes.map((change) => change.source),
			['DEBIAN_RUNTIME_IMAGE'],
		);
	});

	it('skips a pin that already points at the published image', async () => {
		const pinned = /variable "RUNTIME_IMAGE" \{\s*default = "([^"@]+)@([^"]+)"/.exec(hcl);
		const pinnedVersion = /^n8nio\/base:([0-9.]+)-/.exec(pinned[1])[1];
		const publishedHcl = `variable "NODE_VERSION" { default = "${pinnedVersion}" }`;
		const changes = await planPins(hcl, 'build-base-image.yml', pinned[1].split('-').at(-1), {
			publishedHcl,
			resolve: (tag) => (tag === pinned[1] ? pinned[2] : digest('d')),
			contains: async () => true,
		});
		assert.deepEqual(
			changes.map((change) => change.source),
			['DEBIAN_RUNTIME_IMAGE'],
		);
	});

	it('reads the tag versions from the bake file of the published commit', async () => {
		const tags = [];
		await planPins(hcl, 'build-base-image.yml', sha, {
			publishedHcl: 'variable "NODE_VERSION" { default = "1.2.3" }',
			resolve: (tag) => {
				tags.push(tag);
				return null;
			},
			contains: async () => true,
		});
		assert.deepEqual(tags, [`n8nio/base:1.2.3-${sha}`, `n8nio/base:1.2.3-debian-${sha}`]);
	});

	it('never moves a pin back to an older image', async () => {
		const asked = [];
		const changes = await planPins(hcl, 'build-base-image.yml', sha, {
			resolve: () => digest('e'),
			contains: async (older, newer) => {
				asked.push([older, newer]);
				return false;
			},
		});
		assert.deepEqual(changes, []);
		assert.ok(asked.every(([older, newer]) => /^[0-9a-f]{40}$/.test(older) && newer === sha));
	});

	it('pins the Node builder images that master compiled from NODE_VERSION', async () => {
		const tags = [];
		const changes = await planPins(hcl, 'build-node-pc-image.yml', sha, {
			publishedHcl: hcl.replace(
				/^variable "NODE_VERSION" \{ default = "[^"]+" \}$/m,
				'variable "NODE_VERSION" { default = "26.13.9" }',
			),
			resolve: (tag) => {
				tags.push(tag);
				return digest('b');
			},
			contains: async () => true,
		});
		assert.deepEqual(tags, [
			`n8nio/node-patched:26.13.9-${sha}-dev`,
			`n8nio/node-patched:26.13.9-debian-${sha}-dev`,
			`n8nio/node-pc:26.13.9-${sha}-dev`,
		]);
		assert.deepEqual(
			changes.map((change) => [change.source, change.newest]),
			[
				['N8N_BUILDER_IMAGE', `n8nio/node-patched:26.13.9-${sha}-dev@${digest('b')}`],
				['N8N_DEBIAN_BUILDER_IMAGE', `n8nio/node-patched:26.13.9-debian-${sha}-dev@${digest('b')}`],
				['PC_BUILDER_IMAGE', `n8nio/node-pc:26.13.9-${sha}-dev@${digest('b')}`],
			],
		);
	});

	it('never moves a Node builder pin back to an older image', async () => {
		const asked = [];
		const changes = await planPins(hcl, 'build-node-pc-image.yml', sha, {
			resolve: () => digest('e'),
			contains: async (older) => {
				asked.push(older);
				return false;
			},
		});
		assert.deepEqual(changes, []);
		assert.equal(asked.length, 3);
		assert.ok(asked.every((older) => /^[0-9a-f]{40}$/.test(older)));
	});

	it('covers every publishing workflow', () => {
		assert.deepEqual(Object.keys(CHAIN), ['build-base-image.yml', 'build-node-pc-image.yml']);
	});
});

describe('findPublishedRun', () => {
	const run = (sha, subject) => ({ head_sha: sha.repeat(40), head_commit: { message: subject } });
	const runs = [
		run('a', 'fix(core): Something else (#45010)'),
		run('b', 'build: Update base image digests with fewer OS findings (#45009)'),
		run('c', 'build: Update base image digests with fewer OS findings (#45008)'),
	];

	it('skips a refresh run that published no image', async () => {
		const found = await findPublishedRun(runs, 'build-base-image.yml', {
			bakeFileAt: async () => hcl,
			resolve: (tag) => (tag.includes('c'.repeat(40)) ? digest('e') : null),
		});
		assert.equal(found.run.head_sha, 'c'.repeat(40));
		assert.equal(found.publishedHcl, hcl);
	});

	it('takes the newest run that published from any commit, for the pin state of the bases', async () => {
		const found = await findPublishedRun(runs, 'build-base-image.yml', {
			bakeFileAt: async () => hcl,
			resolve: (tag) => (tag.includes('a'.repeat(40)) ? digest('e') : null),
			anyCommit: true,
		});
		assert.equal(found.run.head_sha, 'a'.repeat(40));
	});

	it('skips a run that published only the images of other pins', async () => {
		const found = await findPublishedRun(runs, 'build-base-image.yml', {
			bakeFileAt: async () => hcl,
			resolve: (tag) =>
				tag.includes('a'.repeat(40)) && tag.includes('-debian-')
					? digest('d')
					: tag.includes('b'.repeat(40))
						? digest('e')
						: null,
			anyCommit: true,
			names: ['RUNTIME_IMAGE'],
		});
		assert.equal(found.run.head_sha, 'b'.repeat(40));
	});

	it('finds no run when no refresh run published', async () => {
		const found = await findPublishedRun(runs, 'build-base-image.yml', {
			bakeFileAt: async () => hcl,
			resolve: () => null,
		});
		assert.equal(found, null);
	});
});

describe('planBasePins', () => {
	const newer = 'a'.repeat(40);
	const older = 'b'.repeat(40);
	const runs = [{ head_sha: newer }, { head_sha: older }];
	const pinOf = (changes) => changes.map((change) => [change.source, change.run.head_sha]);

	it('pins each base to the newest run that published it', async () => {
		const changes = await planBasePins(hcl, runs, {
			bakeFileAt: async () => hcl,
			resolve: (tag) => (tag.includes(newer) && !tag.includes('-debian-') ? null : digest('e')),
			contains: async () => true,
		});
		assert.deepEqual(pinOf(changes), [
			['RUNTIME_IMAGE', older],
			['DEBIAN_RUNTIME_IMAGE', newer],
		]);
		assert.match(changes[0].newest, new RegExp(`-${older}@${digest('e')}$`));
	});

	it('pins both bases to one run that published both', async () => {
		const changes = await planBasePins(hcl, runs, {
			bakeFileAt: async () => hcl,
			resolve: () => digest('e'),
			contains: async () => true,
		});
		assert.deepEqual(pinOf(changes), [
			['RUNTIME_IMAGE', newer],
			['DEBIAN_RUNTIME_IMAGE', newer],
		]);
	});

	it('leaves out a base that no run published', async () => {
		const changes = await planBasePins(hcl, runs, {
			bakeFileAt: async () => hcl,
			resolve: (tag) => (tag.includes('-debian-') ? digest('d') : null),
			contains: async () => true,
		});
		assert.deepEqual(pinOf(changes), [['DEBIAN_RUNTIME_IMAGE', newer]]);
	});
});

describe('baseRuns', () => {
	const [first, second, third] = ['1', '2', '3'].map((digit) => digit.repeat(40));
	// The commits of this test sort by their digit, the oldest first.
	const contains = async (older, newer) => older <= newer;
	const listed = (t, ...shas) =>
		t.mock.method(globalThis, 'fetch', async () =>
			Response.json({ workflow_runs: shas.map((sha) => ({ head_sha: sha })) }),
		);
	const shasOf = (runs) => runs.map((run) => run.head_sha);

	it('puts a run that the list misses at the place of its commit', async (t) => {
		listed(t, third, first);
		// An older build can end after the build of a newer commit.
		assert.deepEqual(shasOf(await baseRuns(second, { contains })), [third, second, first]);
		listed(t, second, first);
		assert.deepEqual(shasOf(await baseRuns(third, { contains })), [third, second, first]);
		listed(t, third, second);
		assert.deepEqual(shasOf(await baseRuns(first, { contains })), [third, second, first]);
	});

	it('keeps the list when it has the run', async (t) => {
		listed(t, third, second, first);
		assert.deepEqual(shasOf(await baseRuns(second, { contains })), [third, second, first]);
	});
});

describe('commitOf', () => {
	it('reads the master commit from the tag of a pin', () => {
		const commit = 'a'.repeat(40);
		assert.equal(commitOf(`n8nio/base:26.13.0-${commit}@${digest('b')}`), commit);
		assert.equal(commitOf(`n8nio/base:26.13.0-debian-${commit}@${digest('b')}`), commit);
		assert.equal(commitOf(`n8nio/node-pc:26.13.0-${commit}-dev@${digest('b')}`), commit);
	});

	it('returns null for a tag without a commit', () => {
		assert.equal(commitOf(`n8nio/base:26.13.0@${digest('b')}`), null);
	});
});

describe('renderBody', () => {
	it('lists each pin change and links the publish run', () => {
		const body = renderBody(
			[{ source: 'RUNTIME_IMAGE', pinned: 'n8nio/base:26@a', newest: 'n8nio/base:26-x@b' }],
			{ runUrl: 'https://github.com/n8n-io/n8n/actions/runs/2' },
		);
		assert.match(body, /\[publish run\]\(https:\/\/github\.com\/n8n-io\/n8n\/actions\/runs\/2\)/);
		assert.match(body, /\| `RUNTIME_IMAGE` \| `n8nio\/base:26@a` \| `n8nio\/base:26-x@b` \|/);
		assert.match(body, /\*\*Ready for auto-merge: yes\.\*\*/);
	});

	it('tells why a PR gets no backport labels', () => {
		const changes = [{ source: 'RUNTIME_IMAGE', pinned: 'a', newest: 'b' }];
		const runUrl = 'https://github.com/n8n-io/n8n/actions/runs/2';
		assert.match(
			renderBody(changes, { runUrl, otherBuild: ['RUNTIME_IMAGE'] }),
			/^\*\*Backport labels: no\.\*\* The Dockerfile of `RUNTIME_IMAGE` changed after the build of the old pin\./m,
		);
		assert.doesNotMatch(renderBody(changes, { runUrl }), /Backport labels/);
	});

	it('explains that the Node update pins all images together', () => {
		const body = renderBody([], {
			runUrl: 'https://github.com/n8n-io/n8n/actions/runs/2',
			node: true,
		});
		assert.match(body, /images of the Node update/);
		assert.match(body, /move to the new Node at once/);
	});
});

describe('rebuiltFromOther', () => {
	const [a, b] = ['a'.repeat(40), 'b'.repeat(40)];
	const change = (source, image, from = a, to = b) => ({
		source,
		pinned: `${image}:26.15.1-${from}@${digest('1')}`,
		newest: `${image}:26.15.1-${to}@${digest('2')}`,
	});
	const dirsAt = (trees) => async (commit) => new Map(Object.entries(trees[commit]));

	it('finds the pins whose Dockerfile directory changed between the two builds', async () => {
		const changes = [
			change('RUNTIME_IMAGE', 'n8nio/base'),
			change('N8N_BUILDER_IMAGE', 'n8nio/node-patched'),
			change('PC_BUILDER_IMAGE', 'n8nio/node-pc'),
		];
		const same = { 'n8n-base': 'x', 'node-pc': 'y' };
		assert.deepEqual(await rebuiltFromOther(changes, dirsAt({ [a]: same, [b]: same })), []);
		assert.deepEqual(
			await rebuiltFromOther(changes, dirsAt({ [a]: same, [b]: { ...same, 'n8n-base': 'z' } })),
			['RUNTIME_IMAGE'],
		);
		assert.deepEqual(
			await rebuiltFromOther(changes, dirsAt({ [a]: same, [b]: { ...same, 'node-pc': 'z' } })),
			['N8N_BUILDER_IMAGE', 'PC_BUILDER_IMAGE'],
		);
	});

	it('counts a pin that it cannot compare', async () => {
		const noCommit = {
			...change('RUNTIME_IMAGE', 'n8nio/base'),
			pinned: `n8nio/base:26.15.1@${digest('1')}`,
		};
		const trees = dirsAt({ [a]: {}, [b]: { 'n8n-base': 'x' } });
		assert.deepEqual(await rebuiltFromOther([noCommit], trees), ['RUNTIME_IMAGE']);
		const missing = [change('RUNTIME_IMAGE', 'n8nio/base', a, a)];
		assert.deepEqual(await rebuiltFromOther(missing, trees), ['RUNTIME_IMAGE']);
	});
});

describe('fetchWithRetry', () => {
	it('sends the request again after a network error', async (t) => {
		const ok = new Response('{}', { status: 200 });
		const fetch = t.mock.method(globalThis, 'fetch', async () => {
			if (fetch.mock.callCount() === 0) throw new TypeError('fetch failed');
			return ok;
		});
		assert.equal(await fetchWithRetry('https://api.github.com/x', { method: 'POST' }), ok);
		assert.equal(fetch.mock.callCount(), 2);
	});

	it('does not send the request again after another error', async (t) => {
		const fetch = t.mock.method(globalThis, 'fetch', async () => {
			throw new DOMException('The operation timed out.', 'TimeoutError');
		});
		await assert.rejects(fetchWithRetry('https://api.github.com/x'), { name: 'TimeoutError' });
		assert.equal(fetch.mock.callCount(), 1);
	});

	it('fails when the second request also fails', async (t) => {
		const fetch = t.mock.method(globalThis, 'fetch', async () => {
			throw new TypeError('fetch failed');
		});
		await assert.rejects(fetchWithRetry('https://api.github.com/x'), TypeError);
		assert.equal(fetch.mock.callCount(), 2);
	});
});

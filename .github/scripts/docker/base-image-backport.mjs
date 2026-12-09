#!/usr/bin/env node
/**
 * Decides the backport labels of a pin PR.
 *
 * The refresh PRs carry `Backport to Beta` and `Backport to Stable`, so
 * backport.yml copies them to the release branches and auto-merges the copies.
 * Most pins point to images of other publishers, and a copy of the pin is
 * correct on any branch. The pins of the images that n8n builds (n8nio/base,
 * n8nio/node-pc, n8nio/node-patched) point to an image that master built from
 * its Dockerfiles at one commit. Such a pin is correct on a release branch only
 * when the Dockerfiles of the image are the same there. Otherwise the PR does
 * not get the label of that branch, and the PR body tells why.
 *
 * Usage: node base-image-backport.mjs --labels <comma-separated> [--body <file>]
 * Compares docker/docker-bake.hcl in the working tree with HEAD. Writes
 * labels=<comma-separated>, dropped-labels=<comma-separated> and
 * dropped=<sentence> to $GITHUB_OUTPUT, and adds a
 * note to the body file when it drops a label.
 *
 * Usage: node base-image-backport.mjs --check --base <commit>
 * The CI check of a PR, on any branch: for each pin of an image that n8n built
 * that changed since <commit>, the Dockerfiles of the image at its build commit
 * must be the same as at HEAD. Otherwise the script fails.
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

// The CI check runs this script on release branches too, so it imports no other refresh script.
import { listRemoteTagsWithCommits } from '../github-helpers.mjs';

const BAKE_FILE = 'docker/docker-bake.hcl';

/** The backport labels and their release tracks, as in compute-backport-targets.mjs. */
export const BACKPORT_TRACKS = { 'Backport to Beta': 'beta', 'Backport to Stable': 'stable' };

/** The master commit in the tag of a pin that n8n published (`-<sha>@` or `-<sha>-dev@`), or null. */
export const commitOf = (ref) => /-([0-9a-f]{40})(?:-dev)?@/.exec(ref)?.[1] ?? null;

/** The directories of the Dockerfiles of each image that n8n builds. */
export const IMAGE_DIRS = {
	'n8nio/base': ['docker/images/n8n-base'],
	'n8nio/node-pc': ['docker/images/node-pc'],
	'n8nio/node-patched': ['docker/images/node-pc'],
};

/** The pinned images of the bake file: name -> ref. */
export function readPins(hcl) {
	const pins = new Map();
	const pattern = /^variable "([A-Z0-9_]+)" \{\s*default = "([^"]+@sha256:[0-9a-f]{64})"/gm;
	for (const [, name, ref] of hcl.matchAll(pattern)) pins.set(name, ref);
	return pins;
}

/** The pins that changed between two versions of the bake file. */
export function changedPins(before, after) {
	const old = readPins(before);
	return [...readPins(after)]
		.filter(([name, ref]) => old.get(name) !== ref)
		.map(([name, ref]) => ({ source: name, pinned: old.get(name) ?? null, newest: ref }));
}

/**
 * The builds of the images that n8n built, for the pins in `changes`: the
 * commit that master built them from, and the directories of their Dockerfiles.
 */
export function buildsOf(changes) {
	const builds = new Map();
	for (const { source, newest } of changes) {
		const commit = commitOf(newest);
		const dirs = IMAGE_DIRS[newest.split(':')[0]];
		if (!commit || !dirs) continue;
		for (const dir of dirs) {
			const key = `${commit} ${dir}`;
			const build = builds.get(key) ?? { commit, dir, sources: [] };
			build.sources.push(source);
			builds.set(key, build);
		}
	}
	return [...builds.values()];
}

/** The changed pins of an image that n8n builds whose tag has no build commit. */
export function unreadablePins(changes) {
	return changes
		.filter(({ newest }) => IMAGE_DIRS[newest.split(':')[0]] && !commitOf(newest))
		.map(({ source }) => source);
}

const RELEASE_TAG = /^n8n@(\d+)\.(\d+)\.(\d+)$/;

/**
 * The release branch of each track: the highest release tag at the commit of
 * the track tag gives the branch (n8n@3.5.4 -> release-candidate/3.5.x). The
 * refresh runs without node_modules, so it cannot use resolveRcBranchForTrack,
 * which needs semver.
 */
export function releaseBranches(tagToSha) {
	const branches = {};
	for (const track of Object.values(BACKPORT_TRACKS)) {
		const sha = tagToSha.get(track);
		const [newest] = [...tagToSha]
			.filter(([tag, tagSha]) => sha && tagSha === sha && RELEASE_TAG.test(tag))
			.map(([tag]) => RELEASE_TAG.exec(tag).slice(1).map(Number))
			.sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
		branches[track] = newest ? `release-candidate/${newest[0]}.${newest[1]}.x` : null;
	}
	return branches;
}

/**
 * Splits `labels` into the labels that the PR keeps and the labels that it
 * drops. A backport label drops when a build in `builds` used other Dockerfiles
 * than its release branch has. `sameDir(commit, branch, dir)` compares them.
 * Without a release branch, nothing can be compared, so the label also drops:
 * backport.yml reads the tags in another way and can still find a branch.
 */
export function backportLabels(labels, builds, { branches, sameDir }) {
	const kept = [];
	const dropped = [];
	for (const label of labels) {
		if (!Object.hasOwn(BACKPORT_TRACKS, label) || builds.length === 0) {
			kept.push(label);
			continue;
		}
		const track = BACKPORT_TRACKS[label];
		const branch = branches[track];
		const differ = branch
			? builds.filter(({ commit, dir }) => !sameDir(commit, branch, dir))
			: builds;
		if (differ.length === 0) kept.push(label);
		else dropped.push({ label, track, branch, builds: differ });
	}
	return { kept, dropped };
}

/** One sentence for each dropped label. */
export function renderDropped(dropped) {
	return dropped
		.map(({ label, track, branch, builds }) => {
			if (!branch) {
				return `No \`${label}\`: the \`${track}\` tag gives no release branch, so the Dockerfiles cannot be compared.`;
			}
			const dirs = [...new Set(builds.map(({ dir }) => `\`${dir}\``))].join(' and ');
			const commits = [...new Set(builds.map(({ commit }) => `\`${commit.slice(0, 7)}\``))];
			return `No \`${label}\`: ${dirs} on \`${branch}\` is not the same as at ${commits.join(' and ')}, where master built the pinned images.`;
		})
		.join(' ');
}

/** The builds whose directory differs: one sentence for each directory and commit. */
export function renderMismatches(builds) {
	return builds.map(
		({ commit, dir, sources }) =>
			`${sources.map((source) => `\`${source}\``).join(', ')}: master built the image from \`${dir}\` at \`${commit.slice(0, 7)}\`, which is not the same as in this PR. Pin an image that master built from the same Dockerfiles.`,
	);
}

const gitFetch = (refspec) =>
	execFileSync('git', ['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', refspec]);

/** Whether `dir` is the same at two commits. */
function sameAt(commit, ref, dir) {
	try {
		execFileSync('git', ['diff', '--quiet', commit, ref, '--', dir]);
		return true;
	} catch (error) {
		if (error.status === 1) return false;
		throw error;
	}
}

/** Whether `dir` is the same at `commit` and on `branch` of origin. */
export function sameDir(commit, branch, dir) {
	const ref = `refs/remotes/origin/${branch}`;
	gitFetch(commit);
	gitFetch(`+refs/heads/${branch}:${ref}`);
	return sameAt(commit, ref, dir);
}

/** The CI check: fails when a changed pin points to an image from other Dockerfiles. */
function check(base) {
	const before = execFileSync('git', ['show', `${base}:${BAKE_FILE}`], { encoding: 'utf8' });
	const after = execFileSync('git', ['show', `HEAD:${BAKE_FILE}`], { encoding: 'utf8' });
	const changes = changedPins(before, after);
	const builds = buildsOf(changes);
	const mismatches = builds.filter(({ commit, dir }) => {
		gitFetch(commit);
		return !sameAt(commit, 'HEAD', dir);
	});
	for (const text of renderMismatches(mismatches))
		console.log(`::error file=${BAKE_FILE}::${text}`);
	// Without the build commit, the check cannot compare the Dockerfiles.
	const unreadable = unreadablePins(changes);
	for (const source of unreadable) {
		console.log(
			`::error file=${BAKE_FILE}::\`${source}\`: the tag has no build commit (<version>-<commit>), so the check cannot compare the Dockerfiles.`,
		);
	}
	console.log(
		builds.length === 0
			? 'No pin of an image that n8n builds changed.'
			: `${builds.length - mismatches.length} of ${builds.length} builds match the Dockerfiles of this PR.`,
	);
	if (mismatches.length > 0 || unreadable.length > 0) process.exitCode = 1;
}

async function main() {
	const { values } = parseArgs({
		options: {
			labels: { type: 'string', default: '' },
			body: { type: 'string' },
			check: { type: 'boolean', default: false },
			base: { type: 'string' },
		},
	});
	if (values.check) {
		if (!values.base) throw new Error('--check needs --base <commit>');
		return check(values.base);
	}
	const labels = values.labels
		.split(',')
		.map((label) => label.trim())
		.filter(Boolean);
	const before = execFileSync('git', ['show', `HEAD:${BAKE_FILE}`], { encoding: 'utf8' });
	const builds = buildsOf(changedPins(before, readFileSync(BAKE_FILE, 'utf8')));
	const backport = labels.some((label) => BACKPORT_TRACKS[label]) && builds.length > 0;
	let branches = {};
	if (backport) {
		// Without the tags, a label could copy the pins to a branch with other Dockerfiles.
		const tagToSha = listRemoteTagsWithCommits();
		if (tagToSha.size === 0) throw new Error('git ls-remote --tags origin returned no tags');
		branches = releaseBranches(tagToSha);
	}
	const { kept, dropped } = backportLabels(labels, builds, { branches, sameDir });
	const text = renderDropped(dropped);

	console.log(`Labels: ${kept.join(', ') || 'none'}`);
	if (text) {
		console.log(text);
		if (values.body) {
			appendFileSync(
				values.body,
				`\n### Backport\n\n${text} A copy of this PR on that branch would pin images that other Dockerfiles built. A person decides how the branch gets the fix.\n`,
			);
		}
	}
	if (process.env.GITHUB_OUTPUT) {
		const droppedLabels = dropped.map(({ label }) => label).join(',');
		appendFileSync(
			process.env.GITHUB_OUTPUT,
			`labels=${kept.join(',')}\ndropped-labels=${droppedLabels}\ndropped=${text}\n`,
		);
	}
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();

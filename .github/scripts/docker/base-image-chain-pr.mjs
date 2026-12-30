#!/usr/bin/env node
/**
 * Prepares the next pin PR of a base image chain, after master published our
 * own images.
 *
 * A refresh PR that changes ALPINE_IMAGE or DEBIAN_IMAGE makes master publish
 * new base and builder images. A second PR pins the images of each workflow
 * (see docker/AGENTS.md). The Node PR changes NODE_VERSION, which sets the
 * tags of both bases and all builders. The script reads the images that master
 * tagged, and updates their pins in docker/docker-bake.hcl. For the Node PR, one
 * PR pins the images of both workflows when both published, so the Alpine and
 * the Debian images move to the new Node together. For the bases, the pin
 * state starts the PR: a base pin that lags its OS pin (see baseLag). For the
 * Node builders and the Node PR, the subject of the commit starts it.
 *
 * Usage: node base-image-chain-pr.mjs --workflow <file> --sha <commit>
 *   --subject <commit subject> --run-url <url> --body <file> [--any-commit]
 * Writes changed=true|false, title=<PR title>, branch=<PR branch>,
 * auto-merge=true|false, auto-merge-reason (empty) and labels=<the backport labels
 * in PR_LABELS, or empty: see rebuiltFromOther> to $GITHUB_OUTPUT, and the PR body to
 * $GITHUB_STEP_SUMMARY. A chain PR is ready for auto-merge: it pins images that
 * master built from merged PRs.
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { readNodeVersion } from '../resolve-node-version.mjs';
import { distroOf, readPin, readVariable } from './base-image-candidates.mjs';
import { GROUPS, autoMergeOutput, renderAutoMerge, updatePins } from './base-image-pin-pr.mjs';

const BAKE_FILE = 'docker/docker-bake.hcl';

/**
 * Older builds took the Node version in the base tag from the runtime pin.
 * Their Alpine and Debian pins were for other stages, not the runtime.
 */
export function baseSourcePin(hcl, source) {
	const tags = source === 'DEBIAN_IMAGE' ? 'BASE_DEBIAN_TAGS' : 'BASE_TAGS';
	const legacy = new RegExp(`tags\\(${tags},[^\\n]*_version\\((\\w+)\\)`).exec(hcl)?.[1];
	const name = legacy ?? source;
	return hcl.includes(`variable "${name}"`) ? readPin(hcl, name) : null;
}

/** Trivy uses this hint only when it cannot detect the OS in the image. */
export function baseDistro(hcl, source) {
	const pin = baseSourcePin(hcl, source);
	return pin ? distroOf(`${pin.repository}:${pin.tag.replace(/-dev$/, '')}`) : null;
}

/**
 * The `n8nio/base` pins, the OS pin that each one builds from, and the build
 * args of the base that upgrade OS packages (see base-image-upgrades.mjs).
 */
export const BASE_PINS = [
	{ pin: 'RUNTIME_IMAGE', source: 'ALPINE_IMAGE', args: ['ALPINE_UPGRADES'] },
	{
		pin: 'DEBIAN_RUNTIME_IMAGE',
		source: 'DEBIAN_IMAGE',
		args: ['DEBIAN_SNAPSHOT', 'DEBIAN_UPGRADES'],
	},
];

/**
 * Whether a base pin lags its OS pin: the OS pin in the bake file at the
 * commit in the tag of the base is not the current OS pin, or a build arg of
 * the base that upgrades OS packages changed. A base pin without a commit in
 * its tag lags. `bakeAt(sha)` returns the bake file at a commit. `built` is
 * that bake file, or null. The chain, the alerts, the rebuild and the report
 * use this one check.
 */
export async function baseLag(hcl, { pin, source, args = [] }, bakeAt) {
	const commit = commitOf(readPin(hcl, pin).ref);
	const built = commit ? await bakeAt(commit) : null;
	const lags =
		!built ||
		baseSourcePin(built, source)?.ref !== readPin(hcl, source).ref ||
		args.some((arg) => readVariable(built, arg) !== readVariable(hcl, arg));
	return { lags, built };
}

/** The base pins that lag their OS pin (see baseLag). */
export async function laggingBases(hcl, bakeAt) {
	const lagging = [];
	for (const spec of BASE_PINS) {
		if ((await baseLag(hcl, spec, bakeAt)).lags) lagging.push(spec.pin);
	}
	return lagging;
}

export const BASE_WORKFLOW = 'build-base-image.yml';

/** For each publishing workflow, the PR title and the pins of the images it tagged. */
export const CHAIN = {
	[BASE_WORKFLOW]: {
		title: 'build: Pin the base images that master published',
		pins: (hcl, sha) => [
			{ name: 'RUNTIME_IMAGE', tag: `n8nio/base:${readNodeVersion(hcl)}-${sha}` },
			{ name: 'DEBIAN_RUNTIME_IMAGE', tag: `n8nio/base:${readNodeVersion(hcl)}-debian-${sha}` },
		],
	},
	'build-node-pc-image.yml': {
		title: 'build: Pin the Node builder images that master published',
		pins: (hcl, sha) => [
			{ name: 'N8N_BUILDER_IMAGE', tag: `n8nio/node-patched:${readNodeVersion(hcl)}-${sha}-dev` },
			{
				name: 'N8N_DEBIAN_BUILDER_IMAGE',
				tag: `n8nio/node-patched:${readNodeVersion(hcl)}-debian-${sha}-dev`,
			},
			{ name: 'PC_BUILDER_IMAGE', tag: `n8nio/node-pc:${readNodeVersion(hcl)}-${sha}-dev` },
		],
	},
};

/**
 * The titles of the refresh PRs, also the Node PR (`build: Update Node to <version>`).
 * Only their merge commits continue a chain.
 */
export const REFRESH_TITLES = Object.values(GROUPS);

export const isRefreshCommit = (subject) =>
	REFRESH_TITLES.some((title) => subject.startsWith(title));

/** The merge of the Node PR, which changes the inputs of every chain workflow. */
export const isNodeCommit = (subject) => subject.startsWith(`${GROUPS.node} `);

/**
 * What a publish run of `workflow` asks the chain to do: `node` for the merge
 * of the Node PR, `pin` to plan the pins of the workflow, or null. For the
 * bases, the pin state decides: the chain continues while a base pin lags its
 * OS pin (see baseLag). An edited PR title or a merge group then does not stop
 * the chain. The Node PR and the Node builders have no OS pin to compare, so
 * the commit subject decides for them.
 */
export async function chainAction({ workflow, subject, anyCommit = false, hcl, bakeAt }) {
	if (anyCommit) return 'pin';
	if (isNodeCommit(subject)) return 'node';
	if (workflow === BASE_WORKFLOW)
		return (await laggingBases(hcl, bakeAt)).length > 0 ? 'pin' : null;
	return isRefreshCommit(subject) ? 'pin' : null;
}

/** The branch of the chain PR of one workflow. */
export const chainBranchOf = (workflow) =>
	`base-image-refresh/chain-${workflow.replace(/\.yml$/, '')}`;

/** The chain PR of the Node PR: one PR for the images of every chain workflow. */
export const NODE_CHAIN = {
	title: 'build: Pin the images of the Node update that master published',
	branch: 'base-image-refresh/chain-node',
};

/** The master commit in the tag of a pin that n8n published (`-<sha>@` or `-<sha>-dev@`), or null. */
export const commitOf = (ref) => /-([0-9a-f]{40})(?:-dev)?@/.exec(ref)?.[1] ?? null;

/** The directory in docker/images of the Dockerfile of each image that n8n builds. */
const IMAGE_DIRS = {
	'n8nio/base': 'n8n-base',
	'n8nio/node-patched': 'node-pc',
	'n8nio/node-pc': 'node-pc',
};

/**
 * The pins whose new image comes from another Dockerfile than the old image. A
 * release branch must not get such an image from an automatic backport, because
 * its own Dockerfiles can depend on the old one. A pin that has no commit in its
 * tag cannot be compared, so it counts too. `dirsAt(sha)` returns the tree SHA
 * of each directory in docker/images at a commit.
 */
export async function rebuiltFromOther(changes, dirsAt) {
	const treeOf = async (ref) => {
		const commit = commitOf(ref);
		return commit ? (await dirsAt(commit)).get(IMAGE_DIRS[ref.split(':')[0]]) : undefined;
	};
	const other = [];
	for (const { source, pinned, newest } of changes) {
		const before = await treeOf(pinned);
		if (!before || before !== (await treeOf(newest))) other.push(source);
	}
	return other;
}

/** The start of the line of a PR body that tells that the PR gets no backport labels. */
export const NO_BACKPORT = '**Backport labels: no.**';

/** The lines of the PR body for the pins of rebuiltFromOther. */
export const renderNoBackport = (otherBuild) =>
	otherBuild.length === 0
		? []
		: [
				`${NO_BACKPORT} The Dockerfile of ${otherBuild.map((name) => `\`${name}\``).join(', ')} changed after the build of the old pin. A person decides how the release branches get the new images.`,
				'',
			];

/** The GITHUB_OUTPUT line with the backport labels of the PR. */
export const labelsOutput = (otherBuild) =>
	`labels=${otherBuild.length === 0 ? (process.env.PR_LABELS ?? '') : ''}\n`;

/**
 * The pins to change. `publishedHcl` is the bake file at `sha`: the tags use
 * its versions, because master can change them after the run. `resolve`
 * returns the digest of a tag, or null when the run did not publish it (its
 * inputs did not change). `contains(older, newer)` tells whether master reached
 * `older` before `newer`, so a late run never moves a pin back to an older image.
 */
export async function planPins(hcl, workflow, sha, { publishedHcl = hcl, resolve, contains }) {
	const changes = [];
	for (const { name, tag } of CHAIN[workflow].pins(publishedHcl, sha)) {
		const digest = resolve(tag);
		if (!digest) continue;
		const pinned = readPin(hcl, name).ref;
		const newest = `${tag}@${digest}`;
		if (pinned === newest) continue;
		const pinnedCommit = commitOf(pinned);
		if (pinnedCommit && !(await contains(pinnedCommit, sha))) continue;
		changes.push({ source: name, pinned, newest });
	}
	return changes;
}

/**
 * The newest run that published at least one image of the chain, with the bake
 * file at its commit. Only the merge of a refresh PR counts, unless `anyCommit`.
 * A run publishes nothing when the inputs of its images did not change, and
 * must not hide an older run whose chain stopped. `names` limits the check to
 * these pins. `runs` are the publish runs on master, the newest first.
 */
export async function findPublishedRun(
	runs,
	workflow,
	{ bakeFileAt: bakeAt, resolve, anyCommit = false, names },
) {
	for (const run of runs) {
		if (!anyCommit && !isRefreshCommit(run.head_commit?.message.split('\n')[0] ?? '')) continue;
		const publishedHcl = await bakeAt(run.head_sha);
		const tags = CHAIN[workflow]
			.pins(publishedHcl, run.head_sha)
			.filter(({ name }) => !names || names.includes(name))
			.map(({ tag }) => tag);
		if (tags.some((tag) => resolve(tag))) return { run, publishedHcl };
	}
	return null;
}

/**
 * The base pins to change: for each base pin, the image of the newest run that
 * published it. A run can publish only one base, so the run that starts the
 * chain does not decide alone: the chain PR keeps the newest image of each
 * base, and a late run does not replace a newer one. Each change names its `run`.
 */
export async function planBasePins(hcl, runs, { bakeFileAt: bakeAt, resolve, contains }) {
	const changes = [];
	for (const { pin } of BASE_PINS) {
		const found = await findPublishedRun(runs, BASE_WORKFLOW, {
			bakeFileAt: bakeAt,
			resolve,
			anyCommit: true,
			names: [pin],
		});
		if (!found) continue;
		const { run, publishedHcl } = found;
		const planned = await planPins(hcl, BASE_WORKFLOW, run.head_sha, {
			publishedHcl,
			resolve,
			contains,
		});
		changes.push(
			...planned.filter(({ source }) => source === pin).map((change) => ({ ...change, run })),
		);
	}
	return changes;
}

/**
 * The pins of the Node PR at `sha`: the images of every chain workflow. While
 * one workflow has not published yet, `missing` lists its tags and there is no
 * change, so the next workflow run opens the PR.
 */
export async function planNodeChain(hcl, sha, { publishedHcl = hcl, resolve, contains }) {
	const missing = Object.values(CHAIN)
		.flatMap(({ pins }) => pins(publishedHcl, sha))
		.map(({ tag }) => tag)
		.filter((tag) => !resolve(tag));
	if (missing.length > 0) return { changes: [], missing };
	const changes = [];
	for (const workflow of Object.keys(CHAIN)) {
		changes.push(...(await planPins(hcl, workflow, sha, { publishedHcl, resolve, contains })));
	}
	return { changes, missing };
}

/** The Markdown body of the chain PR. */
export function renderBody(changes, { runUrl, node = false, otherBuild = [] }) {
	const intro = node
		? `Master published the images of the Node update ([publish run](${runUrl})). This PR pins them together, so the Alpine and the Debian images move to the new Node at once, as \`docker/AGENTS.md\` describes.`
		: `Master published new images of the base image chain ([publish run](${runUrl})). This PR pins them, as \`docker/AGENTS.md\` describes.`;
	return [
		intro,
		'',
		renderAutoMerge({ ready: true, reasons: [] }),
		'',
		...renderNoBackport(otherBuild),
		'| Pin | From | To |',
		'| --- | --- | --- |',
		...changes.map(
			({ source, pinned, newest }) => `| \`${source}\` | \`${pinned}\` | \`${newest}\` |`,
		),
		'',
		'_Opened by `sec-base-image-refresh.yml`._',
		'',
	].join('\n');
}

/** The digest of a tag, or null when the registry does not have the tag. */
export function resolveDigest(tag) {
	try {
		const out = execFileSync(
			'docker',
			['buildx', 'imagetools', 'inspect', tag, '--format', '{{json .Manifest}}'],
			{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
		);
		return JSON.parse(out).digest ?? null;
	} catch (error) {
		// The run did not publish the tag. Any other error stops the job, so a person can run it again.
		if (/: not found\b/.test(String(error.stderr ?? ''))) return null;
		throw error;
	}
}

/**
 * fetch, and once more after a network error. On the runners, a request after
 * a long step can go out on a keep-alive connection that the server already closed.
 */
export async function fetchWithRetry(url, init) {
	try {
		return await fetch(url, init);
	} catch (error) {
		// fetch rejects with a TypeError for network errors. A timeout is not a TypeError.
		if (!(error instanceof TypeError)) throw error;
		return await fetch(url, init);
	}
}

/** A GET request to the GitHub REST API of this repository. */
export async function github(path, accept) {
	const {
		GITHUB_API_URL = 'https://api.github.com',
		GITHUB_REPOSITORY,
		GITHUB_TOKEN,
	} = process.env;
	const response = await fetchWithRetry(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
		headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept },
		signal: AbortSignal.timeout(30_000),
	});
	if (!response.ok) throw new Error(`${path} returned ${response.status}`);
	return response;
}

/** Whether `newer` contains `older` on master, from the GitHub compare API. */
export async function contains(older, newer) {
	const response = await github(`compare/${older}...${newer}`, 'application/vnd.github+json');
	const { status } = await response.json();
	return status === 'ahead' || status === 'identical';
}

/** The bake file at a commit. */
export async function bakeFileAt(sha) {
	const response = await github(
		`contents/${BAKE_FILE}?ref=${sha}`,
		'application/vnd.github.raw+json',
	);
	return await response.text();
}

/** The tree SHA of each directory in docker/images at a commit. */
export async function imageDirsAt(sha) {
	const response = await github(`contents/docker/images?ref=${sha}`, 'application/vnd.github+json');
	return new Map((await response.json()).map((entry) => [entry.name, entry.sha]));
}

/**
 * The successful publish runs of the bases on master, the newest first. The
 * list can miss the run of `sha` that just ended. That run is not always the
 * newest, because an older build can end last, so its commit gives its place.
 */
export async function baseRuns(sha, { contains: isBefore = contains } = {}) {
	const response = await github(
		`actions/workflows/${BASE_WORKFLOW}/runs?branch=master&event=push&status=success&per_page=20`,
		'application/vnd.github+json',
	);
	const { workflow_runs: runs } = await response.json();
	if (runs.some((run) => run.head_sha === sha)) return runs;
	let index = 0;
	while (index < runs.length && !(await isBefore(runs[index].head_sha, sha))) index++;
	return runs.toSpliced(index, 0, { head_sha: sha });
}

async function main() {
	const { values } = parseArgs({
		options: {
			workflow: { type: 'string' },
			sha: { type: 'string' },
			subject: { type: 'string', default: '' },
			'run-url': { type: 'string' },
			body: { type: 'string' },
			'any-commit': { type: 'boolean', default: false },
		},
	});
	if (!CHAIN[values.workflow] || !/^[0-9a-f]{40}$/.test(values.sha ?? '') || !values.body) {
		throw new Error('--workflow, --sha <full commit SHA> and --body are required');
	}

	const hcl = readFileSync(BAKE_FILE, 'utf8');
	const action = await chainAction({
		workflow: values.workflow,
		subject: values.subject,
		anyCommit: values['any-commit'],
		hcl,
		bakeAt: bakeFileAt,
	});
	const node = action === 'node';
	const { title, branch } = node
		? NODE_CHAIN
		: { title: CHAIN[values.workflow].title, branch: chainBranchOf(values.workflow) };
	let changes = [];
	let otherBuild = [];
	if (action) {
		// Each workflow run of the Node PR checks the same tags, so resolve each tag once.
		const digests = new Map();
		const resolve = (tag) => {
			if (!digests.has(tag)) digests.set(tag, resolveDigest(tag));
			return digests.get(tag);
		};
		const deps = { publishedHcl: await bakeFileAt(values.sha), resolve, contains };
		if (node) {
			const plan = await planNodeChain(hcl, values.sha, deps);
			changes = plan.changes;
			if (plan.missing.length > 0)
				console.log(`The Node update waits for: ${plan.missing.join(', ')}`);
		} else if (values.workflow === BASE_WORKFLOW) {
			changes = await planBasePins(hcl, await baseRuns(values.sha), {
				bakeFileAt,
				resolve,
				contains,
			});
		} else {
			changes = await planPins(hcl, values.workflow, values.sha, deps);
		}
		if (changes.length > 0) {
			writeFileSync(BAKE_FILE, updatePins(hcl, changes));
			otherBuild = await rebuiltFromOther(changes, imageDirsAt);
			const body = renderBody(changes, { runUrl: values['run-url'], node, otherBuild });
			writeFileSync(values.body, body);
			if (process.env.GITHUB_STEP_SUMMARY)
				appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## The chain PR\n\n${body}`);
		}
		console.log(
			`${node ? 'Node update' : values.workflow}: ${changes.map((change) => change.source).join(', ') || 'no pin to change'}`,
		);
	} else {
		console.log(`Skip: ${values.sha} continues no chain.`);
	}

	if (process.env.GITHUB_OUTPUT) {
		appendFileSync(
			process.env.GITHUB_OUTPUT,
			`changed=${changes.length > 0}\ntitle=${title}\nbranch=${branch}\n${autoMergeOutput({ ready: changes.length > 0, reasons: [] })}${labelsOutput(otherBuild)}`,
		);
	}
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();

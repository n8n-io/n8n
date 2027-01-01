#!/usr/bin/env node
/**
 * Plans the Slack alerts of a base image refresh run from the result of
 * base-image-candidates.mjs.
 *
 * An alert tells the Security team that the refresh needs a person: a
 * publisher check failed, a publish time stays missing, a version update is
 * necessary, a finding stays fixable for 7 days without a new digest, a
 * manual run skipped the upstream gate, a refresh PR has failed checks, the
 * daily, the review, the Node, the Python, the rebuild or an upgrades PR waits for a review
 * or stays open for 48 hours, a merged refresh PR has a backport that stopped
 * or no backport, a chain stops for 48 hours after master published its images, a newer
 * Node version waits for 3 days (48 hours for a security release) because a
 * Node pin does not publish its tag, or a newer Python version waits for 3 days
 * because a Python pin does not publish its tag. The state file of the last
 * run keeps the first time that a run saw each finding, and the last time of
 * each alert. An alert repeats every 7 days while its cause stays. A failed
 * publisher check alerts on each run.
 *
 * The same message lists the refresh PRs that merged since the last run, with
 * the state of their backports, because no person merges most of them.
 *
 * Usage: node base-image-alerts.mjs --candidates <json> --state-out <json>
 *   --text <file> [--state <json>] [--actor <login>] [--manual]
 * Writes alert=true|false to $GITHUB_OUTPUT, and the alert text to
 * $GITHUB_STEP_SUMMARY.
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { readNodeVersion } from '../resolve-node-version.mjs';
import { NODE_PINS, gateHoursOf, readPin, readVariable } from './base-image-candidates.mjs';
import { UPGRADE_TARGETS, parseUpgrades } from './base-image-upgrades.mjs';
import { READY_LINE } from './base-image-pin-pr.mjs';
import {
	BASE_WORKFLOW,
	CHAIN,
	NODE_CHAIN,
	NO_BACKPORT,
	bakeFileAt,
	chainBranchOf,
	contains,
	findPublishedRun,
	github,
	laggingBases,
	planBasePins,
	planPins,
	resolveDigest,
} from './base-image-chain-pr.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
export const REPEAT_MS = 7 * DAY_MS;
export const STALE_MS = 7 * DAY_MS;
export const WAIT_MS = 2 * DAY_MS;
export const NODE_WAIT_MS = 3 * DAY_MS;
/** A merged refresh PR older than this gets alerts only for its open backports. */
export const BACKPORT_WINDOW_MS = 14 * DAY_MS;

const REFRESH_BRANCH = 'base-image-refresh/';
export const DAILY_BRANCH = `${REFRESH_BRANCH}daily`;
export const REVIEW_BRANCH = `${REFRESH_BRANCH}review`;
export const NODE_BRANCH = `${REFRESH_BRANCH}node`;
export const PYTHON_BRANCH = `${REFRESH_BRANCH}python`;
export const REBUILD_BRANCH = `${REFRESH_BRANCH}rebuild`;

/** The branch of the upgrades PR of each group of UPGRADE_TARGETS. */
const UPGRADES_BRANCHES = {
	base: `${REFRESH_BRANCH}upgrades`,
	runners: `${REFRESH_BRANCH}runners-upgrades`,
};

/** The branch of the PR that upgrades the packages of an OS image, or undefined without upgrades. */
export const upgradesBranchOf = (source) =>
	UPGRADES_BRANCHES[UPGRADE_TARGETS.find((target) => target.source === source)?.group];

/** The PRs that get the open-PR alert. The chain alert covers the chain PRs. */
const OPEN_ALERT_BRANCHES = new Set([
	DAILY_BRANCH,
	REVIEW_BRANCH,
	NODE_BRANCH,
	PYTHON_BRANCH,
	REBUILD_BRANCH,
	...Object.values(UPGRADES_BRANCHES),
]);

/** Whether the body of a refresh PR tells that it is ready for auto-merge. */
export const isReady = (body) => (body ?? '').includes(READY_LINE);

/** The branch of the PR that pins a ready result. */
export const branchOf = (result) =>
	({ daily: DAILY_BRANCH, review: REVIEW_BRANCH, node: NODE_BRANCH, python: PYTHON_BRANCH })[
		result.group ?? (result.autoMerge ? 'daily' : 'review')
	];

/** The PR of a group in the alert text. */
const PR_NAMES = { node: 'Node', python: 'Python' };

/** The run summary lists all the findings. An alert lists the first ones. */
const MAX_LISTED = 10;

const linkOf = ({ url, number }) => `<${url}|#${number}>`;

const shortBranch = (branch) => branch.replace('release-candidate/', '');

const digestOf = (ref) => ref.split('@')[1].slice(0, 'sha256:'.length + 12);

const unique = (findings) => [
	...new Map(findings.map((finding) => [`${finding.id} ${finding.pkg}`, finding])).values(),
];

/**
 * The Node pins and the images that n8n builds from them. The tag of each
 * starts with its Node version.
 */
export const NODE_VERSION_PINS = [
	...NODE_PINS,
	'RUNTIME_IMAGE',
	'DEBIAN_RUNTIME_IMAGE',
	'N8N_BUILDER_IMAGE',
	'N8N_DEBIAN_BUILDER_IMAGE',
	'PC_BUILDER_IMAGE',
];

/** The Node pins whose tag is not on NODE_VERSION. */
export function nodeMismatch(hcl) {
	const version = readNodeVersion(hcl);
	const lagging = NODE_VERSION_PINS.filter(
		(name) => !readPin(hcl, name).tag.startsWith(`${version}-`),
	);
	return { version, lagging };
}

/**
 * The alerts and the news of one run, and the state for the next run. `state` is the state
 * of the last run, or an empty object. `prs` are the open refresh PRs,
 * `chains` the newest publish of each chain workflow (see collectChains),
 * `node` the Node pins that are not on NODE_VERSION (see nodeMismatch),
 * `merged.prs` the merged refresh PRs with their backports (see
 * collectMerged; without `prs`, the lookup failed), and `covered` maps each OS image to the packages that the upgrades lists
 * cover (see upgradesCovered).
 */
export function planAlerts(
	results,
	state,
	{
		now,
		manual = false,
		actor,
		prs = [],
		chains = [],
		node = null,
		covered = new Map(),
		merged = {},
	},
) {
	const iso = new Date(now).toISOString();
	const lastAlert = state.lastAlert ?? {};
	const next = {
		findings: {},
		noPublishTime: {},
		nodeCheckFailed: 0,
		pythonCheckFailed: 0,
		lastAlert: {},
	};
	const alerts = [];

	// Repeats an alert every 7 days while its cause stays.
	const due = (key) => {
		const last = lastAlert[key];
		if (last && now - Date.parse(last) < REPEAT_MS) {
			next.lastAlert[key] = last;
			return false;
		}
		next.lastAlert[key] = iso;
		return true;
	};
	// Keeps the time of an alert that this run cannot check, so that it does not repeat early.
	const keepLastAlert = (key) => {
		if (lastAlert[key]) next.lastAlert[key] = lastAlert[key];
	};

	for (const result of results) {
		const { source } = result;

		// A fallback pins an earlier digest, so the newest digest that failed is in notPinned.
		const newest = result.notPinned
			? { ...result.notPinned, publisher: { error: result.notPinned.error } }
			: result;
		const pinNote = result.notPinned
			? 'The refresh pins an earlier digest of the tag instead.'
			: 'The refresh opens no PR for it.';

		// A Node pin that waits for another Node pin gets no alert of its own.
		if (newest.status === 'unverified' && !result.heldBy) {
			const error = newest.publisher?.error ? `: ${newest.publisher.error}` : '';
			alerts.push(
				`\`${source}\`: the publisher check failed for \`${digestOf(newest.newest)}…\`${error}. ${pinNote}`,
			);
		}

		// Count by source: the newest digest can change from run to run.
		if (newest.status === 'no-publish-time' && !result.heldBy) {
			const runs = (state.noPublishTime?.[source] ?? 0) + 1;
			next.noPublishTime[source] = runs;
			if (runs >= 2 && due(`no-publish-time ${source}`)) {
				alerts.push(
					`\`${source}\`: \`${digestOf(newest.newest)}…\` has no publish time after ${runs} runs. ${result.notPinned ? pinNote : 'It stays out of the PRs.'}`,
				);
			}
		}

		// One failed request is common. The Node patch waits, so alert after 2 runs.
		if (result.status === 'node-check-failed') {
			next.nodeCheckFailed = (state.nodeCheckFailed ?? 0) + 1;
			// The run does not know whether a Node version still waits, so keep its start.
			if (state.nodeWaiting) {
				next.nodeWaiting = state.nodeWaiting;
				keepLastAlert(`node-waiting ${state.nodeWaiting.version}`);
			}
			if (next.nodeCheckFailed >= 2 && due('node-check-failed')) {
				alerts.push(
					`The refresh could not check for a Node patch for ${next.nodeCheckFailed} runs: ${result.error}. It opens no Node PR until it can.`,
				);
			}
		}

		// A Node pin can publish a new version days after the others, so alert late.
		if (result.status === 'node-waiting') {
			const { version, tags, security } = result.waiting;
			const since = state.nodeWaiting?.version === version ? state.nodeWaiting.since : iso;
			next.nodeWaiting = { version, since };
			const waited = now - Date.parse(since);
			if (waited >= (security ? WAIT_MS : NODE_WAIT_MS) && due(`node-waiting ${version}`)) {
				const days = Math.floor(waited / DAY_MS);
				alerts.push(
					`Node \`${version}\`${security ? ' (security release)' : ''} waits for ${days} days, because these tags are missing: ${tags.map((tag) => `\`${tag}\``).join(', ')}. Check the tags, or update the Node pins by hand.`,
				);
			}
		}

		// Same as for Node: one failed request is common, so alert after 2 runs.
		if (result.status === 'python-check-failed') {
			next.pythonCheckFailed = (state.pythonCheckFailed ?? 0) + 1;
			if (state.pythonWaiting) {
				next.pythonWaiting = state.pythonWaiting;
				keepLastAlert(`python-waiting ${state.pythonWaiting.version}`);
			}
			if (next.pythonCheckFailed >= 2 && due('python-check-failed')) {
				alerts.push(
					`The refresh could not check for a Python update for ${next.pythonCheckFailed} runs: ${result.error}. It opens no Python PR until it can.`,
				);
			}
		}

		// The Alpine and the Debian Python images can publish a version on other days.
		if (result.status === 'python-waiting') {
			const { version, tags } = result.waiting;
			const since = state.pythonWaiting?.version === version ? state.pythonWaiting.since : iso;
			next.pythonWaiting = { version, since };
			const waited = now - Date.parse(since);
			if (waited >= NODE_WAIT_MS && due(`python-waiting ${version}`)) {
				alerts.push(
					`Python \`${version}\` waits for ${Math.floor(waited / DAY_MS)} days, because these tags are missing: ${tags.map((tag) => `\`${tag}\``).join(', ')}. Check the tags, or update the Python pins by hand.`,
				);
			}
		}

		if (result.status === 'ready' && result.gateSkipped && manual) {
			alerts.push(
				`\`${source}\`: a manual run${actor ? ` by @${actor}` : ''} skipped the ${gateHoursOf(result)}-hour gate for \`${digestOf(result.newest)}…\`. The pin is in the ${PR_NAMES[result.group] ?? 'review'} PR.`,
			);
		}

		if (
			result.status === 'version-update' &&
			due(`version-update ${source} ${result.versionUpdate.ref}`)
		) {
			const removed = unique(
				result.versionUpdate.platforms.flatMap((platform) => platform.removed),
			);
			alerts.push(
				`\`${source}\`: version update needed. \`${result.versionUpdate.ref.split('@')[0]}\` removes ${removed.length} finding${removed.length === 1 ? '' : 's'}. A person updates the version.`,
			);
		}

		// A finding is stale when the newest digest still has it 7 days after a run first saw it.
		// The version-update alert already covers a source that a newer patch fixes, and the
		// upgrades PR removes a finding of a package that the upgrades lists cover.
		const stale = new Map();
		for (const finding of unique(result.platforms.flatMap((platform) => platform.remaining))) {
			const key = `${source} ${finding.id} ${finding.pkg}`;
			const firstSeen = state.findings?.[key] ?? iso;
			next.findings[key] = firstSeen;
			if (
				result.status === 'version-update' ||
				covered.get(source)?.has(finding.pkg) ||
				now - Date.parse(firstSeen) < STALE_MS
			)
				continue;
			if (!due(`stale ${key}`)) continue;
			const entry = stale.get(finding.id) ?? { ...finding, packages: [] };
			entry.packages.push(finding.pkg);
			stale.set(finding.id, entry);
		}
		if (stale.size > 0) {
			const list = [...stale.values()]
				.slice(0, MAX_LISTED)
				.map((finding) => `${finding.id} (${finding.severity}: ${finding.packages.join(', ')})`);
			const more = stale.size > MAX_LISTED ? ` and ${stale.size - MAX_LISTED} more` : '';
			alerts.push(
				`\`${source}\`: ${stale.size} finding${stale.size === 1 ? '' : 's'} fixable for 7 days or more without a new digest: ${list.join(', ')}${more}.`,
			);
		}
	}

	for (const pr of prs) {
		const link = linkOf(pr);
		if (pr.failedChecks.length > 0 && due(`failed-checks ${pr.number}`)) {
			alerts.push(`${link} has failed checks: ${pr.failedChecks.join(', ')}.`);
		}
		const open = now - Date.parse(pr.createdAt);
		const days = Math.floor(open / DAY_MS);
		if (!OPEN_ALERT_BRANCHES.has(pr.branch)) continue;
		// Auto-merge takes a ready PR. Any other PR waits for a person from the start.
		if ((pr.ready && open < WAIT_MS) || !due(`open ${pr.number}`)) continue;
		if (pr.ready) alerts.push(`${link} is open for ${days} days without a merge.`);
		else
			alerts.push(
				`${link} waits for a review.${open < WAIT_MS ? '' : ` It is open for ${days} days.`}`,
			);
	}

	for (const pr of merged.prs ?? []) {
		const link = linkOf(pr);
		const age = now - Date.parse(pr.mergedAt);
		for (const copy of pr.backports.filter(({ state: copyState }) => copyState === 'open')) {
			const name = `${linkOf(copy)}, the backport of ${link} to \`${shortBranch(copy.branch)}\`,`;
			const open = now - Date.parse(copy.createdAt);
			// backport.yml opens a draft when the copy has conflicts.
			if (copy.draft) {
				if (due(`backport-conflicts ${copy.number}`))
					alerts.push(`${name} has conflicts. Resolve them and merge the PR, or close it.`);
			} else if (copy.failedChecks.length > 0) {
				if (due(`backport-checks ${copy.number}`))
					alerts.push(`${name} has failed checks: ${copy.failedChecks.join(', ')}.`);
			} else if (open >= WAIT_MS && due(`backport-open ${copy.number}`)) {
				alerts.push(`${name} is open for ${Math.floor(open / DAY_MS)} days without a merge.`);
			}
		}
		if (age >= BACKPORT_WINDOW_MS) continue;
		const [labels, copies] = [pr.labels.length, pr.backports.length];
		if (copies < labels && age >= WAIT_MS && due(`backport-missing ${pr.number}`)) {
			alerts.push(
				`${link} has ${labels} backport label${labels === 1 ? '' : 's'}, but ${copies} backport PR${copies === 1 ? '' : 's'}. Beta and Stable share one PR while they are the same release. Otherwise, run "Util: Backport pull request changes" for it.`,
			);
		}
		// A person can add the labels after the merge.
		if (pr.noBackport && labels === 0 && due(`backport-labels ${pr.number}`)) {
			alerts.push(
				`${link} merged without backport labels, because a Dockerfile changed. A person decides how the release branches get these images.`,
			);
		}
	}

	// After a failed lookup, the next run starts at the same time again, so it loses no PR.
	const since = state.lastRun ?? new Date(now - DAY_MS).toISOString();
	next.lastRun = merged.prs ? iso : since;
	if (!merged.prs) {
		for (const key of Object.keys(lastAlert)) if (key.startsWith('backport-')) keepLastAlert(key);
	}
	const news = (merged.prs ?? [])
		.filter(({ mergedAt }) => Date.parse(mergedAt) > Date.parse(since))
		.filter(({ mergedAt }) => Date.parse(mergedAt) <= now)
		.map((pr) => `${linkOf(pr)} ${pr.title}. ${renderBackports(pr)}`);

	for (const chain of chains) {
		if (chain.lagging.length === 0 || now - Date.parse(chain.publishedAt) < WAIT_MS) continue;
		if (!due(`chain ${chain.workflow} ${chain.sha}`)) continue;
		alerts.push(
			`The chain stopped: \`${chain.workflow}\` published \`${chain.sha.slice(0, 7)}\` more than 48 hours ago (<${chain.runUrl}|run>), but ${chain.lagging.map((name) => `\`${name}\``).join(', ')} still pin older images.`,
		);
	}

	// A Node update moves the pins in two steps (the Node PR, then its chain PR),
	// so a mismatch is normal for some hours. After 48 hours a chain stopped, or a
	// person changed only some pins: the Alpine and the Debian images can run
	// different Node versions.
	if (node?.lagging?.length > 0) {
		next.nodeMismatchSince = state.nodeMismatchSince ?? iso;
		const open = now - Date.parse(next.nodeMismatchSince);
		if (open >= WAIT_MS && due(`node-mismatch ${node.version}`)) {
			alerts.push(
				`\`NODE_VERSION\` is \`${node.version}\`, but ${node.lagging.map((name) => `\`${name}\``).join(', ')} still use another Node version after ${Math.floor(open / DAY_MS)} days. The Alpine and the Debian images can run different Node versions. Check the chain PR of the Node update and \`build-node-pc-image.yml\` on master.`,
			);
		}
	}

	return { alerts, news, state: next };
}

/** The state of the backports of a merged PR. */
function renderBackports({ labels, backports }) {
	if (backports.length === 0)
		return labels.length === 0 ? 'No backport labels.' : 'No backport PR yet.';
	const states = backports.map((copy) => {
		const text = copy.state === 'open' && copy.draft ? 'has conflicts' : copy.state;
		return `\`${shortBranch(copy.branch)}\` ${text} (${linkOf(copy)})`;
	});
	return `Backports: ${states.join(', ')}.`;
}

const FAILED_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);

const json = async (path) => await (await github(path, 'application/vnd.github+json')).json();

/** The branches of the refresh PRs: see sec-base-image-refresh.yml. */
const REFRESH_BRANCHES = [
	DAILY_BRANCH,
	REVIEW_BRANCH,
	NODE_BRANCH,
	PYTHON_BRANCH,
	REBUILD_BRANCH,
	...Object.values(UPGRADES_BRANCHES),
	...Object.keys(CHAIN).map(chainBranchOf),
	NODE_CHAIN.branch,
];

/** The names of the failed checks of a commit. */
async function failedChecksOf(sha) {
	const { check_runs: runs } = await json(`commits/${sha}/check-runs?per_page=100`);
	const { statuses } = await json(`commits/${sha}/status`);
	const failed = [
		...runs.filter((run) => FAILED_CONCLUSIONS.has(run.conclusion)).map((run) => run.name),
		...statuses
			.filter((status) => status.state === 'failure' || status.state === 'error')
			.map((status) => status.context),
	];
	return [...new Set(failed)];
}

/** The PRs of the refresh branches, the newest first for each branch. */
async function refreshPulls(query) {
	const owner = process.env.GITHUB_REPOSITORY.split('/')[0];
	const pulls = await Promise.all(
		REFRESH_BRANCHES.map((branch) => json(`pulls?${query}&head=${owner}:${branch}`)),
	);
	return pulls.flat();
}

/** The open refresh PRs, with the names of their failed checks. */
export async function collectPullRequests() {
	return await Promise.all(
		(await refreshPulls('state=open')).map(async (pr) => ({
			number: pr.number,
			url: pr.html_url,
			branch: pr.head.ref,
			sha: pr.head.sha,
			createdAt: pr.created_at,
			ready: isReady(pr.body),
			failedChecks: await failedChecksOf(pr.head.sha),
		})),
	);
}

/** The line that backport.yml writes at the start of the body of a backport PR. */
const BACKPORT_LINE = /^Backport of #(\d+) to `([^`]+)`/m;

/**
 * The merged refresh PRs with their backports, the oldest merge first. `pulls` are closed PRs of the
 * refresh branches, and `issues` the PRs that backport.yml opened. A PR older
 * than BACKPORT_WINDOW_MS stays only while one of its backports is open.
 */
export function joinBackports(pulls, issues, now) {
	const copies = new Map();
	for (const issue of issues) {
		const [, source, branch] = BACKPORT_LINE.exec(issue.body ?? '') ?? [];
		if (!source) continue;
		const copy = {
			number: issue.number,
			url: issue.html_url,
			branch,
			state: issue.pull_request.merged_at ? 'merged' : issue.state,
			draft: issue.draft,
			createdAt: issue.created_at,
			failedChecks: [],
		};
		copies.set(Number(source), [...(copies.get(Number(source)) ?? []), copy]);
	}
	return pulls
		.filter((pr) => pr.merged_at)
		.map((pr) => ({
			number: pr.number,
			url: pr.html_url,
			title: pr.title,
			mergedAt: pr.merged_at,
			labels: pr.labels.map(({ name }) => name).filter((name) => name.startsWith('Backport to ')),
			noBackport: (pr.body ?? '').includes(NO_BACKPORT),
			backports: copies.get(pr.number) ?? [],
		}))
		.filter(
			(pr) =>
				now - Date.parse(pr.mergedAt) < BACKPORT_WINDOW_MS ||
				pr.backports.some(({ state }) => state === 'open'),
		)
		.sort((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt));
}

/** The PRs that backport.yml opened, from the issues API (it filters by label). */
async function backportIssues(query) {
	const issues = [];
	for (let page = 1; ; page++) {
		const batch = await json(
			`issues?labels=automation%3Abackport&${query}&per_page=100&page=${page}`,
		);
		issues.push(...batch);
		if (batch.length < 100) return issues.filter((issue) => issue.pull_request);
	}
}

/** The merged refresh PRs (see joinBackports), with the failed checks of their open backports. */
export async function collectMerged(now) {
	const since = new Date(now - BACKPORT_WINDOW_MS).toISOString();
	const [pulls, open, closed] = await Promise.all([
		refreshPulls('state=closed&per_page=100'),
		backportIssues('state=open'),
		backportIssues(`state=closed&since=${since}`),
	]);
	const prs = joinBackports(pulls, [...open, ...closed], now);
	for (const copy of prs.flatMap(({ backports }) => backports)) {
		if (copy.state !== 'open' || copy.draft) continue;
		const { head } = await json(`pulls/${copy.number}`);
		copy.failedChecks = await failedChecksOf(head.sha);
	}
	return { prs };
}

/**
 * The newest publish of each chain workflow, and the pins that still point to
 * older images than it published. As in chainAction, the pin state decides for
 * the bases: only while a base pin lags its OS pin, from any commit. Each base
 * pin gets the newest run that published it (see planBasePins), so a newer run
 * of the other base does not hide a chain that stopped. For the Node builders,
 * only the merge of a refresh PR counts.
 */
async function collectChains(hcl) {
	const chains = [];
	for (const workflow of Object.keys(CHAIN)) {
		const bases = workflow === BASE_WORKFLOW;
		if (bases && (await laggingBases(hcl, bakeFileAt)).length === 0) continue;
		const { workflow_runs: runs } = await json(
			`actions/workflows/${workflow}/runs?branch=master&event=push&status=success&per_page=20`,
		);
		if (bases) {
			const changes = await planBasePins(hcl, runs, {
				bakeFileAt,
				resolve: resolveDigest,
				contains,
			});
			chains.push(...chainsOf(workflow, changes));
			continue;
		}
		const found = await findPublishedRun(runs, workflow, {
			bakeFileAt,
			resolve: resolveDigest,
		});
		if (!found) continue;
		const { run, publishedHcl } = found;
		const changes = await planPins(hcl, workflow, run.head_sha, {
			publishedHcl,
			resolve: resolveDigest,
			contains,
		});
		chains.push(
			...chainsOf(
				workflow,
				changes.map((change) => ({ ...change, run })),
			),
		);
	}
	return chains;
}

/** One chain for each publish run of `changes` (see planBasePins), with the pins that lag it. */
export function chainsOf(workflow, changes) {
	const byRun = new Map();
	for (const { source, run } of changes) {
		const chain = byRun.get(run.head_sha) ?? {
			workflow,
			sha: run.head_sha,
			runUrl: run.html_url,
			publishedAt: run.updated_at,
			lagging: [],
		};
		chain.lagging.push(source);
		byRun.set(run.head_sha, chain);
	}
	return [...byRun.values()];
}

/**
 * The packages that the upgrades cover, for each OS image: its upgrades list
 * in the bake file on master, and in the open upgrades PR of its group.
 * `bakeAt(sha)` returns the bake file at a commit.
 */
export async function upgradesCovered(hcl, prs, bakeAt) {
	const bakes = new Map();
	for (const branch of Object.values(UPGRADES_BRANCHES)) {
		const pr = prs.find((entry) => entry.branch === branch);
		bakes.set(branch, pr?.sha ? [hcl, await bakeAt(pr.sha)] : [hcl]);
	}
	return new Map(
		UPGRADE_TARGETS.map(({ source, variable, op }) => [
			source,
			new Set(
				bakes
					.get(upgradesBranchOf(source))
					.flatMap((bake) => [...parseUpgrades(readVariable(bake, variable), op).keys()]),
			),
		]),
	);
}

/** The Slack text of the alerts, and of the news (the PRs that merged). */
export function renderAlerts(alerts, { runUrl, news = [] }) {
	const section = (title, lines) =>
		[`*${title}* (<${runUrl}|run>)`, ...lines.map((line) => `• ${line}`)].join('\n');
	return [
		...(alerts.length > 0 ? [section('Base image refresh needs a person', alerts)] : []),
		...(news.length > 0 ? [section('Base image refresh: merged since the last run', news)] : []),
	].join('\n\n');
}

async function main() {
	const { values } = parseArgs({
		options: {
			candidates: { type: 'string' },
			state: { type: 'string' },
			'state-out': { type: 'string' },
			text: { type: 'string' },
			actor: { type: 'string' },
			manual: { type: 'boolean', default: false },
		},
	});
	if (!values.candidates || !values['state-out'] || !values.text) {
		throw new Error('--candidates, --state-out and --text are required');
	}

	const results = JSON.parse(readFileSync(values.candidates, 'utf8'));
	const state =
		values.state && existsSync(values.state) ? JSON.parse(readFileSync(values.state, 'utf8')) : {};
	// A failed GitHub or registry lookup becomes an alert, so the other alerts still go out.
	const failures = [];
	const collect = async (name, collector) => {
		try {
			return await collector();
		} catch (error) {
			console.log(`::warning::Could not check the ${name}: ${error.message}`);
			failures.push(`The refresh could not check the ${name}: ${error.message}.`);
			return [];
		}
	};

	// The PR steps of the run change the bake file, so read the committed one.
	const hcl = execFileSync('git', ['show', 'HEAD:docker/docker-bake.hcl'], { encoding: 'utf8' });
	const prs = await collect('refresh PRs', collectPullRequests);
	const covered = await collect('package upgrades', () => upgradesCovered(hcl, prs, bakeFileAt));
	const now = Date.now();
	const {
		alerts,
		news,
		state: next,
	} = planAlerts(results, state, {
		now,
		manual: values.manual,
		actor: values.actor,
		prs,
		covered: covered instanceof Map ? covered : new Map(),
		chains: await collect('chains', () => collectChains(hcl)),
		node: await collect('Node pins', async () => nodeMismatch(hcl)),
		merged: await collect('merged PRs and their backports', () => collectMerged(now)),
	});
	alerts.push(...failures);
	writeFileSync(values['state-out'], `${JSON.stringify(next, null, 2)}\n`);

	const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
	const runUrl = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
	const text = renderAlerts(alerts, { runUrl, news });
	writeFileSync(values.text, text);

	console.log(`${alerts.length} alert${alerts.length === 1 ? '' : 's'}, ${news.length} merged`);
	if (process.env.GITHUB_STEP_SUMMARY && text)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Alerts\n\n${text}\n`);
	if (process.env.GITHUB_OUTPUT)
		appendFileSync(process.env.GITHUB_OUTPUT, `alert=${text !== ''}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();

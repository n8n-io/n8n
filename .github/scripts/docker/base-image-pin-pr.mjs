#!/usr/bin/env node
/**
 * Prepares a pin PR from the result of base-image-candidates.mjs.
 *
 * The daily PR takes the ready candidates with auto-merge. The review PR takes
 * the ready candidates without auto-merge (see reviewReasons), so a person
 * reviews them. The Node PR takes the Node update (a newer minor or patch): all
 * Node pins and NODE_VERSION. The Python PR takes the Python update: both
 * Python pins, and for a newer minor also the .python-version of
 * @n8n/task-runner-python, which CI reads. The script updates the pins in
 * docker/docker-bake.hcl and writes the PR body.
 *
 * Usage: node base-image-pin-pr.mjs --candidates <json>
 *   --group daily|review|node|python --body <file>
 * Writes changed=true|false, sources=<names>, title=<PR title>, branch=<PR branch>,
 * auto-merge=true|false, auto-merge-reason=<reasons>, node-update=minor|patch
 * and python-update=minor|patch (empty for the other PRs) to $GITHUB_OUTPUT,
 * and the PR body to $GITHUB_STEP_SUMMARY, so a preview run shows the PR.
 */

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import {
	SEVERITIES,
	gateHoursOf,
	moveSnapshot,
	notPinnedReason,
	reviewReasons,
} from './base-image-candidates.mjs';

const BAKE_FILE = 'docker/docker-bake.hcl';
export const PYTHON_VERSION_FILE = 'packages/@n8n/task-runner-python/.python-version';

/** The PR title of each group. The chain continues after the merge of these PRs. */
export const GROUPS = {
	daily: 'build: Update base image digests with fewer OS findings',
	review: 'build: Update base image digests that need a review',
	node: 'build: Update Node to',
	python: 'build: Update Python to',
};

export const REFRESH_BRANCH = 'base-image-refresh/';

/**
 * The branch of a refresh PR. The branch is the auto-merge decision that
 * sec-base-image-refresh-automerge.yml reads: a PR that a person must review
 * gets a `review` branch. The head branch of an open PR cannot change, and an
 * edit of the PR body has no effect. `name` is a group of GROUPS, or `rebuild`.
 */
export const refreshBranchOf = (name, ready) =>
	`${REFRESH_BRANCH}${ready || name === 'review' ? name : `review-${name}`}`;

/** The field that marks the pins of the version line of a group. */
const LINE_FIELDS = { node: 'nodePatch', python: 'pythonPatch' };

/** The group of a ready result. A result from before the `group` field has only `autoMerge`. */
const groupOf = (result) => result.group ?? (result.autoMerge ? 'daily' : 'review');

/** The ready candidates of a group. */
export function selectGroup(results, group) {
	return results.filter((result) => result.status === 'ready' && groupOf(result) === group);
}

/** The PR title of a group. The Node PR and the Python PR name the new version. */
export function titleOf(group, results) {
	const field = LINE_FIELDS[group];
	return field ? `${GROUPS[group]} ${results[0][field].to}` : GROUPS[group];
}

/**
 * The auto-merge decision of a refresh PR, from the pins that it changes. Each
 * script that opens a PR writes it to the PR body and to `auto-merge` in
 * $GITHUB_OUTPUT, and refreshBranchOf gives its branch. Each pin tells the hours
 * of its gate in `gateHours`.
 */
export function autoMergeOf(pins) {
	const reasons = [...new Set(pins.flatMap((pin) => reviewReasons(pin)))];
	return { ready: pins.length > 0 && reasons.length === 0, reasons };
}

/** The branch of the PR that pins a ready result. All the pins of its group decide. */
export const branchOf = (result, results) => {
	const group = groupOf(result);
	return refreshBranchOf(group, autoMergeOf(selectGroup(results, group)).ready);
};

/** The auto-merge outputs of a PR: `auto-merge`, and `auto-merge-reason` (empty when ready). */
export const autoMergeOutput = ({ ready, reasons }) =>
	`auto-merge=${ready}\nauto-merge-reason=${reasons.join('; ')}\n`;

/** The line of the PR body that tells the auto-merge decision to the reader. No script reads it. */
export function renderAutoMerge({ ready, reasons }) {
	if (ready) return '**Ready for auto-merge: yes.**';
	const why = reasons.length > 0 ? ` Reasons: ${reasons.join('; ')}.` : '';
	return `**Ready for auto-merge: no.** A person must review this PR before the merge.${why}`;
}

/** The kind of a Node update in the PR body. */
const kindText = (kind) => (kind === 'minor' ? 'a newer minor' : 'a newer patch');

/** The kind of the Node update of a PR, `minor` or `patch`, or empty for another PR. */
export const nodeUpdateOf = (group, results) =>
	group === 'node' && results.length > 0 ? results[0].nodePatch.kind : '';

/** The kind of the Python update of a PR, `minor` or `patch`, or empty for another PR. */
export const pythonUpdateOf = (group, results) =>
	group === 'python' && results.length > 0 ? results[0].pythonPatch.kind : '';

/**
 * The content of .python-version of @n8n/task-runner-python for a newer
 * Python minor: the minor of `to` (3.15). It must hold the minor of `from`.
 */
export function updatePythonVersionFile(content, { from, to }) {
	const minorOf = (version) => version.split('.').slice(0, 2).join('.');
	if (content.trim() !== minorOf(from)) {
		throw new Error(`${PYTHON_VERSION_FILE} is not ${minorOf(from)}: ${content.trim()}`);
	}
	return `${minorOf(to)}\n`;
}

/** Sets NODE_VERSION from `from` to `to`. */
export function updateNodeVersion(hcl, { from, to }) {
	const line = (version) => `variable "NODE_VERSION" { default = "${version}" }`;
	const count = hcl.split(line(from)).length - 1;
	if (count !== 1) throw new Error(`NODE_VERSION ${from} is in ${BAKE_FILE} ${count} times`);
	return hcl.replace(line(from), line(to));
}

/** Replaces the pinned ref of each result with its newest ref. */
export function updatePins(hcl, results) {
	let updated = hcl;
	for (const result of results) {
		const quoted = `"${result.pinned}"`;
		const count = updated.split(quoted).length - 1;
		if (count !== 1) throw new Error(`${result.pinned} is in ${BAKE_FILE} ${count} times`);
		updated = updated.replace(quoted, `"${result.newest}"`);
	}
	return updated;
}

const digestOf = (ref) => ref.split('@')[1].slice(0, 'sha256:'.length + 12);

/**
 * The findings of one field (`removed` or `added`) of a result, once for each
 * CVE and package, with their platforms, the most severe first.
 */
function findingsOf(result, field) {
	const findings = new Map();
	for (const platform of result.platforms) {
		for (const finding of platform[field] ?? []) {
			const key = `${finding.id} ${finding.pkg}`;
			const entry = findings.get(key) ?? { ...finding, platforms: [] };
			entry.platforms.push(platform.platform);
			findings.set(key, entry);
		}
	}
	return [...findings.values()].sort(
		(a, b) =>
			SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.id.localeCompare(b.id),
	);
}

/** The findings that a result removes (see findingsOf). */
export const removedFindings = (result) => findingsOf(result, 'removed');

/**
 * The findings that a result adds (see findingsOf). A digest is a candidate
 * when it removes one finding, also when it adds others, so the PR body lists
 * both and the reviewer sees the net change.
 */
export const addedFindings = (result) => findingsOf(result, 'added');

/** The Markdown table of findings in a PR body, with a title line. */
export function renderFindings(title, findings) {
	return [
		`${title}:`,
		'',
		'| CVE | Severity | Package | Installed | Fixed | Platforms |',
		'| --- | --- | --- | --- | --- | --- |',
		...findings.map(
			(finding) =>
				`| ${finding.id} | ${finding.severity} | ${finding.pkg} | ${finding.installed} | ${finding.fixed} | ${finding.platforms.join(', ')} |`,
		),
		'',
	];
}

/** The line of a PR body that lists the packages that the PR adds to an image, or no line. */
export function renderNewPackages(packages) {
	const names = [...new Set(packages)];
	return names.length > 0
		? [`New packages: ${names.map((name) => `\`${name}\``).join(', ')}.`, '']
		: [];
}

/** The packages that a result adds to the image on any platform. */
export const addedPackages = (result) =>
	result.platforms.flatMap((platform) => platform.addedPackages ?? []);

/** The Markdown body of the pin PR. */
export function renderBody(results, { group, runUrl }) {
	const lines = [];
	const autoMerge = renderAutoMerge(autoMergeOf(results));
	if (group === 'node') {
		const { from, to, kind, security } = results[0].nodePatch;
		lines.push(
			`This PR updates Node from \`${from}\` to \`${to}\` (${kindText(kind)}): \`NODE_VERSION\` and all the Node pins below. The Alpine and the Debian images stay on the same Node, and CI reads \`NODE_VERSION\`.`,
			'',
		);
		if (security)
			lines.push(
				`nodejs.org marks a release up to \`${to}\` as a security release: see the [Node.js security releases](https://nodejs.org/en/blog/vulnerability).`,
				'',
			);
		lines.push(
			'After the merge, master builds `n8nio/base`, `n8nio/node-pc` and `n8nio/node-patched` with the new Node version. The chain PRs pin the new images.',
			'',
		);
	} else if (group === 'python') {
		const { from, to, kind } = results[0].pythonPatch;
		lines.push(
			`This PR updates Python from \`${from}\` to \`${to}\` (${kindText(kind)}): \`PYTHON_IMAGE\` and \`DEBIAN_PYTHON_IMAGE\`. The Alpine and the Debian runners stay on the same Python. The bake file takes \`PYTHON_VERSION\` from \`DEBIAN_PYTHON_IMAGE\`.`,
			'',
		);
		if (kind === 'minor')
			lines.push(
				`It also updates \`${PYTHON_VERSION_FILE}\`, which CI reads. A new minor can add syntax, builtins and attributes, so a person checks the Python sandbox of the task runner before the merge.`,
				'',
			);
	} else {
		lines.push(
			'This PR updates the base image pins below to digests with fewer fixable OS findings.',
			'',
		);
	}
	lines.push(autoMerge, '');
	for (const result of results) {
		lines.push(
			`### \`${result.source}\``,
			'',
			`\`${digestOf(result.pinned)}…\` → \`${result.newest}\``,
			'',
			`Publisher: ${result.publisher.publisher}, verified. Published: ${result.publisher.publishedAt ?? 'unknown'}.`,
			'',
		);
		const gateHours = gateHoursOf(result);
		if (result.gateSkipped) {
			const reason = result.publisher.publishedAt
				? `this digest is less than ${gateHours} hours old`
				: 'the publish time of this digest is unknown';
			lines.push(`A manual run skipped the ${gateHours}-hour gate: ${reason}.`, '');
		}
		if (result.notPinned)
			lines.push(
				`The newest digest \`${digestOf(result.notPinned.newest)}…\` ${notPinnedReason(result.notPinned)}. This PR pins the newest earlier digest of the tag that passed the publisher check and the ${gateHours}-hour gate.`,
				'',
			);
		lines.push(...renderNewPackages(addedPackages(result)));
		const removed = removedFindings(result);
		if (removed.length === 0) {
			lines.push(
				result.platforms.length === 0
					? 'The release images take only the Node of this image, so no scan covers it.'
					: 'This pin removes no fixable OS finding.',
				'',
			);
		} else {
			lines.push(...renderFindings('Removed findings', removed));
		}
		const findingsAdded = addedFindings(result);
		if (findingsAdded.length > 0) lines.push(...renderFindings('Added findings', findingsAdded));
	}
	lines.push(`_Opened by \`sec-base-image-refresh.yml\` ([run](${runUrl}))._`);
	return `${lines.join('\n')}\n`;
}

function main() {
	const { values } = parseArgs({
		options: {
			candidates: { type: 'string' },
			group: { type: 'string' },
			body: { type: 'string' },
		},
	});
	if (!values.candidates || !GROUPS[values.group] || !values.body) {
		throw new Error('--candidates, --group daily|review|node|python and --body are required');
	}

	const results = selectGroup(JSON.parse(readFileSync(values.candidates, 'utf8')), values.group);
	if (results.length > 0) {
		let hcl = updatePins(readFileSync(BAKE_FILE, 'utf8'), results);
		// DEBIAN_SNAPSHOT is never older than the build time of DEBIAN_IMAGE.
		for (const result of results.filter((entry) => entry.newestCreated))
			hcl = moveSnapshot(hcl, result.newestCreated);
		if (values.group === 'node') hcl = updateNodeVersion(hcl, results[0].nodePatch);
		writeFileSync(BAKE_FILE, hcl);
		if (pythonUpdateOf(values.group, results) === 'minor') {
			const version = updatePythonVersionFile(
				readFileSync(PYTHON_VERSION_FILE, 'utf8'),
				results[0].pythonPatch,
			);
			writeFileSync(PYTHON_VERSION_FILE, version);
		}
		const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
		const runUrl = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
		const body = renderBody(results, { group: values.group, runUrl });
		writeFileSync(values.body, body);
		if (process.env.GITHUB_STEP_SUMMARY)
			appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## The ${values.group} PR\n\n${body}`);
	}

	const sources = results.map((result) => result.source).join(',');
	console.log(`${values.group}: ${sources || 'no ready candidate'}`);
	if (process.env.GITHUB_OUTPUT) {
		const title = results.length > 0 ? titleOf(values.group, results) : '';
		const decision = autoMergeOf(results);
		const branch = refreshBranchOf(values.group, decision.ready);
		appendFileSync(
			process.env.GITHUB_OUTPUT,
			`changed=${results.length > 0}\nsources=${sources}\ntitle=${title}\nbranch=${branch}\n${autoMergeOutput(decision)}node-update=${nodeUpdateOf(values.group, results)}\npython-update=${pythonUpdateOf(values.group, results)}\n`,
		);
	}
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();

/**
 * Writes the result of `Visual tests` in one PR comment, which each run updates.
 *
 * The result comes from a job that runs PR code, so each text in it is untrusted
 * and goes into a code span. A PR with no difference and no error has no comment:
 * this deletes the one of an earlier run. A fork PR's token is read-only, so a
 * fork PR gets no comment.
 *
 * Env: VISUAL_CHANGED, VISUAL_NEW and VISUAL_ERRORS, as counts. When one of them
 * is not 0, also RESULT_DIR, the downloaded artifact, ARTIFACT_ID and REPORT_ID,
 * which is empty when there is no report. When CI skipped the visual tests,
 * COMMENT_OUTDATED is `true` instead.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import {
	appendStepSummary,
	ensureEnvVar,
	findCommentByMarker,
	getEventFromGithubEventPath,
	getPullRequestById,
	initGithub,
	postOrUpdateComment,
} from '../github-helpers.mjs';
import { APPROVAL_LABEL } from './check-visual-approval.mjs';
import {
	ARTIFACT_NAME,
	RESULT_FILE,
	TOOLING_FILES,
	componentOf,
	renderWarnings,
} from './compare-visual.mjs';
import { numberShots } from './visual-report.mjs';

export const COMMENT_MARKER = '<!-- visual-tests-result -->';
/** The user that a workflow's GITHUB_TOKEN writes as. */
const COMMENT_AUTHOR = 'github-actions[bot]';
/** The room for all lists. GitHub refuses a comment above 65,536 characters, and the rest needs some. */
const MAX_LISTS_LENGTH = 60_000;
/** A longer list starts collapsed. */
const MAX_OPEN_ITEMS = 20;
const MAX_TEXT_LENGTH = 200;

/**
 * The commit that a comment of this script describes.
 *
 * @param {string} body
 */
export const commentedCommit = (body) => /^Commit ([0-9a-f]{40})\b/m.exec(body)?.[1];

/** @typedef {import('./compare-visual.mjs').ShotDescription} ShotDescription */
/** @typedef {import('./compare-visual.mjs').VisualResult} VisualResult */

/**
 * Untrusted text as a code span, where GitHub reads no Markdown, HTML, mention
 * or link. A backtick would end the span, and a pipe would end the table cell.
 *
 * @param {unknown} value
 */
function code(value) {
	const text = stripVTControlCharacters(String(value))
		.replace(/[\p{C}\s]+/gu, ' ')
		.replaceAll('`', "'")
		.replaceAll('|', '¦')
		.trim();
	const characters = [...text];
	return characters.length > MAX_TEXT_LENGTH
		? `\`${characters.slice(0, MAX_TEXT_LENGTH).join('')}…\``
		: `\`${text || ' '}\``;
}

/**
 * One list of the comment. It stops at `maxLength` and counts the rest.
 *
 * @template T
 * @param {{ title: string, items: T[], render: (item: T, previous: T | undefined) => string }} list
 *   `previous` is the item above, for a group heading.
 * @param {number} maxLength
 */
function renderList({ title, items, render }, maxLength) {
	if (items.length === 0) return '';
	let list = '';
	let shown = 0;
	for (const item of items) {
		const next = `${render(item, items[shown - 1])}\n`;
		if (list.length + next.length > maxLength) break;
		list += next;
		shown++;
	}
	const lines = [`### ${title}`, '', list];
	if (shown < items.length) {
		lines.push(`…and ${items.length - shown} more. The job summary of the run lists them all.`, '');
	}
	if (items.length > MAX_OPEN_ITEMS) {
		lines.splice(2, 0, `<details><summary>Show the list (${items.length})</summary>`, '');
		lines.push('</details>', '');
	}
	return lines.join('\n');
}

/**
 * Renders the lists in their order. The shortest list takes its room first, so
 * a long list gets what the others leave.
 *
 * @param {Array<Parameters<typeof renderList>[0]>} lists
 */
function renderLists(lists) {
	let room = MAX_LISTS_LENGTH;
	const rendered = new Map();
	const fullLength = new Map(lists.map((list) => [list, renderList(list, Infinity).length]));
	const shortestFirst = lists.toSorted((a, b) => fullLength.get(a) - fullLength.get(b));
	for (const [index, list] of shortestFirst.entries()) {
		const text = renderList(list, room / (lists.length - index));
		rendered.set(list, text);
		room -= text.length;
	}
	return lists.map((list) => rendered.get(list)).filter(Boolean);
}

/** @param {string[]} cells */
const row = (cells) => `| ${cells.join(' | ')} |`;

/**
 * Renders a screenshot as a table row, below a heading when its story file is new.
 *
 * @param {string[]} columns
 * @param {(shot: ShotDescription) => string[]} cellsOf
 */
const shotRenderer =
	(columns, cellsOf) =>
	/** @param {ShotDescription} shot @param {ShotDescription | undefined} previous */
	(shot, previous) => {
		const cells = row(cellsOf(shot));
		if (shot.file === previous?.file) return cells;
		return [
			'',
			`**${code(componentOf(shot.file))}** in ${code(shot.file)}`,
			'',
			row(columns),
			row(columns.map(() => '---')),
			cells,
		].join('\n');
	};

/** @param {{ result: VisualResult, headSha: string, runUrl: string, artifactId: string, reportId?: string }} input */
function renderResult({ result, headSha, runUrl, artifactId, reportId }) {
	const reportUrl = reportId && `${runUrl}/artifacts/${reportId}`;
	const numbers = numberShots(result);
	/** @param {ShotDescription} shot */
	const identityCells = (shot) => [
		reportUrl ? `[${code(shot.story)}](${reportUrl}#${numbers.get(shot)})` : code(shot.story),
		shot.state ? code(shot.state) : 'at rest',
		code(shot.theme),
	];
	const { changed, new: added, errors, baseReportFound, toolingChanges } = result;
	const errorCount = `${errors.length} ${errors.length === 1 ? 'error' : 'errors'}`;
	const lines = [
		COMMENT_MARKER,
		`## Visual tests: ${changed.length} changed, ${added.length} new, ${errorCount}`,
		'',
		`Commit ${headSha}, compared with the base branch in [this run](${runUrl}).`,
		'',
		...renderWarnings({
			baseReportFound,
			toolingChanges: TOOLING_FILES.filter((file) => toolingChanges.includes(file)),
		}),
	];
	if (changed.length + added.length > 0) {
		lines.push(
			...(reportUrl
				? [
						`**To see the images:** select a story, or open [the full report](${reportUrl}). It shows the changed pixels, before and after.`,
						'',
					]
				: []),
			`**To download the images:** get [\`${ARTIFACT_NAME}\`](${runUrl}/artifacts/${artifactId}). Each screenshot has a folder. \`base.png\` is the base branch, \`head.png\` is this PR and \`diff.png\` shows the changed pixels. A new screenshot has only \`head.png\`. A screenshot with another size has no \`diff.png\`.`,
			'',
			`**To approve them:** someone with write access, the PR author included, adds the \`${APPROVAL_LABEL}\` label after the last push.`,
			'',
		);
	}
	if (errors.length > 0) {
		lines.push(`The \`${APPROVAL_LABEL}\` label cannot approve errors. Fix them in this PR.`, '');
	}
	lines.push(
		...renderLists([
			{ title: 'Errors', items: errors, render: (error) => `- ${code(error)}` },
			{
				title: 'Changed',
				items: changed,
				render: shotRenderer(['Story', 'State', 'Theme', 'Difference'], (shot) => [
					...identityCells(shot),
					shot.difference ? code(shot.difference) : 'not reported',
				]),
			},
			{
				title: 'New',
				items: added,
				render: shotRenderer(['Story', 'State', 'Theme'], identityCells),
			},
		]),
	);
	return lines.join('\n');
}

/** Whether the PR has no visual difference and no error. */
function hasNothingToShow() {
	if (process.env.COMMENT_OUTDATED === 'true') return true;
	return ['VISUAL_CHANGED', 'VISUAL_NEW', 'VISUAL_ERRORS']
		.map(ensureEnvVar)
		.every((count) => count === '0');
}

/**
 * Deletes the comment of an earlier run. A person can copy the marker, so this
 * checks the author first.
 *
 * @param {number} prNumber
 */
async function deleteComment(prNumber) {
	const comment = await findCommentByMarker(prNumber, COMMENT_MARKER);
	if (!comment) return;
	const { octokit, owner, repo } = initGithub();
	const target = { owner, repo, comment_id: comment.id };
	const { data } = await octokit.rest.issues.getComment(target);
	if (data.user?.login === COMMENT_AUTHOR) await octokit.rest.issues.deleteComment(target);
}

export async function main() {
	const repository = ensureEnvVar('GITHUB_REPOSITORY');
	const { pull_request: pr } = getEventFromGithubEventPath();
	if (pr.head.repo?.full_name !== repository) {
		appendStepSummary(
			'This is a fork PR, so this job cannot write a comment. The job summary of `Render screenshots` lists the differences.',
		);
		return;
	}
	const runUrl = `${ensureEnvVar('GITHUB_SERVER_URL')}/${repository}/actions/runs/${ensureEnvVar('GITHUB_RUN_ID')}`;
	const headSha = pr.head.sha;
	const { head } = await getPullRequestById(pr.number);
	if (head.sha !== headSha) {
		appendStepSummary(
			`The PR has a newer commit than ${headSha}, so this job does not change the comment.`,
		);
		return;
	}

	if (hasNothingToShow()) {
		await deleteComment(pr.number);
		return;
	}

	/** @type {VisualResult} */
	const result = JSON.parse(
		readFileSync(path.join(ensureEnvVar('RESULT_DIR'), RESULT_FILE), 'utf8'),
	);
	const artifactId = ensureEnvVar('ARTIFACT_ID');
	await postOrUpdateComment(
		pr.number,
		renderResult({ result, headSha, runUrl, artifactId, reportId: process.env.REPORT_ID }),
		COMMENT_MARKER,
	);
}

/**
 * Reports the n8n node check of `generate --check --base <file> --report <file>` in the PR.
 *
 * An out-of-date node always fails. Changes that break saved workflows fail unless a
 * maintainer (write access or above) commented `/n8n-node-break-override` on the PR.
 * The PR comment is deleted when no problem is left. PRs from forks get no comment.
 *
 * Exit codes:
 *   0 – No problem, or only breaking changes with a valid override comment
 *   1 – Any other result
 */

import { readFile } from 'node:fs/promises';

import {
	ensureEnvVar,
	getEventFromGithubEventPath,
	hasValidOverride,
	initGithub,
	postOrUpdateComment,
} from '../github-helpers.mjs';

export const OVERRIDE_COMMAND = '/n8n-node-break-override';
export const BOT_MARKER = '<!-- n8n-node-check -->';

const README = 'packages/@n8n/n8n-node-codegen/README.md';

async function getPermission(octokit, owner, repo, username) {
	try {
		const { data } = await octokit.rest.repos.getCollaboratorPermissionLevel({
			owner,
			repo,
			username,
		});
		return data.permission;
	} catch (error) {
		if (error.status === 404) {
			return 'none';
		}
		throw error;
	}
}

async function readReport() {
	const file = ensureEnvVar('N8N_NODE_REPORT');
	try {
		return JSON.parse(await readFile(file, 'utf8'));
	} catch {
		throw new Error(
			`The n8n node check wrote no report to ${file}. See the log of the previous step.`,
		);
	}
}

const listOf = (items) => items.map((item) => `- \`${item}\``);

function describeProblems({ outOfDate, added, removed, breaks }, readmeUrl) {
	const sections = [];
	if (outOfDate) {
		sections.push(
			[
				'### The n8n node is out of date',
				'',
				'Run `pnpm --filter @n8n/n8n-node-codegen generate` and commit the result.',
				...(added.length > 0
					? [
							'',
							'These operations are not in the node yet. Test them, or add them to `exclude` in `overrides.ts` with a reason:',
							...listOf(added),
						]
					: []),
				...(removed.length > 0
					? [
							'',
							'These operations are still in `properties.generated.ts`, but the generator no longer makes them:',
							...listOf(removed),
						]
					: []),
			].join('\n'),
		);
	}
	if (breaks.length > 0) {
		sections.push(
			[
				'### This PR breaks saved workflows of the n8n node',
				'',
				...breaks.map((item) => `- ${item}`),
				'',
				`If you make the breaking changes on purpose, a maintainer can comment \`${OVERRIDE_COMMAND}\` on the PR and re-run the \`n8n node\` job.`,
			].join('\n'),
		);
	}
	if (sections.length === 0) {
		return '';
	}
	return [...sections, `See the [README of the n8n node generator](${readmeUrl}).`].join('\n\n');
}

export async function main() {
	const report = await readReport();
	if (report.errors.length > 0) {
		throw new Error('The n8n node cannot be generated. See the log of the previous step.');
	}

	const { pull_request: pr } = getEventFromGithubEventPath();
	const { octokit, owner, repo } = initGithub();

	const comments = await octokit.paginate(octokit.rest.issues.listComments, {
		owner,
		repo,
		issue_number: pr.number,
		per_page: 100,
	});

	const overridden =
		report.breaks.length > 0 &&
		(await hasValidOverride(comments, OVERRIDE_COMMAND, (username) =>
			getPermission(octokit, owner, repo, username),
		));
	const problems = describeProblems(
		{ ...report, breaks: overridden ? [] : report.breaks },
		`https://github.com/${owner}/${repo}/blob/master/${README}`,
	);

	if (pr.head.repo?.full_name === `${owner}/${repo}`) {
		const botComment = comments.find((comment) => comment.body?.includes(BOT_MARKER));
		if (problems) {
			await postOrUpdateComment(pr.number, `${BOT_MARKER}\n${problems}`, BOT_MARKER);
		} else if (botComment) {
			await octokit.rest.issues.deleteComment({ owner, repo, comment_id: botComment.id });
		}
	}

	if (overridden) {
		console.log(`${OVERRIDE_COMMAND} allows the breaking changes.`);
	}
	if (problems) {
		throw new Error(problems);
	}
}

if (import.meta.url === `file://${process.argv[1]}`) {
	await main();
}

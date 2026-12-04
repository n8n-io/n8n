/**
 * Merge-queue removal diagnosis, 2-strike same-SHA guard, and slash-command override.
 *
 * Modes (selected via `MERGE_QUEUE_GUARD_MODE`):
 *   - `notify`   (util-notify-merge-queue-removal.yml, pull_request: [dequeued]):
 *                Classifies CI_FAILURE as head-of-chain vs collateral, updates one sticky
 *                PR comment with failing job links and strike count, re-requests Merge Queue
 *                Guard at strike >= 2, and optionally notifies an internal webhook.
 *   - `check`    (ci-pr-quality.yml, Merge Queue Guard):
 *                Fails when the PR's current head SHA has >= 2 head-of-chain merge-queue
 *                strikes and no newer `/merge-queue-override <reason>` from a maintainer.
 *   - `override` (ci-pr-quality.yml, Handle /merge-queue-override):
 *                Validates maintainer write access + non-empty reason, re-requests the
 *                Merge Queue Guard check run on the PR head SHA, and reacts +1.
 */

import { initGithub, getEventFromGithubEventPath } from '../github-helpers.mjs';

export const MARKER_PREFIX = '<!-- merge-queue-removal';
export const STRIKE_LIMIT = 2;
export const OVERRIDE_COMMAND = '/merge-queue-override';
export const CHECK_NAME = 'Merge Queue Guard';

const WRITE_PERMISSIONS = new Set(['admin', 'write', 'maintain']);
const ROLLUP_JOB_RE = /^(?:Required Checks|Required PR Quality Checks|Unit tests \/ Unit tests)$/i;
const MQ_BRANCH_RE = /^gh-readonly-queue\/.+\/pr-(\d+)-([0-9a-f]{40})$/;
const MARKER_RE =
	/<!--\s*merge-queue-removal(?:\s+sha=([0-9a-f]{40})\s+strikes=(\d+)(?:\s+strike_at=([^\s]+))?)?\s*-->/;

/**
 * Parse a GitHub merge-queue branch name (`gh-readonly-queue/<base>/pr-<N>-<base_sha>`).
 *
 * @param {string | null | undefined} branch
 * @returns {{ prNumber: number, baseSha: string } | null}
 */
export function parseMergeQueueBranch(branch) {
	if (!branch) return null;
	const match = branch.match(MQ_BRANCH_RE);
	if (!match) return null;
	return { prNumber: Number(match[1]), baseSha: match[2] };
}

/**
 * Parse strike metadata from a sticky merge-queue removal comment.
 * Compatible with legacy `<!-- merge-queue-removal -->` markers.
 *
 * @param {string | null | undefined} body
 * @returns {{ sha: string | null, strikes: number, strikeAt: string | null } | null}
 */
export function parseRemovalMarker(body) {
	if (!body) return null;
	const match = body.match(MARKER_RE);
	if (!match) return null;
	return {
		sha: match[1] ?? null,
		strikes: match[2] ? Number(match[2]) : 0,
		strikeAt: match[3] ?? null,
	};
}

/**
 * Format the sticky comment marker carrying current head SHA, strike count, and last strike time.
 *
 * @param {{ sha: string, strikes: number, strikeAt?: string | null }} state
 * @returns {string}
 */
export function formatRemovalMarker({ sha, strikes, strikeAt = null }) {
	const strikeAtPart = strikeAt ? ` strike_at=${strikeAt}` : '';
	return `<!-- merge-queue-removal sha=${sha} strikes=${strikes}${strikeAtPart} -->`;
}

/**
 * Extract the non-empty reason following `/merge-queue-override`.
 *
 * @param {string | null | undefined} body
 * @returns {string | null}
 */
export function extractOverrideReason(body) {
	if (!body) return null;
	const firstLine = body.trim().split('\n', 1)[0].trim();
	if (firstLine === OVERRIDE_COMMAND) return null;
	if (
		!firstLine.startsWith(`${OVERRIDE_COMMAND} `) &&
		!firstLine.startsWith(`${OVERRIDE_COMMAND}\t`)
	) {
		return null;
	}
	const reason = firstLine.slice(OVERRIDE_COMMAND.length).trim();
	return reason.length > 0 ? reason : null;
}

/**
 * Classify whether a PR's merge-queue CI failure was head-of-chain or collateral
 * damage stacked behind another failing merge-group entry.
 *
 * @param {number} prNumber
 * @param {Array<{ id: number, head_branch?: string | null, head_sha?: string | null, conclusion?: string | null, html_url?: string, name?: string, created_at?: string }>} mergeGroupRuns
 * @returns {{ kind: 'head', failedRun: any } | { kind: 'collateral', rootPrNumber: number, rootRun: any, failedRun: any } | { kind: 'unknown' }}
 */
export function classifyMergeQueueFailure(prNumber, mergeGroupRuns) {
	const failingRuns = mergeGroupRuns
		.filter((r) => r.conclusion === 'failure')
		.sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));

	const failingByHeadSha = new Map();
	let target = null;

	for (const run of failingRuns) {
		const parsed = parseMergeQueueBranch(run.head_branch);
		if (!parsed) continue;
		if (run.head_sha && !failingByHeadSha.has(run.head_sha)) {
			failingByHeadSha.set(run.head_sha, { run, ...parsed });
		}
		if (!target && parsed.prNumber === prNumber) {
			target = { run, ...parsed };
		}
	}

	if (!target) return { kind: 'unknown' };

	// Walk parent base_sha links to find the root failing entry in the queue chain.
	let root = target;
	const visited = new Set([target.run.head_sha]);
	while (root.baseSha && failingByHeadSha.has(root.baseSha)) {
		if (visited.has(root.baseSha)) break;
		visited.add(root.baseSha);
		root = failingByHeadSha.get(root.baseSha);
	}

	if (root.prNumber !== prNumber) {
		return {
			kind: 'collateral',
			rootPrNumber: root.prNumber,
			rootRun: root.run,
			failedRun: target.run,
		};
	}

	return { kind: 'head', failedRun: target.run };
}

/**
 * Return non-rollup failed jobs and their failed step names.
 *
 * @param {Array<{ name: string, conclusion?: string | null, html_url?: string, steps?: Array<{ name: string, conclusion?: string | null }> }>} jobs
 */
export function extractFailingJobs(jobs) {
	return jobs
		.filter((j) => j.conclusion === 'failure' && !ROLLUP_JOB_RE.test(j.name))
		.map((j) => ({
			name: j.name,
			htmlUrl: j.html_url || '',
			failedSteps: (j.steps ?? []).filter((s) => s.conclusion === 'failure').map((s) => s.name),
		}));
}

/**
 * Compute updated strike state for the PR's current head SHA.
 * Only head-of-chain CI_FAILURE evictions increment strikes and advance `strikeAt`;
 * collateral, unknown, and non-CI removals preserve the same-SHA strike state and
 * keep `strikeAt` unchanged so an accepted override stays valid.
 *
 * @param {string | null | undefined} existingBody
 * @param {string} headSha
 * @param {'head' | 'collateral' | 'unknown'} kind
 * @param {string} [timestamp]
 * @returns {{ strikes: number, strikeAt: string | null }}
 */
export function nextStrikeState(existingBody, headSha, kind, timestamp = new Date().toISOString()) {
	const existing = parseRemovalMarker(existingBody);
	const sameSha = existing?.sha === headSha;
	const prevStrikes = sameSha ? existing.strikes : 0;
	const prevStrikeAt = sameSha ? existing.strikeAt : null;

	if (kind === 'head') {
		return { strikes: prevStrikes + 1, strikeAt: timestamp };
	}
	return { strikes: prevStrikes, strikeAt: prevStrikeAt };
}

/**
 * Find a valid `/merge-queue-override <reason>` comment posted after `since`
 * by a collaborator with write/maintain/admin access.
 *
 * @param {Array<{ body?: string, created_at?: string, user?: { login: string } | null }>} comments
 * @param {{ since: string, getPermission: (username: string) => Promise<string> }} options
 * @returns {Promise<{ commenter: string, reason: string } | null>}
 */
export async function findValidOverride(comments, { since, getPermission }) {
	const sinceMs = Date.parse(since || 0);
	for (const comment of comments) {
		if (!comment.user?.login) continue;
		if (Date.parse(comment.created_at || 0) <= sinceMs) continue;
		const reason = extractOverrideReason(comment.body);
		if (!reason) continue;
		const perm = await getPermission(comment.user.login);
		if (WRITE_PERMISSIONS.has(perm)) {
			return { commenter: comment.user.login, reason };
		}
	}
	return null;
}

/**
 * Build the sticky merge-queue removal PR comment.
 *
 * @param {{
 *   reason: string,
 *   headSha: string,
 *   strikes: number,
 *   strikeAt?: string | null,
 *   diagnosis: ReturnType<typeof classifyMergeQueueFailure>,
 *   failingJobs: ReturnType<typeof extractFailingJobs>,
 *   timestamp?: string,
 * }} input
 */
export function formatRemovalComment({
	reason,
	headSha,
	strikes,
	strikeAt = null,
	diagnosis,
	failingJobs,
	timestamp = new Date().toISOString(),
}) {
	const marker = formatRemovalMarker({ sha: headSha, strikes, strikeAt });
	const shortSha = headSha.slice(0, 7);

	if (reason !== 'CI_FAILURE') {
		return (
			`${marker}\n` +
			`This PR was removed from the merge queue (reason: \`${reason}\`, last at ${timestamp}). ` +
			'Resolve the issue and re-queue when ready.'
		);
	}

	if (diagnosis.kind === 'collateral') {
		return (
			`${marker}\n` +
			`This PR was removed from the merge queue as **collateral behind failing PR #${diagnosis.rootPrNumber}** ` +
			`(last at ${timestamp}). Your PR did not fail at the head of the queue — safe to re-queue once #${diagnosis.rootPrNumber} clears.`
		);
	}

	if (diagnosis.kind === 'head') {
		const runLink = diagnosis.failedRun.html_url
			? `[${diagnosis.failedRun.name || 'merge-queue run'}](${diagnosis.failedRun.html_url})`
			: 'the merge-queue run';
		const jobLines = failingJobs.map((j) => {
			const label = j.htmlUrl ? `[${j.name}](${j.htmlUrl})` : j.name;
			const steps =
				j.failedSteps.length > 0 ? ` — failed step: \`${j.failedSteps.join('`, `')}\`` : '';
			return `- ${label}${steps}`;
		});
		const jobSection = jobLines.length > 0 ? `\n\nFailing jobs:\n${jobLines.join('\n')}` : '';

		if (strikes >= STRIKE_LIMIT) {
			return (
				`${marker}\n` +
				`### Merge queue blocked on \`${shortSha}\` (${strikes} head-of-chain CI failures)\n\n` +
				`This PR failed at the **head of the merge queue** ${strikes} times on the same commit (${runLink}, last at ${timestamp}). ` +
				`\`${CHECK_NAME}\` will block re-queueing this commit to avoid evicting PRs stacked behind it.${jobSection}\n\n` +
				`**How to unblock:**\n` +
				`- Merge or rebase \`master\` and push a fix (clears the block automatically).\n` +
				`- If this was broken \`master\` or a CI outage, comment \`${OVERRIDE_COMMAND} <reason>\` (write access required).`
			);
		}

		return (
			`${marker}\n` +
			`This PR failed at the **head of the merge queue** on \`${shortSha}\` (${runLink}, last at ${timestamp}).${jobSection}\n\n` +
			`Merge or rebase \`master\` and push a fix before re-queueing. ` +
			`A second head-of-chain failure on \`${shortSha}\` will block re-queueing until a new commit is pushed or overridden.`
		);
	}

	return (
		`${marker}\n` +
		`This PR was removed from the merge queue (reason: \`CI_FAILURE\`, last at ${timestamp}). ` +
		"Check the merge-queue run's failing checks and re-queue when ready."
	);
}

async function getCollaboratorPermission(octokit, owner, repo, username) {
	try {
		const { data } = await octokit.rest.repos.getCollaboratorPermissionLevel({
			owner,
			repo,
			username,
		});
		return data.permission;
	} catch {
		return 'none';
	}
}

/**
 * Re-request the latest completed `Merge Queue Guard` check run for `headSha`
 * (mirroring `handle-size-override.mjs` — avoids re-running unrelated quality
 * jobs and avoids failing if another job in the workflow is still in progress).
 */
async function rerequestGuardCheck(octokit, owner, repo, headSha, { requireFound = false } = {}) {
	const {
		data: { check_runs },
	} = await octokit.rest.checks.listForRef({
		owner,
		repo,
		ref: headSha,
		check_name: CHECK_NAME,
		filter: 'all',
		per_page: 20,
	});

	const completed = check_runs
		.filter((r) => r.status === 'completed')
		.sort((a, b) => Date.parse(b.completed_at || 0) - Date.parse(a.completed_at || 0));

	if (completed.length === 0) {
		const msg = `No completed '${CHECK_NAME}' check run found for ${headSha}.`;
		if (requireFound) throw new Error(`${msg} Wait for it to finish or push a new commit.`);
		console.warn(msg);
		return false;
	}

	await octokit.rest.checks.rerequestRun({
		owner,
		repo,
		check_run_id: completed[0].id,
	});
	console.log(`Re-requested '${CHECK_NAME}' check run (${completed[0].id}) for ${headSha}`);
	return true;
}

async function sendStrikeWebhook(payload, { url, token }) {
	if (!url) return;
	try {
		const headers = { 'Content-Type': 'application/json' };
		if (token) headers['x-api-token'] = token;
		const res = await fetch(url, {
			method: 'POST',
			headers,
			body: JSON.stringify(payload),
			signal: AbortSignal.timeout(10_000),
		});
		if (!res.ok) {
			console.warn(`Strike webhook returned HTTP ${res.status}`);
		} else {
			console.log('Sent 2-strike Slack notification webhook');
		}
	} catch (error) {
		console.warn(`Strike webhook failed (non-fatal): ${error.message}`);
	}
}

export async function runNotify({
	octokit,
	owner,
	repo,
	pr,
	reason,
	webhookUrl,
	webhookToken,
	now = new Date().toISOString(),
}) {
	const headSha = pr.head.sha;
	let diagnosis = { kind: 'unknown' };
	let failingJobs = [];

	if (reason === 'CI_FAILURE') {
		const {
			data: { workflow_runs },
		} = await octokit.rest.actions.listWorkflowRunsForRepo({
			owner,
			repo,
			event: 'merge_group',
			status: 'failure',
			per_page: 100,
		});
		diagnosis = classifyMergeQueueFailure(pr.number, workflow_runs);
		if (diagnosis.kind === 'head') {
			const {
				data: { jobs },
			} = await octokit.rest.actions.listJobsForWorkflowRun({
				owner,
				repo,
				run_id: diagnosis.failedRun.id,
				per_page: 100,
			});
			failingJobs = extractFailingJobs(jobs);
		}
	}

	const comments = await octokit.paginate(octokit.rest.issues.listComments, {
		owner,
		repo,
		issue_number: pr.number,
		per_page: 100,
	});
	const existing = comments.find(
		(c) => c.user?.login === 'github-actions[bot]' && c.body?.includes(MARKER_PREFIX),
	);

	const effectiveKind = reason === 'CI_FAILURE' ? diagnosis.kind : 'unknown';
	const { strikes, strikeAt } = nextStrikeState(existing?.body, headSha, effectiveKind, now);
	const body = formatRemovalComment({
		reason,
		headSha,
		strikes,
		strikeAt,
		diagnosis,
		failingJobs,
		timestamp: now,
	});

	if (existing) {
		await octokit.rest.issues.updateComment({ owner, repo, comment_id: existing.id, body });
	} else {
		await octokit.rest.issues.createComment({ owner, repo, issue_number: pr.number, body });
	}

	console.log(`PR #${pr.number}: reason=${reason} kind=${diagnosis.kind} strikes=${strikes}`);

	if (reason === 'CI_FAILURE' && diagnosis.kind === 'head' && strikes >= STRIKE_LIMIT) {
		try {
			await rerequestGuardCheck(octokit, owner, repo, headSha);
		} catch (error) {
			console.warn(`Failed to re-request '${CHECK_NAME}' check run (non-fatal): ${error.message}`);
		}
		await sendStrikeWebhook(
			{
				pr_number: pr.number,
				pr_url: pr.html_url,
				pr_title: pr.title,
				author_login: pr.user?.login ?? '',
				head_sha: headSha,
				strikes,
				failing_run_url: diagnosis.failedRun.html_url ?? '',
				failing_jobs: failingJobs,
			},
			{ url: webhookUrl, token: webhookToken },
		);
	}
}

export async function runCheck({ octokit, owner, repo, prNumber, headSha }) {
	const comments = await octokit.paginate(octokit.rest.issues.listComments, {
		owner,
		repo,
		issue_number: prNumber,
		per_page: 100,
	});
	const sticky = comments.find(
		(c) => c.user?.login === 'github-actions[bot]' && c.body?.includes(MARKER_PREFIX),
	);
	const marker = parseRemovalMarker(sticky?.body);

	if (!marker || marker.sha !== headSha || marker.strikes < STRIKE_LIMIT) {
		console.log(
			`Merge Queue Guard passed for ${headSha.slice(0, 7)} (strikes=${marker?.sha === headSha ? marker.strikes : 0})`,
		);
		return;
	}

	const override = await findValidOverride(comments, {
		since: marker.strikeAt || sticky.updated_at || sticky.created_at,
		getPermission: (username) => getCollaboratorPermission(octokit, owner, repo, username),
	});

	if (override) {
		console.log(`Merge Queue Guard overridden by @${override.commenter}: ${override.reason}`);
		return;
	}

	throw new Error(
		`PR #${prNumber} failed at the head of the merge queue ${marker.strikes} times on commit ${headSha.slice(0, 7)}. ` +
			`Push a fix to clear automatically, or comment \`${OVERRIDE_COMMAND} <reason>\` (write access required).`,
	);
}

export async function runOverride({
	octokit,
	owner,
	repo,
	prNumber,
	commenter,
	commentId,
	commentBody,
}) {
	const perm = await getCollaboratorPermission(octokit, owner, repo, commenter);
	if (!WRITE_PERMISSIONS.has(perm)) {
		throw new Error(
			`@${commenter} does not have permission to run ${OVERRIDE_COMMAND} (requires write access).`,
		);
	}

	const reason = extractOverrideReason(commentBody);
	if (!reason) {
		await octokit.rest.issues.createComment({
			owner,
			repo,
			issue_number: prNumber,
			body: `@${commenter} Please include a reason: \`${OVERRIDE_COMMAND} <reason>\` (for example, broken \`master\` or CI outage).`,
		});
		throw new Error(`${OVERRIDE_COMMAND} requires a non-empty reason.`);
	}

	const { data: pr } = await octokit.rest.pulls.get({ owner, repo, pull_number: prNumber });
	await rerequestGuardCheck(octokit, owner, repo, pr.head.sha, { requireFound: true });

	await octokit.rest.reactions.createForIssueComment({
		owner,
		repo,
		comment_id: commentId,
		content: '+1',
	});
	console.log(`Override accepted from @${commenter} (${reason}); re-requested '${CHECK_NAME}'`);
}

export async function main() {
	const mode = process.env.MERGE_QUEUE_GUARD_MODE;
	const event = getEventFromGithubEventPath();
	const { octokit, owner, repo } = initGithub();

	if (mode === 'notify') {
		await runNotify({
			octokit,
			owner,
			repo,
			pr: event.pull_request,
			reason: event.reason || process.env.REASON || 'UNKNOWN',
			webhookUrl: process.env.STRIKE_WEBHOOK_URL || '',
			webhookToken: process.env.STRIKE_WEBHOOK_TOKEN || '',
		});
	} else if (mode === 'check') {
		await runCheck({
			octokit,
			owner,
			repo,
			prNumber: event.pull_request.number,
			headSha: event.pull_request.head.sha,
		});
	} else if (mode === 'override') {
		await runOverride({
			octokit,
			owner,
			repo,
			prNumber: event.issue.number,
			commenter: event.comment.user.login,
			commentId: event.comment.id,
			commentBody: event.comment.body,
		});
	} else {
		throw new Error(`Unknown MERGE_QUEUE_GUARD_MODE: "${mode}"`);
	}
}

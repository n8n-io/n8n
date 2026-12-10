/**
 * Merge-queue removal diagnosis, 2-strike same-SHA guard, and slash-command override.
 *
 * Modes (selected via `MERGE_QUEUE_GUARD_MODE`):
 *   - `notify`   (util-notify-merge-queue-removal.yml, pull_request: [dequeued]):
 *                Classifies CI_FAILURE as head-of-chain vs collateral, diagnoses
 *                BRANCH_PROTECTIONS removals, replaces the previous PR comment with a
 *                fresh comment at the bottom of the PR carrying failing job links and
 *                strike count, re-requests Merge Queue Guard at strike >= 2, and
 *                optionally notifies an internal webhook.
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
const PASSING_CHECK_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);
const MAX_LISTED_CHECKS = 10;
const MAX_REVIEW_THREAD_PAGES = 10;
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

function formatAlert(kind, content) {
	const quoted = content
		.split('\n')
		.map((line) => (line.length > 0 ? `> ${line}` : '>'))
		.join('\n');
	return `> [!${kind}]\n${quoted}`;
}

function matchesRunId(url, runId) {
	if (!url || !runId) return false;
	const needle = `/actions/runs/${runId}`;
	const idx = url.indexOf(needle);
	if (idx === -1) return false;
	const nextChar = url[idx + needle.length];
	return nextChar === undefined || nextChar === '/' || nextChar === '?' || nextChar === '#';
}

function isNewerCheckRun(candidate, current) {
	if (
		typeof candidate.id === 'number' &&
		typeof current.id === 'number' &&
		candidate.id !== current.id
	) {
		return candidate.id > current.id;
	}
	const candidateTime = Date.parse(candidate.completed_at || candidate.started_at || 0) || 0;
	const currentTime = Date.parse(current.completed_at || current.started_at || 0) || 0;
	return candidateTime >= currentTime;
}

/**
 * Derive concrete unmet branch-protection requirements from PR state and head check runs.
 *
 * @param {{
 *   prState?: {
 *     isDraft?: boolean | null,
 *     mergeable?: string | null,
 *     mergeStateStatus?: string | null,
 *     reviewDecision?: string | null,
 *     unresolvedReviewThreads?: number,
 *     reviewThreadsTruncated?: boolean,
 *   } | null,
 *   checkRuns?: Array<{
 *     id?: number,
 *     name?: string,
 *     status?: string | null,
 *     conclusion?: string | null,
 *     html_url?: string | null,
 *     details_url?: string | null,
 *     started_at?: string | null,
 *     completed_at?: string | null,
 *   }>,
 *   currentRunId?: string | number | null,
 * }} [input]
 * @returns {string[]}
 */
export function extractBranchProtectionIssues({
	prState = null,
	checkRuns = [],
	currentRunId = null,
} = {}) {
	const issues = [];

	if (prState) {
		if (prState.isDraft || prState.mergeStateStatus === 'DRAFT') {
			issues.push('PR is marked as a draft (mark it ready for review).');
		}
		if (prState.mergeable === 'CONFLICTING' || prState.mergeStateStatus === 'DIRTY') {
			issues.push('PR has merge conflicts with the base branch.');
		}
		if (prState.mergeStateStatus === 'BEHIND') {
			issues.push('PR branch is behind the base branch (update or rebase on the base branch).');
		}
		if (prState.reviewDecision === 'CHANGES_REQUESTED') {
			issues.push('Changes requested by a reviewer (address or dismiss requested changes).');
		} else if (prState.reviewDecision === 'REVIEW_REQUIRED') {
			issues.push(
				'Required review approval is missing (including any required code owner reviews).',
			);
		}
	}

	const latestByName = new Map();
	for (const run of checkRuns) {
		if (!run?.name) continue;
		if (matchesRunId(run.html_url, currentRunId) || matchesRunId(run.details_url, currentRunId)) {
			continue;
		}
		const prev = latestByName.get(run.name);
		if (!prev || isNewerCheckRun(run, prev)) {
			latestByName.set(run.name, run);
		}
	}

	const failingChecks = [];
	const pendingChecks = [];
	for (const run of latestByName.values()) {
		if (run.status !== 'completed') {
			pendingChecks.push(run);
		} else if (run.conclusion && !PASSING_CHECK_CONCLUSIONS.has(run.conclusion)) {
			failingChecks.push(run);
		}
	}

	const formatCheckList = (runs, stateField) => {
		const nonRollup = runs.filter((r) => !ROLLUP_JOB_RE.test(r.name));
		const display = nonRollup.length > 0 ? nonRollup : runs;
		const shown = display.slice(0, MAX_LISTED_CHECKS).map((r) => {
			const label = r.html_url ? `[${r.name}](${r.html_url})` : `\`${r.name}\``;
			const detail = r[stateField];
			return detail ? `${label} (\`${detail}\`)` : label;
		});
		const overflow = display.length - shown.length;
		const suffix = overflow > 0 ? ` (+${overflow} more)` : '';
		return { count: display.length, text: `${shown.join(', ')}${suffix}` };
	};

	if (failingChecks.length > 0) {
		const { count, text } = formatCheckList(failingChecks, 'conclusion');
		issues.push(`${count === 1 ? 'Failing check' : 'Failing checks'}: ${text}`);
	}

	if (pendingChecks.length > 0) {
		const { count, text } = formatCheckList(pendingChecks, 'status');
		issues.push(`${count === 1 ? 'Pending check' : 'Pending checks'}: ${text}`);
	}

	if (issues.length === 0 && prState) {
		if ((prState.unresolvedReviewThreads ?? 0) > 0) {
			const count = prState.unresolvedReviewThreads;
			const noun = count === 1 ? 'conversation' : 'conversations';
			issues.push(
				prState.reviewThreadsTruncated
					? `At least ${count} unresolved review ${noun} (not all review threads were checked).`
					: `${count} unresolved review ${noun}.`,
			);
		} else if (prState.mergeStateStatus === 'BLOCKED') {
			issues.push(
				prState.reviewThreadsTruncated
					? 'Blocked by a branch protection rule or ruleset (`mergeStateStatus: BLOCKED`; not all review threads were checked for unresolved conversations).'
					: 'Blocked by a branch protection rule or ruleset (`mergeStateStatus: BLOCKED`).',
			);
		} else if (prState.mergeStateStatus === 'UNSTABLE') {
			issues.push(
				'One or more status checks failed or are pending (`mergeStateStatus: UNSTABLE`).',
			);
		}
	}

	return issues;
}

/**
 * Build the merge-queue removal PR comment.
 *
 * @param {{
 *   reason: string,
 *   headSha: string,
 *   strikes: number,
 *   strikeAt?: string | null,
 *   diagnosis: ReturnType<typeof classifyMergeQueueFailure>,
 *   failingJobs: ReturnType<typeof extractFailingJobs>,
 *   branchProtectionIssues?: string[],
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
	branchProtectionIssues = [],
	timestamp = new Date().toISOString(),
}) {
	const marker = formatRemovalMarker({ sha: headSha, strikes, strikeAt });
	const shortSha = headSha.slice(0, 7);

	if (reason === 'BRANCH_PROTECTIONS') {
		const details =
			branchProtectionIssues.length > 0
				? `Unmet requirements:\n${branchProtectionIssues.map((issue) => `- ${issue}`).join('\n')}\n\nResolve the issue and re-queue when ready.`
				: 'Could not identify the specific unmet rule. Check the PR merge box for required reviews, failing or pending checks, or other branch protection rules, then re-queue when ready.';
		const alert = formatAlert(
			'WARNING',
			`**Removed from merge queue: branch protection requirements not met**\n\n` +
				`This PR was removed from the merge queue (reason: \`${reason}\`, last at ${timestamp}).\n\n` +
				details,
		);
		return `${marker}\n\n${alert}`;
	}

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
			const alert = formatAlert(
				'CAUTION',
				`**Merge queue blocked on \`${shortSha}\` (${strikes} head-of-chain CI failures)**\n\n` +
					`This PR failed at the **head of the merge queue** ${strikes} times on the same commit (${runLink}, last at ${timestamp}). ` +
					`\`${CHECK_NAME}\` will block re-queueing this commit to avoid evicting PRs stacked behind it.${jobSection}\n\n` +
					`**How to unblock:**\n` +
					`- Merge or rebase \`master\` and push a fix (clears the block automatically).\n` +
					`- If this was broken \`master\` or a CI outage, comment \`${OVERRIDE_COMMAND} <reason>\` (write access required).`,
			);
			return `${marker}\n\n${alert}`;
		}

		const alert = formatAlert(
			'WARNING',
			`**Removed from merge queue: head-of-chain CI failure on \`${shortSha}\`**\n\n` +
				`This PR failed at the **head of the merge queue** on \`${shortSha}\` (${runLink}, last at ${timestamp}).${jobSection}\n\n` +
				`Merge or rebase \`master\` and push a fix before re-queueing. ` +
				`A second head-of-chain failure on \`${shortSha}\` will block re-queueing until a new commit is pushed or overridden.`,
		);
		return `${marker}\n\n${alert}`;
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

const PR_PROTECTION_STATE_QUERY = `
	query ($owner: String!, $repo: String!, $prNumber: Int!, $after: String) {
		repository(owner: $owner, name: $repo) {
			pullRequest(number: $prNumber) {
				isDraft
				mergeable
				mergeStateStatus
				reviewDecision
				reviewThreads(first: 100, after: $after) {
					pageInfo {
						hasNextPage
						endCursor
					}
					nodes {
						isResolved
					}
				}
			}
		}
	}
`;

const PR_REVIEW_THREADS_PAGE_QUERY = `
	query ($owner: String!, $repo: String!, $prNumber: Int!, $after: String!) {
		repository(owner: $owner, name: $repo) {
			pullRequest(number: $prNumber) {
				reviewThreads(first: 100, after: $after) {
					pageInfo {
						hasNextPage
						endCursor
					}
					nodes {
						isResolved
					}
				}
			}
		}
	}
`;

function findMarkerComments(comments) {
	return comments.filter(
		(c) => c.user?.login === 'github-actions[bot]' && c.body?.includes(MARKER_PREFIX),
	);
}

async function fetchPrProtectionState(octokit, owner, repo, prNumber) {
	if (typeof octokit.graphql === 'function') {
		try {
			const firstResult = await octokit.graphql(PR_PROTECTION_STATE_QUERY, {
				owner,
				repo,
				prNumber,
				after: null,
			});
			const prNode = firstResult?.repository?.pullRequest;
			if (prNode) {
				let connection = prNode.reviewThreads;
				let unresolvedReviewThreads = (connection?.nodes ?? []).filter(
					(t) => t && !t.isResolved,
				).length;
				let reviewThreadsTruncated = false;

				let page = 1;
				while (connection?.pageInfo?.hasNextPage) {
					const endCursor = connection.pageInfo.endCursor;
					if (!endCursor || page >= MAX_REVIEW_THREAD_PAGES) {
						reviewThreadsTruncated = true;
						break;
					}
					page += 1;
					try {
						const nextResult = await octokit.graphql(PR_REVIEW_THREADS_PAGE_QUERY, {
							owner,
							repo,
							prNumber,
							after: endCursor,
						});
						connection = nextResult?.repository?.pullRequest?.reviewThreads;
						if (!connection) {
							reviewThreadsTruncated = true;
							break;
						}
						unresolvedReviewThreads += (connection.nodes ?? []).filter(
							(t) => t && !t.isResolved,
						).length;
					} catch (error) {
						console.warn(
							`Failed to paginate PR review threads via GraphQL (non-fatal): ${error.message}`,
						);
						reviewThreadsTruncated = true;
						break;
					}
				}

				return {
					isDraft: Boolean(prNode.isDraft),
					mergeable: prNode.mergeable ?? null,
					mergeStateStatus: prNode.mergeStateStatus ?? null,
					reviewDecision: prNode.reviewDecision ?? null,
					unresolvedReviewThreads,
					reviewThreadsTruncated,
				};
			}
		} catch (error) {
			console.warn(
				`Failed to query PR branch protection state via GraphQL (non-fatal): ${error.message}`,
			);
		}
	}

	if (typeof octokit.rest?.pulls?.get === 'function') {
		try {
			const { data } = await octokit.rest.pulls.get({
				owner,
				repo,
				pull_number: prNumber,
			});
			return {
				isDraft: Boolean(data.draft),
				mergeable:
					data.mergeable === false ? 'CONFLICTING' : data.mergeable === true ? 'MERGEABLE' : null,
				mergeStateStatus: data.mergeable_state ? data.mergeable_state.toUpperCase() : null,
				reviewDecision: null,
				unresolvedReviewThreads: 0,
				reviewThreadsTruncated: false,
			};
		} catch (error) {
			console.warn(`Failed to fetch PR state via REST (non-fatal): ${error.message}`);
		}
	}

	return null;
}

async function fetchBranchProtectionIssues({
	octokit,
	owner,
	repo,
	prNumber,
	headSha,
	currentRunId = process.env.GITHUB_RUN_ID || null,
}) {
	const [prState, checkRuns] = await Promise.all([
		fetchPrProtectionState(octokit, owner, repo, prNumber),
		(async () => {
			if (typeof octokit.rest?.checks?.listForRef !== 'function') return [];
			const runs = [];
			try {
				for (let page = 1; page <= 5; page += 1) {
					const { data } = await octokit.rest.checks.listForRef({
						owner,
						repo,
						ref: headSha,
						filter: 'latest',
						per_page: 100,
						page,
					});
					const batch = data?.check_runs ?? [];
					runs.push(...batch);
					if (batch.length < 100) break;
				}
			} catch (error) {
				console.warn(`Failed to fetch check runs for ${headSha} (non-fatal): ${error.message}`);
			}
			return runs;
		})(),
	]);

	return extractBranchProtectionIssues({ prState, checkRuns, currentRunId });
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
	currentRunId = process.env.GITHUB_RUN_ID || null,
}) {
	const headSha = pr.head.sha;
	let diagnosis = { kind: 'unknown' };
	let failingJobs = [];
	let branchProtectionIssues = [];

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
	} else if (reason === 'BRANCH_PROTECTIONS') {
		branchProtectionIssues = await fetchBranchProtectionIssues({
			octokit,
			owner,
			repo,
			prNumber: pr.number,
			headSha,
			currentRunId,
		});
	}

	const comments = await octokit.paginate(octokit.rest.issues.listComments, {
		owner,
		repo,
		issue_number: pr.number,
		per_page: 100,
	});
	const existingComments = findMarkerComments(comments);
	const existing = existingComments.at(-1);

	const effectiveKind = reason === 'CI_FAILURE' ? diagnosis.kind : 'unknown';
	const { strikes, strikeAt } = nextStrikeState(existing?.body, headSha, effectiveKind, now);
	const body = formatRemovalComment({
		reason,
		headSha,
		strikes,
		strikeAt,
		diagnosis,
		failingJobs,
		branchProtectionIssues,
		timestamp: now,
	});

	// Create the fresh comment before deleting older marker comments so a failed
	// createComment can never erase the strike state.
	if (existing) {
		let created = false;
		try {
			await octokit.rest.issues.createComment({ owner, repo, issue_number: pr.number, body });
			created = true;
		} catch (error) {
			console.warn(
				`Failed to post fresh merge-queue comment; falling back to updateComment on ${existing.id}: ${error.message}`,
			);
			await octokit.rest.issues.updateComment({ owner, repo, comment_id: existing.id, body });
		}

		if (created) {
			for (const prev of existingComments) {
				try {
					await octokit.rest.issues.deleteComment({ owner, repo, comment_id: prev.id });
				} catch (error) {
					if (error?.status !== 404) {
						console.warn(
							`Failed to delete previous merge-queue comment ${prev.id} (non-fatal): ${error.message}`,
						);
					}
				}
			}
		}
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
	const sticky = findMarkerComments(comments).at(-1);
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

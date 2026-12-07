/**
 * Keeps the `visual:approved` label and the `Visual tests` check in step.
 *
 * - `labeled`: when the label is valid, it re-runs `Visual tests`, so the check
 *   reads the label and passes. Otherwise it removes the label and explains why
 *   in one PR comment.
 * - `unlabeled`: it re-runs `Visual tests`, so a removed approval fails again.
 * - `synchronize`: it removes the label, which approved an older commit.
 *
 * A fork PR's token is read-only on `pull_request` events, so on a fork PR it
 * writes nothing and tells a maintainer to re-run the job by hand.
 * Label changes made with GITHUB_TOKEN start no workflow run, so this cannot loop.
 */
import {
	appendStepSummary,
	getEventFromGithubEventPath,
	initGithub,
	postOrUpdateComment,
	removeLabel,
} from '../github-helpers.mjs';
import { APPROVAL_LABEL, checkVisualApproval } from '../visual/check-visual-approval.mjs';

/** The label gate job of `test-visual-reusable.yml`, as `ci-pull-requests.yml` names it. */
const VISUAL_TESTS_CHECK = 'Visual tests / Visual tests';
const MANUAL_RERUN = `Re-run the failed \`${VISUAL_TESTS_CHECK}\` job from the Checks tab.`;
const RUN_POLL_INTERVAL_MS = 30_000;
/** Below the job's `timeout-minutes`, so the job can still say what to do. */
const RUN_WAIT_LIMIT_MINUTES = 40;
const MAX_RUN_POLLS = (RUN_WAIT_LIMIT_MINUTES * 60_000) / RUN_POLL_INTERVAL_MS;
const COMMENT_MARKER = '<!-- visual-approval-label -->';

/** @param {number} ms */
const wait = async (ms) => await new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Re-runs the latest `Visual tests` check run of the PR head.
 *
 * @param {{ octokit: import('../github-helpers.mjs').GitHubInstance, owner: string, repo: string,
 *           prNumber: number, headSha: string, sleep: (ms: number) => Promise<void> }} params
 */
async function rerunVisualTests({ octokit, owner, repo, prNumber, headSha, sleep }) {
	const {
		data: {
			check_runs: [checkRun],
		},
	} = await octokit.rest.checks.listForRef({
		owner,
		repo,
		ref: headSha,
		check_name: VISUAL_TESTS_CHECK,
		per_page: 1,
	});
	if (!checkRun) {
		appendStepSummary(`No \`${VISUAL_TESTS_CHECK}\` check run on ${headSha}. Nothing to re-run.`);
		return;
	}
	if (checkRun.status !== 'completed') {
		// The job reads the label when it runs, so it sees the change.
		appendStepSummary(
			`\`${VISUAL_TESTS_CHECK}\` is still running. It reads the label when it runs.`,
		);
		return;
	}

	// GitHub re-runs a job only after its whole workflow run has ended.
	// An Actions check run has the ID of its job.
	const {
		data: { run_id: runId },
	} = await octokit.rest.actions.getJobForWorkflowRun({ owner, repo, job_id: checkRun.id });
	for (let poll = 0; ; poll++) {
		const { data: workflowRun } = await octokit.rest.actions.getWorkflowRun({
			owner,
			repo,
			run_id: runId,
		});
		if (workflowRun.status === 'completed') break;
		if (poll >= MAX_RUN_POLLS) {
			throw new Error(
				`The CI run of ${headSha} did not end in ${RUN_WAIT_LIMIT_MINUTES} minutes. ${MANUAL_RERUN}`,
			);
		}
		await sleep(RUN_POLL_INTERVAL_MS);
	}

	const { data: pr } = await octokit.rest.pulls.get({ owner, repo, pull_number: prNumber });
	if (pr.head.sha !== headSha) {
		appendStepSummary(
			`The PR has a newer commit than ${headSha}. Its own \`${VISUAL_TESTS_CHECK}\` run reads the label.`,
		);
		return;
	}

	try {
		await octokit.rest.checks.rerequestRun({ owner, repo, check_run_id: checkRun.id });
	} catch (rerequestError) {
		console.log(
			`Re-requesting check run ${checkRun.id} failed (${rerequestError}). Re-running its job.`,
		);
		try {
			await octokit.rest.actions.reRunJobForWorkflowRun({ owner, repo, job_id: checkRun.id });
		} catch (rerunError) {
			throw new Error(
				`GitHub did not re-run \`${VISUAL_TESTS_CHECK}\` (${rerequestError}; ${rerunError}). ${MANUAL_RERUN}`,
			);
		}
	}
	appendStepSummary(`Re-ran \`${VISUAL_TESTS_CHECK}\` (check run ${checkRun.id}) on ${headSha}.`);
}

/**
 * @param {{ octokit: import('../github-helpers.mjs').GitHubInstance, owner: string, repo: string, event: any,
 *           sleep?: (ms: number) => Promise<void> }} params
 */
export async function run({ octokit, owner, repo, event, sleep = wait }) {
	const { action, pull_request: pr } = event;
	if (pr.head.repo.full_name !== `${owner}/${repo}`) {
		appendStepSummary(
			`This is a fork PR, so this job cannot re-run checks or change labels. A maintainer re-runs the failed \`${VISUAL_TESTS_CHECK}\` job from the Checks tab.`,
		);
		return;
	}
	const target = { octokit, owner, repo, prNumber: pr.number, headSha: pr.head.sha };

	if (action === 'synchronize') {
		await removeLabel(pr.number, APPROVAL_LABEL);
		appendStepSummary(`Removed \`${APPROVAL_LABEL}\`: it approved an older commit.`);
		return;
	}
	if (event.label?.name !== APPROVAL_LABEL) return;

	if (action === 'unlabeled') {
		await rerunVisualTests({ ...target, sleep });
		return;
	}
	if (action === 'labeled') {
		const approval = await checkVisualApproval(target);
		if (approval.approved) {
			await rerunVisualTests({ ...target, sleep });
			return;
		}
		await removeLabel(pr.number, APPROVAL_LABEL);
		await postOrUpdateComment(
			pr.number,
			[
				COMMENT_MARKER,
				`The \`${APPROVAL_LABEL}\` label was removed. ${approval.reason}`,
				'',
				'Someone with write access who is not the PR author approves the visual changes. They add the label after the last push, and `Visual tests` then runs again.',
			].join('\n'),
			COMMENT_MARKER,
		);
		appendStepSummary(`Removed \`${APPROVAL_LABEL}\`: ${approval.reason}`);
	}
}

export async function main() {
	const { octokit, owner, repo } = initGithub();
	await run({ octokit, owner, repo, event: getEventFromGithubEventPath() });
}

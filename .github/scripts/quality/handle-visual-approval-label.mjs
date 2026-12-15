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
import {
	APPROVAL_LABEL,
	PR_WORKFLOW,
	checkVisualApproval,
} from '../visual/check-visual-approval.mjs';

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
 * Re-runs the `Visual tests` job of the newest CI run of the PR head.
 *
 * GitHub re-runs a job only after its whole workflow run has ended, and a re-run
 * joins the run's `cancel-in-progress` group. So the handler waits for the newest
 * run to end and re-runs only that run's job: re-running an older run of the same
 * commit would cancel the newer one.
 *
 * @param {{ octokit: import('../github-helpers.mjs').GitHubInstance, owner: string, repo: string,
 *           prNumber: number, headSha: string, sleep: (ms: number) => Promise<void> }} params
 */
async function rerunVisualTests({ octokit, owner, repo, prNumber, headSha, sleep }) {
	let newestRun;
	for (let poll = 0; ; poll++) {
		// Listed again on each poll, because a newer run can start during the wait.
		const runs = await octokit.paginate(octokit.rest.actions.listWorkflowRuns, {
			owner,
			repo,
			workflow_id: PR_WORKFLOW,
			head_sha: headSha,
			event: 'pull_request',
			per_page: 100,
		});
		newestRun = runs.reduce(
			(newest, run) => (run.id > (newest?.id ?? 0) ? run : newest),
			undefined,
		);
		if (!newestRun) {
			appendStepSummary(`No \`${PR_WORKFLOW}\` run on ${headSha}. Nothing to re-run.`);
			return;
		}
		if (newestRun.status === 'completed') break;
		if (poll >= MAX_RUN_POLLS) {
			throw new Error(
				`The CI run of ${headSha} did not end in ${RUN_WAIT_LIMIT_MINUTES} minutes. ${MANUAL_RERUN}`,
			);
		}
		await sleep(RUN_POLL_INTERVAL_MS);
	}

	const jobs = await octokit.paginate(octokit.rest.actions.listJobsForWorkflowRun, {
		owner,
		repo,
		run_id: newestRun.id,
		filter: 'latest',
		per_page: 100,
	});
	const gate = jobs.find((job) => job.name === VISUAL_TESTS_CHECK);
	if (!gate) {
		appendStepSummary(
			`CI run ${newestRun.id} has no \`${VISUAL_TESTS_CHECK}\` job, so the visual check did not run on ${headSha}. Nothing to re-run.`,
		);
		return;
	}

	const { data: pr } = await octokit.rest.pulls.get({ owner, repo, pull_number: prNumber });
	if (pr.head.sha !== headSha) {
		appendStepSummary(
			`The PR has a newer commit than ${headSha}. Its own \`${VISUAL_TESTS_CHECK}\` run reads the label.`,
		);
		return;
	}

	// `checks.rerequestRun` refuses Actions jobs ("not rerequestable"), so re-run the job.
	try {
		await octokit.rest.actions.reRunJobForWorkflowRun({ owner, repo, job_id: gate.id });
	} catch (error) {
		throw new Error(`GitHub did not re-run \`${VISUAL_TESTS_CHECK}\` (${error}). ${MANUAL_RERUN}`);
	}
	appendStepSummary(
		`Re-ran \`${VISUAL_TESTS_CHECK}\` (job ${gate.id}) of CI run ${newestRun.id} on ${headSha}.`,
	);
}

/**
 * @param {{ octokit: import('../github-helpers.mjs').GitHubInstance, owner: string, repo: string, event: any,
 *           sleep?: (ms: number) => Promise<void> }} params
 */
export async function run({ octokit, owner, repo, event, sleep = wait }) {
	const { action, pull_request: pr } = event;
	if (pr.head.repo.full_name !== `${owner}/${repo}`) {
		appendStepSummary(
			`This is a fork PR, so this job cannot re-run checks or change labels. \`${VISUAL_TESTS_CHECK}\` still shows the result of the old label. A maintainer re-runs it from the Checks tab after each label change.`,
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
				'Someone with write access approves the visual changes. They add the label after the last push, and `Visual tests` then runs again.',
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

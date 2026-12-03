/**
 * Keeps the `visual:approved` label and the `Visual tests` check in step.
 *
 * - `labeled`: when the label is valid, it re-runs `Visual tests`, so the check
 *   reads the label and passes. Otherwise it removes the label and fails.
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
	removeLabel,
} from '../github-helpers.mjs';
import { APPROVAL_LABEL, checkVisualApproval } from '../visual/check-visual-approval.mjs';

/** The `Visual tests` job of `test-visual-reusable.yml`, as its caller names it. */
const isVisualTestsCheck = (/** @type {{ name: string }} */ { name }) =>
	name === 'Visual tests' || name.endsWith(' / Visual tests');

/**
 * Re-runs the latest completed `Visual tests` check run of a commit.
 *
 * @param {{ octokit: import('../github-helpers.mjs').GitHubInstance, owner: string, repo: string, headSha: string }} params
 */
async function rerunVisualTests({ octokit, owner, repo, headSha }) {
	const checkRuns = await octokit.paginate(octokit.rest.checks.listForRef, {
		owner,
		repo,
		ref: headSha,
		per_page: 100,
	});
	const checkRun = checkRuns.find(isVisualTestsCheck);
	if (!checkRun) {
		appendStepSummary(`No \`Visual tests\` check run on ${headSha}. Nothing to re-run.`);
		return;
	}
	if (checkRun.status !== 'completed') {
		// The job reads the label in its last step, so it sees the change.
		appendStepSummary('`Visual tests` is still running. It reads the label when it ends.');
		return;
	}
	try {
		await octokit.rest.checks.rerequestRun({ owner, repo, check_run_id: checkRun.id });
	} catch (error) {
		// An Actions check run has the ID of its job.
		console.log(`Re-requesting check run ${checkRun.id} failed (${error}). Re-running its job.`);
		await octokit.rest.actions.reRunJobForWorkflowRun({ owner, repo, job_id: checkRun.id });
	}
	appendStepSummary(`Re-ran \`${checkRun.name}\` (check run ${checkRun.id}) on ${headSha}.`);
}

/**
 * @param {{ octokit: import('../github-helpers.mjs').GitHubInstance, owner: string, repo: string, event: any }} params
 */
export async function run({ octokit, owner, repo, event }) {
	const { action, pull_request: pr } = event;
	if (pr.head.repo.full_name !== `${owner}/${repo}`) {
		appendStepSummary(
			'This is a fork PR, so this job cannot re-run checks or change labels. A maintainer re-runs the failed `Visual tests` job from the Checks tab.',
		);
		return;
	}
	const headSha = pr.head.sha;

	if (action === 'synchronize') {
		await removeLabel(pr.number, APPROVAL_LABEL);
		appendStepSummary(`Removed \`${APPROVAL_LABEL}\`: it approved an older commit.`);
		return;
	}
	if (event.label?.name !== APPROVAL_LABEL) return;

	if (action === 'unlabeled') {
		await rerunVisualTests({ octokit, owner, repo, headSha });
		return;
	}
	if (action === 'labeled') {
		const approval = await checkVisualApproval({
			octokit,
			owner,
			repo,
			prNumber: pr.number,
			headSha,
		});
		if (approval.approved) {
			await rerunVisualTests({ octokit, owner, repo, headSha });
			return;
		}
		await removeLabel(pr.number, APPROVAL_LABEL);
		appendStepSummary(`Removed \`${APPROVAL_LABEL}\`: ${approval.reason}`);
		throw new Error(`Removed the ${APPROVAL_LABEL} label. ${approval.reason}`);
	}
}

export async function main() {
	const { octokit, owner, repo } = initGithub();
	await run({ octokit, owner, repo, event: getEventFromGithubEventPath() });
}

/**
 * Checks the `visual:approved` label of a PR for the `Visual tests` job.
 *
 * The label approves the changed and new screenshots of the head commit when
 * someone with write access who is not the PR author added it after that
 * commit was pushed. The job runs this only when it found visual changes.
 *
 * Env: VISUAL_CHANGED and VISUAL_NEW, the numbers of changed and new screenshots.
 */
import {
	appendStepSummary,
	ensureEnvVar,
	getEventFromGithubEventPath,
	initGithub,
} from '../github-helpers.mjs';

export const APPROVAL_LABEL = 'visual:approved';
/** Its runs on a PR branch give the time a commit was pushed there. */
const PR_WORKFLOW = 'ci-pull-requests.yml';
/** The `permission` field reports `maintain` as `write` and `triage` as `read`. */
const APPROVER_PERMISSIONS = ['admin', 'write'];

/**
 * @typedef {{ event: string, label?: { name: string }, actor: { login: string } | null, created_at: string }} IssueEvent
 * @typedef {{ approved: true, login: string, at: string } | { approved: false, reason: string }} Approval
 */

/**
 * Says whether the `visual:approved` label approves the PR's current head commit.
 *
 * @param {{ labels: string[], events: IssueEvent[], prAuthor: string, headPushedAt: string,
 *           getPermission: (login: string) => Promise<string> }} input
 * @returns {Promise<Approval>}
 */
export async function evaluateVisualApproval({
	labels,
	events,
	prAuthor,
	headPushedAt,
	getPermission,
}) {
	if (!labels.includes(APPROVAL_LABEL)) {
		return { approved: false, reason: `The PR has no \`${APPROVAL_LABEL}\` label.` };
	}
	const labeled = events
		.filter((event) => event.event === 'labeled' && event.label?.name === APPROVAL_LABEL)
		.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
		.at(-1);
	if (!labeled?.actor) {
		return {
			approved: false,
			reason: 'Cannot find who added the label. Remove the label and add it again.',
		};
	}
	const { login } = labeled.actor;
	if (login.toLowerCase() === prAuthor.toLowerCase()) {
		return {
			approved: false,
			reason: `@${login} added the label, but is the PR author. Someone else with write access must add it.`,
		};
	}
	if (Date.parse(labeled.created_at) <= Date.parse(headPushedAt)) {
		return {
			approved: false,
			reason: `@${login} added the label before the last push. Remove the label and add it again.`,
		};
	}
	const permission = await getPermission(login);
	if (!APPROVER_PERMISSIONS.includes(permission)) {
		return {
			approved: false,
			reason: `@${login} has \`${permission}\` access. The label needs write access or more.`,
		};
	}
	return { approved: true, login, at: labeled.created_at };
}

/**
 * Reads the label, its events and the push time of the head commit from GitHub.
 *
 * @param {{ octokit: import('../github-helpers.mjs').GitHubInstance, owner: string, repo: string,
 *           prNumber: number, headSha: string }} params
 * @returns {Promise<Approval>}
 */
export async function checkVisualApproval({ octokit, owner, repo, prNumber, headSha }) {
	const { data: pr } = await octokit.rest.pulls.get({ owner, repo, pull_number: prNumber });
	const events = await octokit.paginate(octokit.rest.issues.listEvents, {
		owner,
		repo,
		issue_number: prNumber,
		per_page: 100,
	});
	// The first CI run of this commit on this PR branch starts when the commit is
	// pushed there. A run of the same commit on another branch does not count.
	const runs = await octokit.paginate(octokit.rest.actions.listWorkflowRuns, {
		owner,
		repo,
		workflow_id: PR_WORKFLOW,
		head_sha: headSha,
		event: 'pull_request',
		per_page: 100,
	});
	const headPushedAt = runs
		.filter(
			(run) =>
				run.head_branch === pr.head.ref &&
				run.head_repository?.full_name === pr.head.repo?.full_name,
		)
		.map((run) => run.created_at)
		.sort()[0];
	if (!headPushedAt) {
		throw new Error(
			`Cannot find when ${headSha} was pushed to ${pr.head.ref}: it has no ${PR_WORKFLOW} run.`,
		);
	}

	return await evaluateVisualApproval({
		labels: pr.labels.map((label) => label.name),
		events,
		prAuthor: pr.user.login,
		headPushedAt,
		getPermission: async (username) =>
			(await octokit.rest.repos.getCollaboratorPermissionLevel({ owner, repo, username })).data
				.permission,
	});
}

export async function main() {
	const changes = Number(ensureEnvVar('VISUAL_CHANGED')) + Number(ensureEnvVar('VISUAL_NEW'));
	const { pull_request: pr } = getEventFromGithubEventPath();
	const { octokit, owner, repo } = initGithub();

	const approval = await checkVisualApproval({
		octokit,
		owner,
		repo,
		prNumber: pr.number,
		headSha: pr.head.sha,
	});
	if (approval.approved) {
		appendStepSummary(
			`**Approved:** @${approval.login} added \`${APPROVAL_LABEL}\` at ${approval.at}.`,
		);
		return;
	}
	appendStepSummary(`**Not approved:** ${approval.reason}`);
	throw new Error(
		`${changes} visual changes need the ${APPROVAL_LABEL} label from someone with write access who is not the author. ${approval.reason}`,
	);
}

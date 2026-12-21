import { appendStepSummary, getEventFromGithubEventPath, initGithub } from '../github-helpers.mjs';

function scanTimestamp(step, job) {
	const timestamp = step.completed_at ?? step.started_at ?? job.completed_at ?? job.started_at;
	return timestamp ? Date.parse(timestamp) : Number.NaN;
}

export async function findKnipResult({ runs, repository, currentRunId, scan, getJobs }) {
	let latest = null;
	for (const run of runs.toSorted((a, b) => b.id - a.id)) {
		if (run.id === currentRunId || run.head_repository?.full_name !== repository) continue;
		const jobs = await getJobs(run);
		const job = jobs.find((j) => j.name === 'Unused Dependencies');
		const step = job?.steps?.find((s) => s.name === scan);
		if (!step || step.conclusion === 'skipped') continue;
		const timestamp = scanTimestamp(step, job);
		if (Number.isNaN(timestamp)) return '';
		const url = job.conclusion === 'success' && step.conclusion === 'success' ? job.html_url : '';
		if (!latest || timestamp > latest.timestamp || (timestamp === latest.timestamp && !url)) {
			latest = { timestamp, url };
		}
	}
	return latest?.url ?? '';
}

export async function main() {
	const { octokit, owner, repo } = initGithub();
	const { head } = getEventFromGithubEventPath().pull_request;
	const { data } = await octokit.rest.actions.listWorkflowRuns({
		owner,
		repo,
		workflow_id: 'ci-pr-quality.yml',
		event: 'pull_request',
		head_sha: head.sha,
		branch: head.ref,
		per_page: 10,
	});
	const url = await findKnipResult({
		runs: data.workflow_runs,
		repository: `${owner}/${repo}`,
		currentRunId: Number(process.env.GITHUB_RUN_ID),
		scan: process.env.KNIP_SCAN_STEP,
		getJobs: async (run) => {
			const response = await octokit.rest.actions.listJobsForWorkflowRunAttempt({
				owner,
				repo,
				run_id: run.id,
				attempt_number: run.run_attempt,
				per_page: 100,
			});
			return response.data.jobs;
		},
	});
	if (url) appendStepSummary(`Knip already passed on this checkout and runner image: ${url}`);
	return url;
}

/**
 * Cancels queued or in-progress workflow runs for a destroyed merge group.
 *
 * When GitHub invalidates or dequeues a merge group, GitHub deletes the
 * temporary queue ref and creates a replacement merge group, but GitHub
 * Actions does not cancel runs already started on the dead head SHA.
 */
import { getEventFromGithubEventPath, initGithub } from './github-helpers.mjs';

const CANCELLABLE_REASONS = new Set(['invalidated', 'dequeued']);

/** @param {string | undefined} reason */
export function shouldCancelDestroyedMergeGroup(reason) {
	return typeof reason === 'string' && CANCELLABLE_REASONS.has(reason);
}

/**
 * Selects non-completed run IDs to cancel, excluding the current workflow run.
 *
 * @param {Array<{ id: number, status?: string }>} runs
 * @param {number} currentRunId
 */
export function selectRunsToCancel(runs, currentRunId) {
	const seen = new Set();
	const ids = [];
	for (const run of runs) {
		if (!run?.id || run.id === currentRunId || run.status === 'completed' || seen.has(run.id)) {
			continue;
		}
		seen.add(run.id);
		ids.push(run.id);
	}
	return ids;
}

export async function main() {
	const event = getEventFromGithubEventPath();
	const reason = event.reason;
	if (!shouldCancelDestroyedMergeGroup(reason)) {
		console.log(`Skipping cancellation for merge_group destroy reason: ${reason ?? 'unknown'}`);
		return '0';
	}

	const headSha = event.merge_group?.head_sha;
	if (!headSha) {
		console.log('Missing merge_group.head_sha in event payload');
		return '0';
	}

	const currentRunId = Number(process.env.GITHUB_RUN_ID || 0);
	const { octokit, owner, repo } = initGithub();

	// Query all statuses in one call so runs in waiting/requested/pending or
	// transitioning between queued and in_progress are never missed.
	const allRuns = await octokit.paginate(octokit.rest.actions.listWorkflowRunsForRepo, {
		owner,
		repo,
		event: 'merge_group',
		head_sha: headSha,
		per_page: 100,
	});

	const runIds = selectRunsToCancel(allRuns, currentRunId);
	if (runIds.length === 0) {
		console.log(`No active merge_group runs found for ${headSha} (reason: ${reason})`);
		return '0';
	}

	let cancelled = 0;
	for (const runId of runIds) {
		try {
			await octokit.rest.actions.cancelWorkflowRun({
				owner,
				repo,
				run_id: runId,
			});
			cancelled++;
			console.log(`Cancelled merge_group run ${runId} for ${headSha} (reason: ${reason})`);
		} catch (error) {
			const status = error && typeof error === 'object' ? error.status : undefined;
			if (status === 409) {
				console.log(`Run ${runId} already completed; skipping`);
				continue;
			}
			console.log(
				`::warning::Failed to cancel merge_group run ${runId}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	return String(cancelled);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	console.log(await main());
}

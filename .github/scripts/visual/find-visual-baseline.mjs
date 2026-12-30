/**
 * Finds the stored `master` visual baseline for the base commit of a PR.
 *
 * Computes the key from the base commit's visual inputs and lists the
 * artifacts with that name. It accepts only an artifact that a `master` run of
 * `test-visual-baseline.yml` in n8n-io/n8n uploaded, so a PR or a fork cannot
 * supply a baseline under the same name.
 *
 * The baseline only saves time. On any error, it warns and gives no baseline,
 * so the job renders the base.
 *
 * Env: BASE_REF, the commit to find a baseline for.
 * Returns JSON for `run-workflow-script`: `{ key, runId }`, with `runId` empty
 * when no baseline matches.
 */
import { readFileSync } from 'node:fs';

import { ensureEnvVar, initGithub, sh } from '../github-helpers.mjs';
import { visualInputsKey } from './visual-inputs-hash.mjs';

export const BASELINE_WORKFLOW_PATH = '.github/workflows/test-visual-baseline.yml';
const BASELINE_REPOSITORY = 'n8n-io/n8n';
const BASELINE_BRANCH = 'master';
const BASELINE_EVENTS = ['push', 'schedule', 'workflow_dispatch'];

/**
 * @typedef {{ id: number, expired: boolean, created_at: string, workflow_run?: { id?: number } | null }} Artifact
 * @typedef {{ id: number, event: string, head_branch: string | null, path: string,
 *             repository: { full_name: string }, head_repository: { full_name: string } | null }} WorkflowRun
 */

/** @param {WorkflowRun} run */
function isBaselineRun(run) {
	return (
		BASELINE_EVENTS.includes(run.event) &&
		run.head_branch === BASELINE_BRANCH &&
		run.path === BASELINE_WORKFLOW_PATH &&
		run.repository.full_name === BASELINE_REPOSITORY &&
		run.head_repository?.full_name === BASELINE_REPOSITORY
	);
}

/**
 * Gives the run of the newest valid baseline artifact, or null.
 *
 * @param {{ artifacts: Artifact[], getRun: (runId: number) => Promise<WorkflowRun> }} input
 * @returns {Promise<WorkflowRun | null>}
 */
export async function selectBaseline({ artifacts, getRun }) {
	const candidates = artifacts
		.filter((artifact) => !artifact.expired && artifact.workflow_run?.id)
		.sort((a, b) => b.created_at.localeCompare(a.created_at));
	for (const artifact of candidates) {
		const run = await getRun(/** @type {number} */ (artifact.workflow_run?.id));
		if (isBaselineRun(run)) return run;
	}
	return null;
}

/**
 * @param {{ baseRef: string, environment?: () => string, listArtifacts: (key: string) => Promise<Artifact[]>,
 *           getRun: (runId: number) => Promise<WorkflowRun> }} input
 * @returns {Promise<{ key: string, runId: string }>}
 */
export async function findBaseline({ baseRef, environment, listArtifacts, getRun }) {
	let key = '';
	try {
		key = visualInputsKey(baseRef, undefined, environment?.());
		const run = await selectBaseline({ artifacts: await listArtifacts(key), getRun });
		console.log(
			run
				? `Baseline ${key}: run ${run.id}.`
				: `No stored baseline matches ${key}. The job renders the base.`,
		);
		return { key, runId: run ? String(run.id) : '' };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.log(`::warning::The baseline lookup failed (${message}). The job renders the base.`);
		return { key, runId: '' };
	}
}

function renderEnvironment() {
	// A runner update can change font selection without any changes in Git.
	return [
		process.arch,
		readFileSync('/etc/os-release', 'utf8'),
		sh('fc-list', []).split('\n').sort().join('\n'),
		sh('dpkg-query', ['-W', 'libfontconfig1', 'libfreetype6', 'fonts-*']),
	].join('\n');
}

export async function main() {
	const baseRef = ensureEnvVar('BASE_REF');
	const { octokit, owner, repo } = initGithub();
	const result = await findBaseline({
		baseRef,
		environment: renderEnvironment,
		listArtifacts: async (name) =>
			await octokit.paginate(octokit.rest.actions.listArtifactsForRepo, {
				owner,
				repo,
				name,
				per_page: 100,
			}),
		getRun: async (runId) =>
			(await octokit.rest.actions.getWorkflowRun({ owner, repo, run_id: runId })).data,
	});
	return JSON.stringify(result);
}

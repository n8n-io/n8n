#!/usr/bin/env node
/**
 * Selects the base image refresh PR to approve and to set to auto-merge, after
 * `docker-build-smoke.yml` passed on the PR head.
 *
 * The smoke test is not a required check, so auto-merge does not wait for it.
 * `sec-base-image-refresh-automerge.yml` runs this script after each smoke run
 * (`workflow_run`). The script selects the PR only when all of these are true:
 * - The PR comes from a branch of AUTO_MERGE_BRANCHES in this repository. The
 *   branch is the auto-merge decision: sec-base-image-refresh.yml writes a PR
 *   that a person must review to a branch of REVIEW_BRANCHES. The script does
 *   not read the PR body, because other automations edit it.
 * - The smoke run is a pull_request run of `docker-build-smoke.yml`, it tested
 *   the current head of the PR, it passed, and the builds of both platforms
 *   passed. A run that skipped the builds also passes.
 * - The PR is open, is not a draft, and merges on master.
 * - The refresh GitHub App opened the PR and made the last push to the branch,
 *   and that push wrote the PR head.
 *
 * The workflow approves the tested head and sets auto-merge only for that
 * head. A push after the check makes the approval stale (master dismisses
 * stale reviews), so the new head merges only after its own smoke run.
 *
 * When a PR of an auto-merge branch does not pass the checks, the script writes
 * a Slack alert. A PR that a person reviews gets no alert here, because
 * base-image-alerts.mjs reports it. A run on an older head gets no alert,
 * because the smoke run of the new head decides.
 *
 * Usage: node base-image-automerge.mjs --run-id <smoke run id> --text <file>
 * Writes pull-request-number=<number, or empty>, head-sha=<the tested PR head,
 * or empty> and alert=true|false to $GITHUB_OUTPUT, the alert to the --text
 * file, and the decision to $GITHUB_STEP_SUMMARY.
 */

import { appendFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { AUTO_MERGE_BRANCHES, REVIEW_BRANCHES } from './base-image-alerts.mjs';
import { fetchWithRetry, github } from './base-image-chain-pr.mjs';
import { REFRESH_BRANCH } from './base-image-pin-pr.mjs';

/** The GitHub App that opens the refresh PRs (N8N_ASSISTANT_APP_ID). */
export const APP_LOGIN = 'n8n-assistant';
export const SMOKE_WORKFLOW = '.github/workflows/docker-build-smoke.yml';
/** The build jobs of the smoke run. Each must pass. */
export const SMOKE_JOBS = ['Docker Build (no cache, amd64)', 'Docker Build (no cache, arm64)'];
/** The activities that write a commit to a branch, from the repository activity API. */
const PUSHES = new Set(['push', 'force_push', 'branch_creation']);

/** Whether a GraphQL actor is the refresh GitHub App. A user can have the same login. */
const isApp = (actor) => actor?.__typename === 'Bot' && actor.login === APP_LOGIN;

/**
 * The PR to approve and to set to auto-merge, or null, with its tested head
 * and the reason. `stalled` is the number of a PR that must auto-merge but does
 * not, or null. That PR needs an alert.
 * `run` is the smoke run and `jobs` its jobs (REST). `prs` are the open PRs of
 * the head branch of the run (GraphQL), and can include PRs from forks.
 * `activity` is the newest activity on that branch (REST), or undefined.
 */
export function decide({ repository, run, jobs, prs, activity }) {
	const skip = (reason, stalled = null) => ({ number: null, sha: null, reason, stalled });
	const branch = run.head_branch ?? '';

	if (run.path !== SMOKE_WORKFLOW || run.event !== 'pull_request') {
		return skip(`run ${run.id} is not a pull_request run of ${SMOKE_WORKFLOW}`);
	}
	if (run.head_repository?.full_name !== repository) {
		return skip('the smoke run tested a branch of another repository');
	}
	if (!branch.startsWith(REFRESH_BRANCH)) return skip(`${branch} is not a refresh branch`);
	if (REVIEW_BRANCHES.includes(branch)) return skip(`a person reviews the PR of ${branch}`);

	// GitHub allows more than one open PR from a branch, each with its own base.
	const own = prs.filter((pr) => pr.headRepository?.nameWithOwner === repository);
	if (own.length === 0) return skip(`no open PR comes from ${branch}`);
	const [pr] = own;
	if (pr.headRefOid !== run.head_sha) {
		return skip(`the smoke run tested ${run.head_sha}, not the head of PR #${pr.number}`);
	}

	const stop = (reason) => skip(reason, pr.number);
	if (own.length > 1) return stop(`${own.length} open PRs come from ${branch}`);
	if (!AUTO_MERGE_BRANCHES.includes(branch)) return stop(`${branch} has no auto-merge decision`);
	if (run.conclusion !== 'success') return stop(`the smoke run concluded ${run.conclusion}`);
	const failed = SMOKE_JOBS.filter(
		(name) => jobs.find((job) => job.name === name)?.conclusion !== 'success',
	);
	if (failed.length > 0) return stop(`these smoke jobs did not pass: ${failed.join(', ')}`);
	if (pr.isDraft) return stop('it is a draft');
	if (pr.baseRefName !== 'master') return stop(`it merges on ${pr.baseRefName}`);
	if (!isApp(pr.author)) return stop(`${APP_LOGIN} did not open it`);
	if (
		!PUSHES.has(activity?.activity_type) ||
		activity.actor?.type !== 'Bot' ||
		activity.actor.login !== `${APP_LOGIN}[bot]`
	) {
		return stop(`${APP_LOGIN} did not make the last push to ${branch}`);
	}
	if (activity.after !== pr.headRefOid) {
		return stop(`the last push to ${branch} did not write its head`);
	}
	return {
		number: pr.number,
		sha: pr.headRefOid,
		reason: `PR #${pr.number} is ready for auto-merge`,
		stalled: null,
	};
}

/** The Slack alert for a PR that must auto-merge but does not. */
export const renderAlert = ({ serverUrl, repository, stalled, reason, runUrl }) =>
	`<${serverUrl}/${repository}/pull/${stalled}|#${stalled}> did not get auto-merge: ${reason}. Check the PR and the <${runUrl}|smoke run>.`;

const json = async (path) => await (await github(path, 'application/vnd.github+json')).json();

/** The open PRs of a head branch, from the GitHub GraphQL API. */
async function openPullRequests(branch) {
	const {
		GITHUB_GRAPHQL_URL = 'https://api.github.com/graphql',
		GITHUB_REPOSITORY,
		GITHUB_TOKEN,
	} = process.env;
	const [owner, name] = GITHUB_REPOSITORY.split('/');
	const query = `query($owner: String!, $name: String!, $branch: String!) {
		repository(owner: $owner, name: $name) {
			pullRequests(headRefName: $branch, states: OPEN, first: 10) {
				nodes {
					number isDraft baseRefName headRefOid
					headRepository { nameWithOwner }
					author { __typename login }
				}
			}
		}
	}`;
	const response = await fetchWithRetry(GITHUB_GRAPHQL_URL, {
		method: 'POST',
		headers: { authorization: `Bearer ${GITHUB_TOKEN}`, 'content-type': 'application/json' },
		body: JSON.stringify({ query, variables: { owner, name, branch } }),
		signal: AbortSignal.timeout(30_000),
	});
	if (!response.ok) throw new Error(`the GraphQL API returned ${response.status}`);
	const { data, errors } = await response.json();
	if (errors?.length) throw new Error(`the GraphQL API returned: ${errors[0].message}`);
	return data.repository.pullRequests.nodes;
}

async function main() {
	const { values } = parseArgs({
		options: { 'run-id': { type: 'string' }, text: { type: 'string' } },
	});
	const runId = values['run-id'] ?? '';
	if (!/^\d+$/.test(runId)) throw new Error('--run-id <smoke run id> is required');
	if (!values.text) throw new Error('--text <file> is required');

	const run = await json(`actions/runs/${runId}`);
	const { jobs } = await json(`actions/runs/${runId}/jobs?filter=latest&per_page=100`);
	const prs = await openPullRequests(run.head_branch);
	const ref = encodeURIComponent(`refs/heads/${run.head_branch}`);
	const [activity] = await json(`activity?ref=${ref}&per_page=1`);

	const { GITHUB_REPOSITORY: repository, GITHUB_SERVER_URL: serverUrl } = process.env;
	const { number, sha, reason, stalled } = decide({
		repository,
		run,
		jobs,
		prs,
		activity,
	});
	console.log(reason);
	if (stalled) {
		const alert = { serverUrl, repository, stalled, reason, runUrl: run.html_url };
		writeFileSync(values.text, renderAlert(alert));
	}
	appendFileSync(
		process.env.GITHUB_OUTPUT,
		`pull-request-number=${number ?? ''}\nhead-sha=${sha ?? ''}\nalert=${stalled !== null}\n`,
	);
	appendFileSync(
		process.env.GITHUB_STEP_SUMMARY,
		`${number ? 'Auto-merge' : 'No auto-merge'}: ${reason}.\n`,
	);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	await main();
}

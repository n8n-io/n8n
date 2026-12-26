#!/usr/bin/env node
/**
 * Selects the base image refresh PR to approve and to set to auto-merge, after
 * `docker-build-smoke.yml` passed on the PR head.
 *
 * The smoke test is not a required check, so auto-merge does not wait for it.
 * `sec-base-image-refresh-automerge.yml` runs this script after each smoke run
 * (`workflow_run`). The script selects the PR only when all of these are true:
 * - The smoke run is a pull_request run of `docker-build-smoke.yml`, it passed,
 *   and the builds of both platforms passed. A run that skipped the builds
 *   also passes.
 * - The PR is open, is not a draft, merges on master, and comes from a
 *   `base-image-refresh/` branch of this repository.
 * - The smoke run tested the current head of the PR.
 * - The refresh GitHub App opened the PR and wrote the last edit of its body.
 *   The body has one auto-merge line, and that line is "yes" (see
 *   renderAutoMerge in base-image-pin-pr.mjs).
 * - The refresh GitHub App made the last push to the branch, and that push
 *   wrote the PR head.
 *
 * The workflow approves the tested head and sets auto-merge only for that
 * head. A push after the check makes the approval stale (master dismisses
 * stale reviews), so the new head merges only after its own smoke run.
 *
 * Usage: node base-image-automerge.mjs --run-id <smoke run id>
 * Writes pull-request-number=<number, or empty> and head-sha=<the tested PR
 * head, or empty> to $GITHUB_OUTPUT, and the
 * decision to $GITHUB_STEP_SUMMARY.
 */

import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { fetchWithRetry, github } from './base-image-chain-pr.mjs';
import { READY_LINE } from './base-image-pin-pr.mjs';

/** The GitHub App that opens the refresh PRs (N8N_ASSISTANT_APP_ID). */
export const APP_LOGIN = 'n8n-assistant';
export const REFRESH_BRANCH = 'base-image-refresh/';
export const SMOKE_WORKFLOW = '.github/workflows/docker-build-smoke.yml';
/** The build jobs of the smoke run. Each must pass. */
export const SMOKE_JOBS = ['Docker Build (no cache, amd64)', 'Docker Build (no cache, arm64)'];
/** The activities that write a commit to a branch, from the repository activity API. */
const PUSHES = new Set(['push', 'force_push', 'branch_creation']);

const AUTO_MERGE_LINE = /^\*\*Ready for auto-merge: /;

/** The auto-merge lines of a PR body. */
const autoMergeLines = (body) =>
	(body ?? '')
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => AUTO_MERGE_LINE.test(line));

/** Whether a GraphQL actor is the refresh GitHub App. A user can have the same login. */
const isApp = (actor) => actor?.__typename === 'Bot' && actor.login === APP_LOGIN;

/**
 * The PR to approve and to set to auto-merge, or null, with its tested head
 * and the reason.
 * `run` is the smoke run and `jobs` its jobs (REST). `prs` are the open PRs of
 * the head branch of the run (GraphQL), and can include PRs from forks.
 * `activity` is the newest activity on that branch (REST), or undefined.
 */
export function decide({ repository, run, jobs, prs, activity }) {
	const skip = (reason) => ({ number: null, sha: null, reason });

	if (run.path !== SMOKE_WORKFLOW || run.event !== 'pull_request') {
		return skip(`run ${run.id} is not a pull_request run of ${SMOKE_WORKFLOW}`);
	}
	if (run.conclusion !== 'success') return skip(`the smoke run concluded ${run.conclusion}`);
	if (run.head_repository?.full_name !== repository) {
		return skip('the smoke run tested a branch of another repository');
	}
	if (!run.head_branch?.startsWith(REFRESH_BRANCH)) {
		return skip(`${run.head_branch} is not a refresh branch`);
	}
	const failed = SMOKE_JOBS.filter(
		(name) => jobs.find((job) => job.name === name)?.conclusion !== 'success',
	);
	if (failed.length > 0) return skip(`these smoke jobs did not pass: ${failed.join(', ')}`);

	const own = prs.filter((pr) => pr.headRepository?.nameWithOwner === repository);
	if (own.length !== 1) return skip(`${own.length} open PRs come from ${run.head_branch}`);
	const [pr] = own;
	const label = `PR #${pr.number}`;

	if (pr.state !== 'OPEN' || pr.isDraft) return skip(`${label} is not open, or is a draft`);
	if (pr.baseRefName !== 'master') return skip(`${label} merges on ${pr.baseRefName}`);
	if (pr.headRefOid !== run.head_sha) {
		return skip(`the smoke run tested ${run.head_sha}, not the head of ${label}`);
	}
	if (!isApp(pr.author)) return skip(`${APP_LOGIN} did not open ${label}`);
	if (pr.editor && !isApp(pr.editor)) {
		return skip(`${pr.editor.login} wrote the last edit of the body of ${label}`);
	}
	const lines = autoMergeLines(pr.body);
	if (lines.length !== 1 || lines[0] !== READY_LINE) {
		return skip(`the body of ${label} does not tell that it is ready for auto-merge`);
	}
	if (
		!PUSHES.has(activity?.activity_type) ||
		activity.actor?.type !== 'Bot' ||
		activity.actor.login !== `${APP_LOGIN}[bot]`
	) {
		return skip(`${APP_LOGIN} did not make the last push to ${pr.headRefName}`);
	}
	if (activity.after !== pr.headRefOid) {
		return skip(`the last push to ${pr.headRefName} did not write the head of ${label}`);
	}
	return { number: pr.number, sha: pr.headRefOid, reason: `${label} is ready for auto-merge` };
}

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
					number state isDraft baseRefName headRefName headRefOid body
					headRepository { nameWithOwner }
					author { __typename login }
					editor { __typename login }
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
	const { values } = parseArgs({ options: { 'run-id': { type: 'string' } } });
	const runId = values['run-id'] ?? '';
	if (!/^\d+$/.test(runId)) throw new Error('--run-id <smoke run id> is required');

	const run = await json(`actions/runs/${runId}`);
	const { jobs } = await json(`actions/runs/${runId}/jobs?filter=latest&per_page=100`);
	const prs = await openPullRequests(run.head_branch);
	const ref = encodeURIComponent(`refs/heads/${run.head_branch}`);
	const [activity] = await json(`activity?ref=${ref}&per_page=1`);

	const { number, sha, reason } = decide({
		repository: process.env.GITHUB_REPOSITORY,
		run,
		jobs,
		prs,
		activity,
	});
	console.log(reason);
	appendFileSync(
		process.env.GITHUB_OUTPUT,
		`pull-request-number=${number ?? ''}\nhead-sha=${sha ?? ''}\n`,
	);
	appendFileSync(
		process.env.GITHUB_STEP_SUMMARY,
		`${number ? 'Auto-merge' : 'No auto-merge'}: ${reason}.\n`,
	);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	await main();
}

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { decide, renderAlert } from './base-image-automerge.mjs';

const head = 'a'.repeat(40);
const repository = 'n8n-io/n8n';
const bot = { __typename: 'Bot', login: 'n8n-assistant' };

/** A smoke run, its jobs, the PR and the last push that allow auto-merge. */
function ready() {
	return {
		repository,
		run: {
			id: 7,
			path: '.github/workflows/docker-build-smoke.yml',
			event: 'pull_request',
			conclusion: 'success',
			head_sha: head,
			head_branch: 'base-image-refresh/daily',
			head_repository: { full_name: repository },
		},
		jobs: [
			{ name: 'Check for relevant changes', conclusion: 'success' },
			{ name: 'Docker Build (no cache, amd64)', conclusion: 'success' },
			{ name: 'Docker Build (no cache, arm64)', conclusion: 'success' },
		],
		prs: [
			{
				number: 48572,
				isDraft: false,
				baseRefName: 'master',
				headRefOid: head,
				headRepository: { nameWithOwner: repository },
				author: bot,
			},
		],
		activity: {
			activity_type: 'force_push',
			after: head,
			actor: { login: 'n8n-assistant[bot]', type: 'Bot' },
		},
	};
}

/** The same input for the PR of another refresh branch. */
function onBranch(branch) {
	const input = ready();
	input.run.head_branch = branch;
	return input;
}

describe('decide', () => {
	it('selects a refresh PR that the App wrote and pushed, after the smoke run passed on its head', () => {
		assert.deepEqual(decide(ready()), {
			number: 48572,
			sha: head,
			reason: 'PR #48572 is ready for auto-merge',
			stalled: null,
		});
	});

	it('selects a new PR that has only the push that created the branch', () => {
		const input = ready();
		input.activity.activity_type = 'branch_creation';
		assert.equal(decide(input).number, 48572);
	});

	it('selects the PR of this repository when a fork has a PR from a branch with the same name', () => {
		const input = ready();
		input.prs.unshift({ ...input.prs[0], number: 1, headRepository: { nameWithOwner: 'x/n8n' } });
		assert.equal(decide(input).number, 48572);
	});

	for (const branch of [
		'node',
		'python',
		'rebuild',
		'upgrades',
		'runners-upgrades',
		'chain-build-base-image',
		'chain-build-node-pc-image',
		'chain-node',
	]) {
		it(`selects a PR of the auto-merge branch ${branch}`, () => {
			assert.equal(decide(onBranch(`base-image-refresh/${branch}`)).number, 48572);
		});
	}

	// No person must act: another run decides, or the decision of the PR is "no".
	const quiet = [
		[
			'a run of another workflow with the same name',
			(input) => (input.run.path = '.github/workflows/other.yml'),
			'run 7 is not a pull_request run of .github/workflows/docker-build-smoke.yml',
		],
		[
			'a smoke run on a branch of a fork',
			(input) => (input.run.head_repository.full_name = 'x/n8n'),
			'the smoke run tested a branch of another repository',
		],
		[
			'a branch that is not a refresh branch',
			(input) => (input.run.head_branch = 'feature/x'),
			'feature/x is not a refresh branch',
		],
		...['review', 'review-node', 'review-python', 'review-rebuild'].map((name) => [
			`the PR of ${name}, which a person reviews`,
			(input) => Object.assign(input, onBranch(`base-image-refresh/${name}`)),
			`a person reviews the PR of base-image-refresh/${name}`,
		]),
		[
			'no open PR from this repository',
			(input) => (input.prs[0].headRepository.nameWithOwner = 'x/n8n'),
			'no open PR comes from base-image-refresh/daily',
		],
		[
			'a smoke run on an older head',
			(input) => (input.prs[0].headRefOid = 'b'.repeat(40)),
			`the smoke run tested ${head}, not the head of PR #48572`,
		],
		[
			'a cancelled smoke run on an older head',
			(input) => {
				input.run.conclusion = 'cancelled';
				input.prs[0].headRefOid = 'b'.repeat(40);
			},
			`the smoke run tested ${head}, not the head of PR #48572`,
		],
	];

	for (const [name, change, reason] of quiet) {
		it(`skips ${name}, without an alert`, () => {
			const input = ready();
			change(input);
			assert.deepEqual(decide(input), { number: null, sha: null, reason, stalled: null });
		});
	}

	// The PR must auto-merge, but it does not.
	const stalls = [
		[
			'a refresh branch without a known decision',
			(input) => Object.assign(input, onBranch('base-image-refresh/review-daily')),
			'base-image-refresh/review-daily has no auto-merge decision',
		],
		[
			'a failed smoke run',
			(input) => (input.run.conclusion = 'failure'),
			'the smoke run concluded failure',
		],
		[
			'a cancelled smoke run on the current head',
			(input) => (input.run.conclusion = 'cancelled'),
			'the smoke run concluded cancelled',
		],
		[
			'a smoke run that skipped the builds',
			(input) => {
				input.jobs[1].conclusion = 'skipped';
				input.jobs.pop();
			},
			'these smoke jobs did not pass: Docker Build (no cache, amd64), Docker Build (no cache, arm64)',
		],
		['a draft PR', (input) => (input.prs[0].isDraft = true), 'it is a draft'],
		[
			'a PR on a release branch',
			(input) => (input.prs[0].baseRefName = 'release/2.x'),
			'it merges on release/2.x',
		],
		[
			'a PR that a person opened',
			(input) => (input.prs[0].author = { __typename: 'User', login: 'n8n-assistant' }),
			'n8n-assistant did not open it',
		],
		[
			'a last push by a person',
			(input) => (input.activity.actor = { login: 'someone', type: 'User' }),
			'n8n-assistant did not make the last push to base-image-refresh/daily',
		],
		[
			'a branch without a push activity',
			(input) => (input.activity = undefined),
			'n8n-assistant did not make the last push to base-image-refresh/daily',
		],
		[
			'a last push that did not write the PR head',
			(input) => (input.activity.after = 'c'.repeat(40)),
			'the last push to base-image-refresh/daily did not write its head',
		],
	];

	for (const [name, change, reason] of stalls) {
		it(`stops on ${name}, and names the PR for the alert`, () => {
			const input = ready();
			change(input);
			assert.deepEqual(decide(input), { number: null, sha: null, reason, stalled: 48572 });
		});
	}
});

describe('renderAlert', () => {
	it('links the PR and the smoke run, and tells the reason', () => {
		assert.equal(
			renderAlert({
				serverUrl: 'https://github.com',
				repository,
				stalled: 48572,
				reason: 'the smoke run concluded failure',
				runUrl: 'https://github.com/n8n-io/n8n/actions/runs/7',
			}),
			'<https://github.com/n8n-io/n8n/pull/48572|#48572> did not get auto-merge: the smoke run concluded failure. Check the PR and the <https://github.com/n8n-io/n8n/actions/runs/7|smoke run>.',
		);
	});
});

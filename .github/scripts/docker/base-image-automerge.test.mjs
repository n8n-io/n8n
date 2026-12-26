import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from './base-image-automerge.mjs';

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
				state: 'OPEN',
				isDraft: false,
				baseRefName: 'master',
				headRefName: 'base-image-refresh/daily',
				headRefOid: head,
				headRepository: { nameWithOwner: repository },
				author: bot,
				editor: bot,
				body: 'Pins the digests.\n\n**Ready for auto-merge: yes.**\n\nRemoved findings:',
			},
		],
		activity: {
			activity_type: 'force_push',
			after: head,
			actor: { login: 'n8n-assistant[bot]', type: 'Bot' },
		},
	};
}

describe('decide', () => {
	it('selects a refresh PR that the App wrote and pushed, after the smoke run passed on its head', () => {
		assert.deepEqual(decide(ready()), {
			number: 48572,
			sha: head,
			reason: 'PR #48572 is ready for auto-merge',
		});
	});

	it('selects a new PR that has no body edit and only the push that created the branch', () => {
		const input = ready();
		input.prs[0].editor = null;
		input.activity.activity_type = 'branch_creation';
		assert.equal(decide(input).number, 48572);
	});

	it('selects the PR of this repository when a fork has a PR from a branch with the same name', () => {
		const input = ready();
		input.prs.unshift({ ...input.prs[0], number: 1, headRepository: { nameWithOwner: 'x/n8n' } });
		assert.equal(decide(input).number, 48572);
	});

	const skips = [
		[
			'a run of another workflow with the same name',
			(input) => (input.run.path = '.github/workflows/other.yml'),
			'run 7 is not a pull_request run of .github/workflows/docker-build-smoke.yml',
		],
		[
			'a failed smoke run',
			(input) => (input.run.conclusion = 'failure'),
			'the smoke run concluded failure',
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
		[
			'a smoke run that skipped the builds',
			(input) => {
				input.jobs[1].conclusion = 'skipped';
				input.jobs.pop();
			},
			'these smoke jobs did not pass: Docker Build (no cache, amd64), Docker Build (no cache, arm64)',
		],
		[
			'no open PR from this repository',
			(input) => (input.prs[0].headRepository.nameWithOwner = 'x/n8n'),
			'0 open PRs come from base-image-refresh/daily',
		],
		[
			'a draft PR',
			(input) => (input.prs[0].isDraft = true),
			'PR #48572 is not open, or is a draft',
		],
		[
			'a PR on a release branch',
			(input) => (input.prs[0].baseRefName = 'release/2.x'),
			'PR #48572 merges on release/2.x',
		],
		[
			'a smoke run on an older head',
			(input) => (input.prs[0].headRefOid = 'b'.repeat(40)),
			`the smoke run tested ${head}, not the head of PR #48572`,
		],
		[
			'a PR that a person opened',
			(input) => (input.prs[0].author = { __typename: 'User', login: 'n8n-assistant' }),
			'n8n-assistant did not open PR #48572',
		],
		[
			'a body that a person edited last',
			(input) => (input.prs[0].editor = { __typename: 'User', login: 'someone' }),
			'someone wrote the last edit of the body of PR #48572',
		],
		[
			'a body that is not ready for auto-merge',
			(input) =>
				(input.prs[0].body =
					'**Ready for auto-merge: no.** A person must review this PR before the merge.'),
			'the body of PR #48572 does not tell that it is ready for auto-merge',
		],
		[
			'a body with a "yes" line and a "no" line',
			(input) =>
				(input.prs[0].body =
					'**Ready for auto-merge: yes.**\n**Ready for auto-merge: no.** A person must review this PR before the merge.'),
			'the body of PR #48572 does not tell that it is ready for auto-merge',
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
			'the last push to base-image-refresh/daily did not write the head of PR #48572',
		],
	];

	for (const [name, change, reason] of skips) {
		it(`skips ${name}`, () => {
			const input = ready();
			change(input);
			assert.deepEqual(decide(input), { number: null, sha: null, reason });
		});
	}
});

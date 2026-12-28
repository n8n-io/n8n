import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { setOctokit } from '../github-helpers.mjs';
import { COMMENT_MARKER, commentedCommit, main } from './comment-visual.mjs';
import { RESULT_FILE } from './compare-visual.mjs';

const REPO = 'n8n-io/n8n';
const PR_NUMBER = 7;
const HEAD_SHA = 'abc1234'.padEnd(40, '0');
const GITHUB_COMMENT_LIMIT = 65_536;
const BUTTON = 'components/N8nButton/Button.stories.ts';
const TOOLING_FILE = 'packages/frontend/@n8n/storybook/vitest.visual.config.ts';

const shot = (overrides = {}) => ({
	file: BUTTON,
	name: 'core-button-default-hover-light',
	story: 'Default',
	state: 'hover',
	theme: 'light',
	difference: '12 pixels (ratio 0.01)',
	...overrides,
});
const resultOf = (overrides = {}) => ({
	changed: [],
	new: [],
	errors: [],
	baseReportFound: true,
	toolingChanges: [],
	...overrides,
});

/** An Octokit client that keeps the comments of one PR in memory. */
function fakeOctokit(comments, { failWrites = false, headSha = HEAD_SHA } = {}) {
	const write = (apply) => async (params) => {
		if (failWrites) throw new Error('Resource not accessible by integration');
		return { data: apply(params) };
	};
	return {
		paginate: async () => comments,
		rest: {
			pulls: { get: async () => ({ data: { head: { sha: headSha } } }) },
			issues: {
				listComments: () => {},
				createComment: write(({ issue_number, body }) => {
					assert.equal(issue_number, PR_NUMBER);
					comments.push({ id: comments.length + 1, body, user: { login: 'github-actions[bot]' } });
					return comments.at(-1);
				}),
				getComment: async ({ comment_id }) => ({
					data: comments.find((comment) => comment.id === comment_id),
				}),
				deleteComment: write(({ comment_id }) => {
					comments.splice(
						comments.findIndex((comment) => comment.id === comment_id),
						1,
					);
				}),
				updateComment: write(({ comment_id, body }) => {
					comments.find((comment) => comment.id === comment_id).body = body;
				}),
			},
		},
	};
}

describe('comment-visual', () => {
	const savedEnv = { ...process.env };
	let dir;
	let comments;

	/** Runs the script as the job does, with the files and the environment it reads. */
	async function commentOn(
		result,
		{ headRepo = REPO, octokit = fakeOctokit(comments), env = {} } = {},
	) {
		writeFileSync(
			path.join(dir, 'event.json'),
			JSON.stringify({
				pull_request: {
					number: PR_NUMBER,
					head: { sha: HEAD_SHA, repo: headRepo && { full_name: headRepo } },
				},
			}),
		);
		writeFileSync(path.join(dir, RESULT_FILE), JSON.stringify(result));
		Object.assign(process.env, {
			GITHUB_EVENT_PATH: path.join(dir, 'event.json'),
			GITHUB_STEP_SUMMARY: path.join(dir, 'summary.md'),
			GITHUB_REPOSITORY: REPO,
			GITHUB_SERVER_URL: 'https://github.com',
			GITHUB_RUN_ID: '42',
			RESULT_DIR: dir,
			ARTIFACT_ID: '99',
			REPORT_ID: '100',
			VISUAL_CHANGED: String(result.changed.length),
			VISUAL_NEW: String(result.new.length),
			VISUAL_ERRORS: String(result.errors.length),
			COMMENT_OUTDATED: 'false',
			...env,
		});
		setOctokit(octokit);
		await main();
	}

	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), 'visual-comment-'));
		comments = [];
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
		process.env = { ...savedEnv };
		setOctokit(null);
	});

	it('lists what changed, with the links and the way to approve', async () => {
		await commentOn(
			resultOf({
				changed: [shot(), shot({ name: 'core-button-default-dark', state: '', theme: 'dark' })],
				new: [shot({ name: 'core-button-tiny-light', story: 'Tiny', state: '', difference: '' })],
			}),
		);
		assert.equal(comments.length, 1);
		const { body } = comments[0];
		assert.ok(body.startsWith(COMMENT_MARKER));
		assert.match(body, /## Visual tests: 2 changed, 1 new, 0 errors/);
		assert.match(body, /\*\*`Button`\*\* in `components\/N8nButton\/Button\.stories\.ts`/);
		assert.match(
			body,
			/\| \[`Default`\]\(\S+\/artifacts\/100#1\) \| `hover` \| `light` \| `12 pixels \(ratio 0\.01\)` \|/,
		);
		assert.match(body, /\| \[`Default`\]\(\S+\/artifacts\/100#2\) \| at rest \| `dark` \|/);
		assert.match(body, /\| \[`Tiny`\]\(\S+\/artifacts\/100#3\) \| at rest \| `light` \|\n/);
		assert.match(body, /\(https:\/\/github\.com\/n8n-io\/n8n\/actions\/runs\/42\)/);
		assert.match(body, /\(https:\/\/github\.com\/n8n-io\/n8n\/actions\/runs\/42\/artifacts\/99\)/);
		assert.match(body, /`base\.png`.*`head\.png`.*`diff\.png`/);
		assert.match(body, /write access.*`visual:approved`.*after the last push/);
		assert.doesNotMatch(body, /cannot approve errors/);
	});

	it('lists the stories without links when the report is missing', async () => {
		await commentOn(resultOf({ changed: [shot()] }), { env: { REPORT_ID: '' } });
		assert.match(comments[0].body, /\| `Default` \| `hover` \|/);
		assert.doesNotMatch(comments[0].body, /report/);
	});

	it('groups the screenshots of one story file under one heading', async () => {
		const other = 'v2/components/Tag/Tag.stories.ts';
		await commentOn(resultOf({ changed: [shot(), shot(), shot({ file: other })] }));
		assert.equal(comments[0].body.match(/\*\*`Button`\*\*/g).length, 1);
		assert.equal(comments[0].body.match(/\*\*`Tag`\*\*/g).length, 1);
	});

	it('lists errors, and does not offer to approve them', async () => {
		await commentOn(resultOf({ errors: ['Default: Error: locator not found'] }));
		const { body } = comments[0];
		assert.match(body, /0 changed, 0 new, 1 error\n/);
		assert.match(body, /- `Default: Error: locator not found`/);
		assert.match(body, /cannot approve errors/);
		assert.doesNotMatch(body, /To approve/);
	});

	it('repeats the warnings of the job summary', async () => {
		await commentOn(
			resultOf({ new: [shot()], baseReportFound: false, toolingChanges: [TOOLING_FILE] }),
		);
		assert.match(comments[0].body, /Base render failed: rerun before you approve/);
		assert.ok(comments[0].body.includes(`changes the visual test tooling: \`${TOOLING_FILE}\``));
	});

	it('edits its own comment on a later run', async () => {
		comments.push({ id: 1, body: '<!-- visual-approval-label -->\nThe label was removed.' });
		await commentOn(resultOf({ changed: [shot()] }));
		await commentOn(resultOf({ changed: [shot(), shot({ theme: 'dark' })] }));
		assert.equal(comments.length, 2);
		assert.match(comments[0].body, /The label was removed/);
		assert.match(comments[1].body, /2 changed/);
	});

	it('deletes its comment when the differences are gone', async () => {
		await commentOn(resultOf({ changed: [shot()] }));
		await commentOn(resultOf());
		assert.deepEqual(comments, []);
	});

	it('deletes its comment when CI skips the visual check of a revert', async () => {
		await commentOn(resultOf({ changed: [shot()] }));
		await commentOn(resultOf(), {
			env: { VISUAL_CHANGED: '', VISUAL_NEW: '', VISUAL_ERRORS: '', COMMENT_OUTDATED: 'true' },
		});
		assert.deepEqual(comments, []);
	});

	it('never deletes a comment of a person who copied the marker', async () => {
		comments.push({ id: 1, body: COMMENT_MARKER, user: { login: 'someone' } });
		await commentOn(resultOf());
		assert.equal(comments.length, 1);
	});

	it('names the commit in the comment, for the next run to find', async () => {
		await commentOn(resultOf({ changed: [shot()] }));
		assert.equal(commentedCommit(comments[0].body), HEAD_SHA);
	});

	it('posts nothing on a PR that never had a difference', async () => {
		await commentOn(resultOf());
		assert.deepEqual(comments, []);
	});

	it('keeps the newer result when someone re-runs an older commit', async () => {
		await commentOn(resultOf({ changed: [shot()] }));
		const newest = comments[0].body;
		for (const result of [resultOf(), resultOf({ new: [shot()] })]) {
			await commentOn(result, { octokit: fakeOctokit(comments, { headSha: 'def5678' }) });
		}
		assert.deepEqual(
			comments.map(({ body }) => body),
			[newest],
		);
	});

	it('writes no comment for a fork PR, and says where the result is', async () => {
		for (const headRepo of ['someone/n8n', null]) {
			await commentOn(resultOf({ changed: [shot()] }), {
				headRepo,
				octokit: fakeOctokit(comments, { failWrites: true }),
			});
		}
		assert.deepEqual(comments, []);
		assert.match(readFileSync(path.join(dir, 'summary.md'), 'utf8'), /fork PR.*job summary/);
	});

	it('keeps 1,700 screenshots inside the comment limit and counts the rest', async () => {
		const changed = Array.from({ length: 1700 }, (_, index) =>
			shot({
				file: `components/C${index % 100}/C${index % 100}.stories.ts`,
				story: `shot-${index}`,
			}),
		).sort((a, b) => a.file.localeCompare(b.file));
		const errors = Array.from({ length: 1700 }, (_, index) => `${index} ${'x'.repeat(500)}`);
		await commentOn(resultOf({ changed, new: changed, errors }));
		const { body } = comments[0];
		assert.ok(body.length < GITHUB_COMMENT_LIMIT, `${body.length} characters`);
		assert.match(body, /1700 changed, 1700 new, 1700 errors/);
		assert.equal(body.match(/<details>/g).length, body.match(/<\/details>/g).length);

		const changedSection = body.slice(body.indexOf('### Changed'), body.indexOf('### New'));
		const listed = changedSection.match(/`shot-\d+`/g).length;
		const left = Number(/and (\d+) more/.exec(changedSection)[1]);
		assert.ok(listed > 0);
		assert.equal(listed + left, changed.length);
	});

	it('gives a long list the room that the short lists leave', async () => {
		const changed = Array.from({ length: 300 }, () => shot());
		await commentOn(resultOf({ changed, new: [shot()], errors: ['Default: boom'] }));
		assert.doesNotMatch(comments[0].body, /more\. The job summary/);

		// Fewer items, but more text.
		const longRows = Array.from({ length: 120 }, () => shot({ story: 'x'.repeat(100) }));
		const shortRows = Array.from({ length: 121 }, () => shot({ story: 'x' }));
		await commentOn(resultOf({ changed: longRows, new: shortRows }));
		assert.doesNotMatch(comments[0].body, /more\. The job summary/);
	});

	it('keeps text from the PR inside code spans', async () => {
		const hostile =
			'a` | <img src=x> @n8n-io/qa-dx [x](http://evil.test) \n\n# Title </details> \u001b[31mcrimson \u202e#98765';
		await commentOn(
			resultOf({
				changed: [
					shot({ file: hostile, name: hostile, story: hostile, state: hostile, theme: hostile }),
					shot({ difference: hostile }),
				],
				errors: [hostile],
				toolingChanges: [hostile],
			}),
		);
		const { body } = comments[0];
		// What GitHub reads as Markdown: everything outside the code spans.
		const markdown = body.replace(/`[^`\n]*`/g, '');
		assert.doesNotMatch(markdown, /img|@n8n|evil|Title|<\/details>|crimson|#98765/);
		assert.doesNotMatch(markdown, /`/);
		assert.doesNotMatch(body, /[\u001b\u202e]/);
		const row = body.split('\n').find((line) => line.startsWith('| [`a'));
		assert.equal(row.split('|').length, 6);
		assert.doesNotMatch(body, /changes the visual test tooling/);
	});
});

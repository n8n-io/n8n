import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { setOctokit } from '../github-helpers.mjs';
import { COMMENT_MARKER } from './comment-visual.mjs';
import { main } from './find-outdated-comment.mjs';

const GREEN = 'a'.repeat(40);
const COMMENTED = 'b'.repeat(40);
const VISUAL_COMMENT = `${COMMENT_MARKER}\n## Visual tests: 1 changed\n\nCommit ${COMMENTED}, compared`;

describe('find-outdated-comment', () => {
	const savedEnv = { ...process.env };
	let dir;

	/** `status` is what GitHub says about the commented commit, seen from the green commit. */
	async function find({ body, green = '', status }) {
		process.env.LAST_GREEN_COMMIT = green;
		setOctokit({
			paginate: async () => (body ? [{ id: 1, body }] : []),
			rest: {
				issues: { listComments: () => {} },
				repos: {
					compareCommitsWithBasehead: async ({ basehead }) => {
						assert.equal(basehead, `${GREEN}...${COMMENTED}`);
						return { data: { status } };
					},
				},
			},
		});
		return await main();
	}

	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), 'visual-outdated-'));
		const eventFile = path.join(dir, 'event.json');
		writeFileSync(eventFile, JSON.stringify({ pull_request: { number: 7 } }));
		Object.assign(process.env, {
			GITHUB_EVENT_PATH: eventFile,
			GITHUB_REPOSITORY: 'n8n-io/n8n',
		});
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
		process.env = { ...savedEnv };
		setOctokit(null);
	});

	it('finds nothing on a PR with no visual comment', async () => {
		assert.equal(await find({ body: undefined }), 'false');
	});

	it('finds a comment on a change that the PR no longer has', async () => {
		assert.equal(await find({ body: VISUAL_COMMENT }), 'true');
	});

	it('finds a comment on a commit after the last green commit', async () => {
		assert.equal(await find({ body: VISUAL_COMMENT, green: GREEN, status: 'ahead' }), 'true');
		assert.equal(await find({ body: VISUAL_COMMENT, green: GREEN, status: 'diverged' }), 'true');
	});

	it('keeps a comment that the last green commit includes, for example an approved one', async () => {
		assert.equal(await find({ body: VISUAL_COMMENT, green: GREEN, status: 'behind' }), 'false');
		assert.equal(await find({ body: VISUAL_COMMENT, green: GREEN, status: 'identical' }), 'false');
	});
});

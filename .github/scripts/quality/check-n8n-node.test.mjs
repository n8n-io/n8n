import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';

import { setOctokit } from '../github-helpers.mjs';
import { BOT_MARKER, main, OVERRIDE_COMMAND } from './check-n8n-node.mjs';

/**
 * Run with:
 * node --test .github/scripts/quality/check-n8n-node.test.mjs
 */

const ORIGINAL_ENV = { ...process.env };
const CLEAN_REPORT = { errors: [], breaks: [], outOfDate: false, added: [], removed: [] };
const BREAK = 'workflow:get: the field "name" is removed.';
const BOT_COMMENT = { id: 7, body: `${BOT_MARKER}\nold problems` };
const MAINTAINER_OVERRIDE = { id: 8, body: OVERRIDE_COMMAND, user: { login: 'maintainer' } };

let dir;

function given({ report, comments = [], permissions = {}, headRepo = 'n8n-io/n8n' }) {
	dir = mkdtempSync(path.join(tmpdir(), 'check-n8n-node-'));
	const reportFile = path.join(dir, 'report.json');
	const eventFile = path.join(dir, 'event.json');
	if (report) {
		writeFileSync(reportFile, JSON.stringify({ ...CLEAN_REPORT, ...report }));
	}
	writeFileSync(
		eventFile,
		JSON.stringify({ pull_request: { number: 42, head: { repo: { full_name: headRepo } } } }),
	);
	process.env.N8N_NODE_REPORT = reportFile;
	process.env.GITHUB_EVENT_PATH = eventFile;
	process.env.GITHUB_REPOSITORY = 'n8n-io/n8n';

	const issues = {
		listComments: {},
		createComment: mock.fn(async () => ({ data: { id: 1 } })),
		updateComment: mock.fn(async () => {}),
		deleteComment: mock.fn(async () => {}),
	};
	setOctokit({
		paginate: async () => comments,
		rest: {
			issues,
			repos: {
				getCollaboratorPermissionLevel: async ({ username }) => {
					if (!(username in permissions)) {
						throw Object.assign(new Error('Not Found'), { status: 404 });
					}
					return { data: { permission: permissions[username] } };
				},
			},
		},
	});
	return issues;
}

const postedBody = (issues) => issues.createComment.mock.calls[0].arguments[0].body;
const writes = (issues) =>
	issues.createComment.mock.callCount() +
	issues.updateComment.mock.callCount() +
	issues.deleteComment.mock.callCount();

describe('check-n8n-node', () => {
	afterEach(() => {
		setOctokit(null);
		process.env = { ...ORIGINAL_ENV };
		rmSync(dir, { recursive: true, force: true });
	});

	it('posts a marked comment with the new operations and fails when the node is out of date', async () => {
		const issues = given({ report: { outOfDate: true, added: ['workflow:archive'] } });

		await assert.rejects(main(), /The n8n node is out of date/);
		assert.ok(postedBody(issues).startsWith(BOT_MARKER));
		assert.match(postedBody(issues), /workflow:archive/);
	});

	it('fails on an out-of-date node even with a valid override comment', async () => {
		given({
			report: { outOfDate: true, breaks: [BREAK] },
			comments: [MAINTAINER_OVERRIDE],
			permissions: { maintainer: 'write' },
		});

		await assert.rejects(main(), /The n8n node is out of date/);
	});

	it('posts a comment with the breaking changes and the override command and fails without an override', async () => {
		const issues = given({ report: { breaks: [BREAK] } });

		await assert.rejects(main(), /This PR breaks saved workflows of the n8n node/);
		assert.ok(postedBody(issues).includes(BREAK));
		assert.ok(postedBody(issues).includes(OVERRIDE_COMMAND));
	});

	it('passes and deletes its comment when a user with write access overrides the breaking changes', async () => {
		const issues = given({
			report: { breaks: [BREAK] },
			comments: [BOT_COMMENT, MAINTAINER_OVERRIDE],
			permissions: { maintainer: 'write' },
		});

		await main();
		assert.deepEqual(
			issues.deleteComment.mock.calls.map((call) => call.arguments[0].comment_id),
			[BOT_COMMENT.id],
		);
	});

	it('passes when a write user overrides after a user whose permission lookup returns 404', async () => {
		given({
			report: { breaks: [BREAK] },
			comments: [{ body: OVERRIDE_COMMAND, user: { login: 'unknown' } }, MAINTAINER_OVERRIDE],
			permissions: { maintainer: 'write' },
		});

		await main();
	});

	it('fails when the override command comes from a user without write access', async () => {
		given({
			report: { breaks: [BREAK] },
			comments: [{ body: OVERRIDE_COMMAND, user: { login: 'contributor' } }],
			permissions: { contributor: 'triage' },
		});

		await assert.rejects(main(), /This PR breaks saved workflows of the n8n node/);
	});

	it('passes and deletes its comment when the check finds no problems', async () => {
		const issues = given({ report: {}, comments: [BOT_COMMENT] });

		await main();
		assert.deepEqual(
			issues.deleteComment.mock.calls.map((call) => call.arguments[0].comment_id),
			[BOT_COMMENT.id],
		);
	});

	it('writes no comment on a PR from a fork and fails on its problems', async () => {
		const issues = given({ report: { breaks: [BREAK] }, headRepo: 'contributor/n8n' });

		await assert.rejects(main(), /This PR breaks saved workflows of the n8n node/);
		assert.equal(writes(issues), 0);
	});

	it('fails and keeps its comment when the node cannot be generated', async () => {
		const issues = given({ report: { errors: ['a spec error'] }, comments: [BOT_COMMENT] });

		await assert.rejects(main(), /The n8n node cannot be generated/);
		assert.equal(writes(issues), 0);
	});

	it('fails when the check wrote no report', async () => {
		given({});

		await assert.rejects(main(), /wrote no report/);
	});
});

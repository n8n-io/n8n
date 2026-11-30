import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	NODE_CLI_DIR,
	createGit,
	findReleaseCommit,
	formatPrList,
	listNodeCliPrs,
	parseCommits,
} from './list-node-cli-prs.mjs';

/**
 * Fake git. `versions` maps a commit SHA to the CLI version in its package.json.
 * `matches` is the `-G` result. `log` is the range log.
 */
function fakeGit({ versions, matches, log = '' }) {
	return (args) => {
		if (args[0] === 'show') {
			const sha = args[1].split(':')[0];
			return JSON.stringify({ name: '@n8n/node-cli', version: versions[sha] });
		}
		if (args.includes('-G')) {
			const version = args[args.indexOf('-G') + 1].match(/"version": "(.+)"/)[1];
			return (matches[version.replaceAll('\\.', '.')] ?? []).join('\n');
		}
		if (args.includes(NODE_CLI_DIR)) return log;
		throw new Error(`Unexpected git call: ${args.join(' ')}`);
	};
}

describe('findReleaseCommit', () => {
	it('should return the commit that sets the version, not the one that removes it', () => {
		const git = fakeGit({
			versions: { next: '0.58.8', own: '0.58.7' },
			matches: { '0.58.7': ['next', 'own'] },
		});
		assert.equal(findReleaseCommit('0.58.7', git), 'own');
	});

	it('should return null when no commit sets the version', () => {
		const git = fakeGit({ versions: {}, matches: {} });
		assert.equal(findReleaseCommit('9.9.9', git), null);
	});

	it('should reject a value that is not a version', () => {
		assert.throws(() => findReleaseCommit('0.58.7 --all', () => ''), /Not a version/);
		assert.throws(() => findReleaseCommit('', () => ''), /Not a version/);
	});
});

describe('parseCommits', () => {
	it('should read the PR number and drop release commits', () => {
		const log = [
			'aaa\tfeat: Add a template (#101)',
			'bbb\t:rocket: Release 2.49.9 (#45668)',
			'ccc\tchore: Direct push',
		].join('\n');

		assert.deepEqual(parseCommits(log), [
			{ sha: 'aaa', subject: 'feat: Add a template (#101)', pr: 101 },
			{ sha: 'ccc', subject: 'chore: Direct push', pr: null },
		]);
	});

	it('should return an empty list for an empty log', () => {
		assert.deepEqual(parseCommits(''), []);
	});
});

describe('formatPrList', () => {
	it('should render one bullet for each commit with a qualified reference', () => {
		const markdown = formatPrList([
			{ sha: 'aaa', subject: 'feat: Add a template (#101)', pr: 101 },
			{ sha: 'ccc111', subject: 'chore: Direct push', pr: null },
		]);

		assert.equal(
			markdown,
			['- `feat: Add a template` n8n-io/n8n#101', '- `chore: Direct push` n8n-io/n8n@ccc111'].join(
				'\n',
			),
		);
	});

	it('should keep a mention inside the code span', () => {
		const markdown = formatPrList([{ sha: 'a', subject: 'fix: Ping @someone (#1)', pr: 1 }]);
		assert.equal(markdown, '- `fix: Ping @someone` n8n-io/n8n#1');
	});

	it('should replace backticks so the code span does not end early', () => {
		const markdown = formatPrList([{ sha: 'a', subject: 'fix: Quote `x` (#1)', pr: 1 }]);
		assert.equal(markdown, "- `fix: Quote 'x'` n8n-io/n8n#1");
	});
});

describe('listNodeCliPrs', () => {
	const versions = { old: '0.58.7', next: '0.58.8', new: '0.58.9' };
	const matches = { '0.58.7': ['next', 'old'], '0.58.9': ['new'] };

	it('should return a section with a heading and the list', () => {
		const git = fakeGit({
			versions,
			matches,
			log: ['new\t:rocket: Release 2.49.9 (#3)', 'abc\tfix: Change the CLI (#2)'].join('\n'),
		});

		assert.equal(
			listNodeCliPrs({ from: '0.58.7', to: '0.58.9', git }),
			'### n8n PRs that changed `@n8n/node-cli` since `0.58.7`\n\n- `fix: Change the CLI` n8n-io/n8n#2',
		);
	});

	it('should return an empty string when only release commits changed the CLI', () => {
		const git = fakeGit({ versions, matches, log: 'new\t:rocket: Release 2.49.9 (#3)' });
		assert.equal(listNodeCliPrs({ from: '0.58.7', to: '0.58.9', git }), '');
	});

	it('should throw when a version has no release commit', () => {
		const git = fakeGit({ versions, matches });
		assert.throws(
			() => listNodeCliPrs({ from: '0.1.0', to: '0.58.9', git }),
			/No release commit for @n8n\/node-cli@0\.1\.0/,
		);
	});
});

describe('listNodeCliPrs with a git repository', () => {
	/** @type {string} */
	let repo;
	/** @type {(args: string[]) => string} */
	let git;
	/** @type {string} */
	let directPushSha;

	// Ignore the git config of the machine, for example commit signing.
	const env = {
		...process.env,
		GIT_CONFIG_GLOBAL: '/dev/null',
		GIT_CONFIG_NOSYSTEM: '1',
		GIT_AUTHOR_NAME: 'Test',
		GIT_AUTHOR_EMAIL: 'test@example.com',
		GIT_COMMITTER_NAME: 'Test',
		GIT_COMMITTER_EMAIL: 'test@example.com',
	};

	/** Writes `files` and commits them with `subject`. */
	const commit = (subject, files) => {
		for (const [rel, content] of Object.entries(files)) {
			const file = path.join(repo, rel);
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, content);
		}
		git(['add', '--all']);
		git(['commit', '--quiet', '--message', subject]);
		return git(['rev-parse', 'HEAD']);
	};

	const packageJson = (version) =>
		`${JSON.stringify({ name: '@n8n/node-cli', version }, null, '\t')}\n`;

	before(() => {
		repo = fs.mkdtempSync(path.join(os.tmpdir(), 'list-node-cli-prs-'));
		git = createGit({ cwd: repo, env });
		git(['init', '--quiet']);

		commit(':rocket: Release 1.0.0 (#1)', {
			[`${NODE_CLI_DIR}/package.json`]: packageJson('0.1.0'),
			[`${NODE_CLI_DIR}/src/a.ts`]: 'a\n',
		});
		git(['tag', 'n8n@1.0.0']);
		commit('feat: Add a template (#10)', { [`${NODE_CLI_DIR}/src/a.ts`]: 'a2\n' });
		commit('fix: Change another package (#11)', { 'packages/other/x.ts': 'x\n' });
		directPushSha = commit('chore: Direct push', { [`${NODE_CLI_DIR}/src/b.ts`]: 'b\n' });
		commit(':rocket: Release 1.0.1 (#12)', {
			[`${NODE_CLI_DIR}/package.json`]: packageJson('0.1.1'),
		});
		git(['tag', 'n8n@1.0.1']);
	});

	after(() => {
		fs.rmSync(repo, { recursive: true, force: true });
	});

	it('should list the CLI commits between the two release tags', () => {
		assert.equal(
			listNodeCliPrs({ from: '0.1.0', to: '0.1.1', git }),
			[
				'### n8n PRs that changed `@n8n/node-cli` since `0.1.0`',
				'',
				`- \`chore: Direct push\` n8n-io/n8n@${directPushSha}`,
				'- `feat: Add a template` n8n-io/n8n#10',
			].join('\n'),
		);
	});

	it('should return an empty string when both versions are the same', () => {
		assert.equal(listNodeCliPrs({ from: '0.1.1', to: '0.1.1', git }), '');
	});

	it('should throw when no tagged commit sets the version', () => {
		assert.throws(
			() => listNodeCliPrs({ from: '0.0.9', to: '0.1.1', git }),
			/No release commit for @n8n\/node-cli@0\.0\.9/,
		);
	});
});

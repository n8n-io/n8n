import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { readN8nCommit } from '../n8n-commit';

function git(cwd: string, ...args: string[]): string {
	return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function createRepo(dir: string): string {
	mkdirSync(dir);
	git(dir, 'init', '--quiet');
	git(
		dir,
		...['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false'],
		...['commit', '--quiet', '--no-verify', '--allow-empty', '-m', dir],
	);
	return git(dir, 'rev-parse', 'HEAD');
}

describe('readN8nCommit', () => {
	let root: string;
	let checkout: string;
	let commit: string;
	let otherRepo: string;

	beforeAll(() => {
		root = mkdtempSync(path.join(tmpdir(), 'n8n-commit-'));
		checkout = path.join(root, 'n8n');
		otherRepo = path.join(root, 'other');
		commit = createRepo(checkout);
		createRepo(otherRepo);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	afterAll(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it('gives the commit of the checkout when the environment points at another repository', () => {
		vi.stubEnv('GITHUB_SHA', 'b'.repeat(40));
		vi.stubEnv('LANGSMITH_REVISION_ID', 'c'.repeat(40));
		vi.stubEnv('GIT_DIR', path.join(otherRepo, '.git'));

		expect(readN8nCommit(checkout)).toBe(commit);
	});

	it('gives the commit of a checkout that another user owns', () => {
		// CI machines can have `safe.directory = *`, which turns the ownership check off.
		vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
		vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
		// The assertion reads the English message of Git.
		vi.stubEnv('LC_ALL', 'C');
		// Git's own switch for its ownership check: a plain `git rev-parse` fails with it.
		vi.stubEnv('GIT_TEST_ASSUME_DIFFERENT_OWNER', '1');
		expect(() =>
			execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, stdio: 'pipe' }),
		).toThrow(/dubious ownership/);

		expect(readN8nCommit(checkout)).toBe(commit);
	});

	it('gives null for a folder that is only inside another repository', () => {
		const copy = path.join(otherRepo, 'n8n-copy');
		mkdirSync(copy);

		expect(readN8nCommit(copy)).toBeNull();
	});

	it('gives null when git is not installed', () => {
		vi.stubEnv('PATH', path.join(root, 'no-binaries'));

		expect(readN8nCommit(checkout)).toBeNull();
	});
});

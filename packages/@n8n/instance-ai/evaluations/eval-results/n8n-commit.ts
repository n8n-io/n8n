import { execFileSync } from 'node:child_process';
import path from 'node:path';

const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/;

/**
 * The commit that is checked out in `checkoutDir`, or null when git cannot tell.
 *
 * The CI variables (`GITHUB_SHA`, `LANGSMITH_REVISION_ID`) are not used: when another
 * repository's workflow runs this harness, they name a commit of that repository.
 *
 * `--git-dir` stops git from using the repository of a parent folder. It also lets git
 * read a checkout that another user owns, as in the LangTracer dispatcher image.
 */
export function readN8nCommit(checkoutDir: string): string | null {
	try {
		const sha = execFileSync(
			'git',
			['--git-dir', path.join(checkoutDir, '.git'), 'rev-parse', '--verify', 'HEAD'],
			{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 },
		).trim();
		return FULL_COMMIT_SHA.test(sha) ? sha : null;
	} catch {
		return null;
	}
}

/** Read when the harness loads: a run can take hours, and the checkout can move before it ends. */
export const N8N_COMMIT = readN8nCommit(path.resolve(__dirname, '..', '..', '..', '..', '..'));

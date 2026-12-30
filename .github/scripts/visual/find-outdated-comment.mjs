/**
 * Finds a `Visual tests` comment that describes a change the PR no longer has.
 *
 * CI skips the visual tests of a push that changes no visual input since the last
 * green commit, or since the base branch when no commit is green. After a revert,
 * the comment then still lists the reverted differences. It stays correct when the
 * green commit already includes the commit that it describes.
 *
 * Env: LAST_GREEN_COMMIT, empty when CI compared with the base branch.
 * Returns `true` or `false`.
 */
import {
	findCommentByMarker,
	getEventFromGithubEventPath,
	initGithub,
} from '../github-helpers.mjs';
import { COMMENT_MARKER, commentedCommit } from './comment-visual.mjs';

export async function main() {
	const { pull_request: pr } = getEventFromGithubEventPath();
	const comment = await findCommentByMarker(pr.number, COMMENT_MARKER);
	if (!comment) return 'false';
	const lastGreen = process.env.LAST_GREEN_COMMIT;
	if (!lastGreen) return 'true';

	const { octokit, owner, repo } = initGithub();
	const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
		owner,
		repo,
		basehead: `${lastGreen}...${commentedCommit(comment.body)}`,
	});
	return String(data.status === 'ahead' || data.status === 'diverged');
}

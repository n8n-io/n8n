/**
 * Computes the key of the stored `master` visual baseline for one commit.
 *
 * The key is a SHA-256 over the Git object IDs of the visual inputs at that
 * commit. It reads only Git objects, so it needs no install and ignores the
 * working tree. Commits with the same inputs share one baseline.
 */
import { createHash } from 'node:crypto';

import { sh, trySh } from '../github-helpers.mjs';

/**
 * Everything that can change a screenshot. Keep it equal to the `paths:` of
 * `test-visual-baseline.yml` and the `visual` filter of `ci-pull-requests.yml`.
 * `visual-inputs-hash.test.mjs` fails when they differ.
 */
export const VISUAL_INPUTS = [
	'packages/frontend/@n8n/design-system',
	'packages/frontend/@n8n/storybook',
	'packages/@n8n/utils/src',
	'packages/frontend/@n8n/composables/src',
	'packages/frontend/@n8n/frontend-utils/src',
	'packages/frontend/@n8n/i18n/src',
	'packages/frontend/@n8n/stores/src',
	'packages/frontend/@n8n/chat/src',
	'pnpm-lock.yaml',
	'pnpm-workspace.yaml',
];

/** Bump when the baseline format changes, so old artifacts stop matching. */
export const BASELINE_KEY_PREFIX = 'visual-baseline-v1-';

/**
 * @param {string} commit
 * @param {string} [cwd]
 */
export function visualInputsKey(commit, cwd) {
	// Fail when the commit is missing. A missing input path only gives an empty ID.
	sh('git', ['rev-parse', '--verify', `${commit}^{commit}`], { cwd });
	const hash = createHash('sha256');
	for (const input of VISUAL_INPUTS) {
		const { out } = trySh('git', ['rev-parse', '--verify', '--quiet', `${commit}:${input}`], {
			cwd,
		});
		hash.update(`${input}\0${out}\n`);
	}
	return `${BASELINE_KEY_PREFIX}${hash.digest('hex')}`;
}

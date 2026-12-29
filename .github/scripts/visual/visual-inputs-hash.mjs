/**
 * Computes the key of the stored `master` visual baseline for one commit.
 *
 * The key covers the native rendering environment and the Git object IDs of
 * the visual inputs, including the lockfile that pins Playwright's Chromium.
 */
import { createHash } from 'node:crypto';

import { sh, trySh } from '../github-helpers.mjs';

/**
 * Everything that can change a screenshot. Keep it equal to the `paths:` of
 * `test-visual-baseline.yml` and to the package paths of the `visual` filter in
 * `.github/ci-filters/pull-requests.yml`. `visual-inputs-hash.test.mjs` fails
 * when they differ.
 */
export const VISUAL_INPUTS = [
	'packages/frontend/@n8n/design-system',
	'packages/frontend/@n8n/storybook',
	'packages/@n8n/utils/src',
	'packages/frontend/@n8n/composables/src',
	'packages/frontend/@n8n/frontend-utils/src',
	'pnpm-lock.yaml',
	'pnpm-workspace.yaml',
];

/** Bump when the baseline format changes, so old artifacts stop matching. */
export const BASELINE_KEY_PREFIX = 'visual-baseline-v2-';

/**
 * @param {string} commit
 * @param {string} [cwd]
 * @param {string} [environment]
 */
export function visualInputsKey(commit, cwd, environment = '') {
	// Fail when the commit is missing. A missing input path only gives an empty ID.
	sh('git', ['rev-parse', '--verify', `${commit}^{commit}`], { cwd });
	const hash = createHash('sha256').update(environment).update('\0');
	for (const input of VISUAL_INPUTS) {
		const { out } = trySh('git', ['rev-parse', '--verify', '--quiet', `${commit}:${input}`], {
			cwd,
		});
		hash.update(`${input}\0${out}\n`);
	}
	return `${BASELINE_KEY_PREFIX}${hash.digest('hex')}`;
}

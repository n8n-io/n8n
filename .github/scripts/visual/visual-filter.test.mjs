import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { evaluatePolicy, parsePolicyConfig } from '@n8n/github-actions/ci-filter';

describe('visual filter', () => {
	const policy = parsePolicyConfig(
		readFileSync(new URL('../../ci-filters/pull-requests.yml', import.meta.url), 'utf8'),
	);
	const runsVisual = (file, context = {}) =>
		evaluatePolicy(policy, [file], {
			eventName: 'pull_request',
			repository: 'n8n-io/n8n',
			...context,
		}).results.visual;

	it('skips a PR that changes only en.json', () => {
		assert.equal(runsVisual('packages/frontend/@n8n/i18n/src/locales/en.json'), false);
	});

	it('runs for a change to a script that the job imports, or to its caller', () => {
		assert.equal(runsVisual('.github/scripts/github-helpers.mjs'), true);
		assert.equal(runsVisual('.github/workflows/ci-pull-requests.yml'), true);
	});

	it('runs for a design-system component, also on a fork PR', () => {
		const file = 'packages/frontend/@n8n/design-system/src/components/N8nButton/Button.vue';
		assert.equal(runsVisual(file), true);
		assert.equal(runsVisual(file, { isFork: true }), true);
	});

	it('skips the merge queue, where nobody can approve a visual change', () => {
		const file = 'packages/frontend/@n8n/design-system/src/components/N8nButton/Button.vue';
		assert.equal(runsVisual(file, { eventName: 'merge_group' }), false);
	});
});

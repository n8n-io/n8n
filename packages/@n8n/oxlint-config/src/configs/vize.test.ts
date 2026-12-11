import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { vizeConfig, vizeRules } from './vize.js';

describe('vizeConfig', () => {
	it('uses the incremental preset and keeps Vue 3 template rules enabled', () => {
		const config = vizeConfig();

		assert.equal(config.vue.linter.preset, 'incremental');
		assert.equal(config.vue.linter.rules['vue/require-v-for-key'], 'error');
		assert.equal(config.vue.linter.rules['vue/no-v-html'], 'error');
	});

	// COREEX-12: Vue 3 supports multiple root elements in <template>, so the shared Vize config must not enforce vue/no-multiple-template-root.
	it('does not enable vue/no-multiple-template-root', () => {
		const config = vizeConfig();
		const configRule = config.vue.linter.rules['vue/no-multiple-template-root'];
		const sharedRule = vizeRules['vue/no-multiple-template-root'];

		assert.ok(
			configRule === undefined || configRule === 'off',
			`Expected vue/no-multiple-template-root to be removed or off in vizeConfig(), got ${JSON.stringify(configRule)}`,
		);
		assert.ok(
			sharedRule === undefined || sharedRule === 'off',
			`Expected vue/no-multiple-template-root to be removed or off in vizeRules, got ${JSON.stringify(sharedRule)}`,
		);
	});
});

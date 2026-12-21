import { createVitestConfig } from '@n8n/vitest-config/frontend';
import type { Plugin } from 'vite';
import { configDefaults, mergeConfig } from 'vitest/config';

import viteConfig from './vite.config.mjs';

// This file is separate from `vite.config.mts`, because `@n8n/vitest-config` resolves to its
// `dist`. Only `test` always has that `dist`, because turbo builds the dependencies before `test`.
const nodeTests = [
	'**/*.node.{test,spec}.ts',
	'vite/*.test.ts',
	'src/experiments/*/{metadata,utils/*}.test.ts',
	'src/features/**/__tests__/*.api.test.ts',
];

// Vite adds a version query to dependencies even when it does not bundle them.
// Node treats that URL as a second module. Keep the original identity when a
// library (for example CodeMirror or Pinia) also imports it through Node.
const shareExternalModules: Plugin = {
	name: 'share-external-modules',
	enforce: 'pre',
	async resolveId(id, importer, options) {
		// Cached transforms use file URLs instead of bare package names.
		if (!/^[\w@]/.test(id) && !id.includes('/node_modules/')) return;
		const resolved = await this.resolve(id, importer, { ...options, skipSelf: true });
		if (!resolved || !resolved.id.includes('/node_modules/')) return resolved;
		return { ...resolved, id: resolved.id.replace(/\?v=[\da-f]+$/, '') };
	},
};

// Assign setup files in the projects. Vitest appends inherited setup files.
const config = createVitestConfig({
	setupFiles: [],
	projects: [
		{
			extends: true,
			test: {
				name: 'node',
				environment: 'node',
				include: nodeTests,
				setupFiles: ['@n8n/vitest-config/setup/frontend-unit'],
			},
		},
		{
			extends: true,
			plugins: [shareExternalModules],
			test: {
				name: 'dom',
				exclude: [...configDefaults.exclude, ...nodeTests],
				setupFiles: ['./src/__tests__/setup.ts'],
				deps: {
					optimizer: {
						client: {
							enabled: true,
							include: [
								'reka-ui',
								'@sentry/vue',
								'@testing-library/vue',
								'@testing-library/dom',
								'@testing-library/user-event',
							],
							exclude: ['pinia', '@pinia/testing', 'vue', '@vue/test-utils', 'vue-router'],
						},
					},
				},
			},
		},
	],
});

export default mergeConfig(viteConfig, config);

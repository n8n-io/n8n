import { createVitestConfig } from '@n8n/vitest-config/frontend';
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
			test: {
				name: 'dom',
				server: {
					deps: {
						// Vite adds a version query to imports when the optimizer is on.
						// Resolve these imports through Vite too, so Node does not load
						// a second instance of Pinia or CodeMirror without the query.
						inline: [
							'@pinia/testing',
							'fake-indexeddb',
							'ag-grid-community',
							'ag-grid-vue3',
							'@codemirror/',
							'@lezer/',
							'@replit/codemirror-indentation-markers',
						],
					},
				},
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

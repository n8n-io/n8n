import { backendConfig } from '@n8n/oxlint-config/backend';
import { defineConfig } from 'oxlint';

export default defineConfig({
	extends: [backendConfig],
	options: { typeAware: true },
	ignorePatterns: ['coverage/**', 'dist/**'],
	overrides: [
		{
			// The `./testing` entry serves tests only, so it may use test libraries.
			files: ['src/testing/**/*.ts'],
			jsPlugins: ['@n8n/oxlint-config/import-x-alias'],
			rules: {
				'import-x-alias/no-extraneous-dependencies': ['error', { devDependencies: true }],
			},
		},
	],
});

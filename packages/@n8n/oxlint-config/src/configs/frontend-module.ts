import { createRequire } from 'node:module';
import { defineConfig } from 'oxlint';
import { frontendConfig } from './frontend.js';

const require = createRequire(import.meta.url);
const localRulesPlugin = {
	name: 'n8n-local-rules',
	specifier: require.resolve('@n8n/eslint-config/plugin'),
};

/**
 * The boundary of a frontend feature module (`packages/modules/<name>/frontend`).
 *
 * The alias table and the tsconfig base stop an accidental import of the shell or of a sibling
 * module. A module that declares the sibling as a dependency gets past both. These patterns
 * stop that import too.
 *
 * A package config that sets `no-restricted-imports` again replaces these options, because an
 * override does not merge rule options. Spread this array into that block.
 */
export const frontendModuleBoundaryPatterns = [
	{
		regex: '^@/',
		message:
			'`@/` is the editor-ui shell. A module must not import the shell. Move the shared code to a platform package (for example `@n8n/stores` or `@n8n/composables`), or register a contribution in the module descriptor.',
	},
	{
		group: [
			'@n8n/frontend-module-*',
			'@n8n/frontend-module-*/**',
			'!@n8n/frontend-module-sdk',
			'!@n8n/frontend-module-sdk/**',
		],
		message:
			'A module must not import another module. Move the shared code to a platform package, or let the shell connect the two modules through `@n8n/frontend-module-sdk`.',
	},
];

/**
 * The frontend layer plus the module boundary. Each `packages/modules/<name>/frontend` package
 * extends this layer and not `frontendConfig`.
 */
export const frontendModuleConfig = defineConfig({
	extends: [frontendConfig],
	rules: {
		'no-restricted-imports': ['error', { patterns: frontendModuleBoundaryPatterns }],
	},
	overrides: [
		{
			// The frontend layer keeps this rule at `warn` for the test files and the Vue files of
			// editor-ui. A module has no import of an internal `/src/` path, so it stays at `error`.
			files: [
				'**/*.test.ts',
				'**/test/**/*.ts',
				'**/__tests__/**/*.ts',
				'**/*.stories.ts',
				'**/*.vue',
			],
			// An override that names a jsPlugin rule must re-declare the plugin.
			jsPlugins: [localRulesPlugin],
			rules: {
				'n8n-local-rules/no-internal-package-import': 'error',
			},
		},
		{
			// The descriptor. The shell imports it at boot, before it knows if the module is active.
			files: ['src/*.module.ts'],
			jsPlugins: [localRulesPlugin],
			rules: {
				'n8n-local-rules/no-eager-import-in-frontend-module-descriptor': 'error',
			},
		},
	],
});

export default frontendModuleConfig;

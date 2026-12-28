import { defineConfig } from 'oxlint';
import { frontendConfig, tournamentRootImport } from './frontend.js';

const howToFix =
	'Move the shared code to an L0 to L2 package, such as @n8n/stores or @n8n/composables, or use a contribution surface or a capability of @n8n/frontend-module-sdk. See packages/@n8n/module-cli/frontend-module-guide.md.';

/** The layer for the frontend module packages: `frontendConfig` plus the module import boundary. */
export const frontendModuleConfig = defineConfig({
	extends: [frontendConfig],
	rules: {
		'no-restricted-imports': [
			'error',
			{
				paths: [tournamentRootImport],
				patterns: [
					{
						group: ['@/**'],
						message: `A frontend module must not import the editor shell. ${howToFix}`,
					},
					{
						// Use a group here: Oxlint ignores a `regex` with a lookahead and reports no error.
						group: [
							'@n8n/frontend-module-*',
							'@n8n/frontend-module-*/**',
							'!@n8n/frontend-module-sdk',
							'!@n8n/frontend-module-sdk/**',
						],
						message: `A frontend module must not import another frontend module. ${howToFix}`,
					},
				],
			},
		],
	},
});

export default frontendModuleConfig;

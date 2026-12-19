import type { ESLint } from 'eslint';
import { rules } from './rules/index.js';

const plugin = {
	meta: {
		name: 'n8n-local-rules',
	},
	configs: {},
	// @ts-expect-error Rules type does not match for typescript-eslint and eslint
	rules: rules as ESLint.Plugin['rules'],
} satisfies ESLint.Plugin;

export const localRulesPlugin = {
	...plugin,
	configs: {
		recommended: {
			plugins: {
				'n8n-local-rules': plugin,
			},
			rules: {
				// Seal entity content writes to the token-gated repository methods.
				'n8n-local-rules/no-unsealed-workflow-entity-write': 'error',
				'n8n-local-rules/no-unsealed-credentials-entity-write': 'error',
				'n8n-local-rules/no-unsealed-execution-entity-write': 'error',
				'n8n-local-rules/no-uncaught-json-parse': 'error',
				'n8n-local-rules/no-json-parse-json-stringify': 'error',
				'n8n-local-rules/no-unneeded-backticks': 'error',
				'n8n-local-rules/no-interpolation-in-regular-string': 'error',
				'n8n-local-rules/no-unused-param-in-catch-clause': 'error',
				'n8n-local-rules/no-useless-catch-throw': 'error',
				'n8n-local-rules/no-internal-package-import': 'error',
				'n8n-local-rules/no-type-only-import-in-di': 'error',
				'n8n-local-rules/no-aws-credential-discovery-imports': 'error',
				'n8n-local-rules/no-application-error': 'error',
				'n8n-local-rules/no-base-error-import-from-workflow': 'error',
				'n8n-local-rules/no-raw-enum': 'error',
				'n8n-local-rules/no-dynamic-regexp': 'warn',
				'n8n-local-rules/no-restricted-sleep-definition': 'error',
				'n8n-local-rules/no-restricted-sleep-import': 'error',
			},
		},
	},
} satisfies ESLint.Plugin;

// oxlint loads a jsPlugin from the module default export.
export default localRulesPlugin;

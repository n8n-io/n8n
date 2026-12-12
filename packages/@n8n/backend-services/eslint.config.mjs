import { defineConfig, globalIgnores } from 'eslint/config';
import { backendConfig } from '@n8n/eslint-config/backend';

// Policy twin of oxlint.config.mts for the tools that read ESLint configs (guardrails, code-health).
export default defineConfig(
	globalIgnores(['coverage/**', 'vitest.config.ts']),
	backendConfig,
	{
		files: ['./src/**/*.ts'],
		ignores: ['./src/services/jwt.service.ts', './src/**/__tests__/**'],
		rules: {
			'@typescript-eslint/no-restricted-imports': [
				'error',
				{
					paths: [
						{
							name: 'jsonwebtoken',
							allowImportNames: ['JsonWebTokenError', 'TokenExpiredError', 'NotBeforeError'],
							allowTypeImports: true,
							message: 'Sign and verify through JwtService.',
						},
					],
					patterns: [{ group: ['jsonwebtoken/*'], message: 'Sign and verify through JwtService.' }],
				},
			],
		},
	},
	{
		rules: {
			'n8n-local-rules/no-guardrail-disable': [
				'error',
				{
					guarded: [
						{
							rule: 'no-unsealed-workflow-entity-write',
							message: 'Route the write through a token-gated `WorkflowRepository` method.',
						},
						{
							rule: 'no-unsealed-credentials-entity-write',
							message: 'Route the write through a token-gated `CredentialsRepository` method.',
						},
						{
							rule: 'no-unsealed-execution-entity-write',
							message: 'Create the row through a sealed `ExecutionPersistence` method.',
						},
					],
				},
			],
			'n8n-local-rules/no-type-unsafe-event-emitter': 'error',
		},
	},
	{
		files: ['./test/**/*.ts', './src/**/__tests__/**/*.ts'],
		rules: {
			// `vi.importActual<typeof import('x')>('x')` needs inline import types.
			'@typescript-eslint/consistent-type-imports': ['error', { disallowTypeAnnotations: false }],
		},
	},
);

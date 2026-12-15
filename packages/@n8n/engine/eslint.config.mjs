import { defineConfig } from 'eslint/config';
import { backendConfig } from '@n8n/eslint-config/backend';

export default defineConfig(
	{ ignores: ['compiled/**', 'vitest.integration.config.ts'] },
	backendConfig,
	{
		files: [
			'src/database/migrations/1778529600000-CreateWorkflowExecution.ts',
			'src/database/migrations/1784890100000-CreateWorkflowStepExecution.ts',
			'src/database/migrations/1794960000000-AddOutputSourcesToWorkflowStepExecution.ts',
			'src/database/migrations/1795046400000-AddFinishedAtIndexToWorkflowExecution.ts',
			'src/database/migrations/1795050000000-WidenStepStaleAfterIndex.ts',
			'src/database/migrations/1795136400000-AddStepAttempt.ts',
			'src/database/migrations/1796083200000-AddStepKindsAndWorkflowStepRound.ts',
			'src/database/migrations/1796300000000-CreateWorkflowExecutionMetadata.ts',
		],
		rules: {
			'unicorn/filename-case': 'off',
		},
	},
);

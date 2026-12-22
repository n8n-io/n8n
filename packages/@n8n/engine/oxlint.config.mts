import { backendConfig } from '@n8n/oxlint-config/backend';
import { defineConfig } from 'oxlint';

export default defineConfig({
	extends: [backendConfig],
	options: { typeAware: true },
	ignorePatterns: ['compiled/**', 'vitest.integration.config.ts'],
	overrides: [
		{
			files: [
				'src/database/migrations/1778529600000-CreateWorkflowExecution.ts',
				'src/database/migrations/1784890100000-CreateWorkflowStepExecution.ts',
				'src/database/migrations/1791417600000-CreateWorkflowSeededStep.ts',
				'src/database/migrations/1794960000000-AddOutputSourcesToWorkflowStepExecution.ts',
				'src/database/migrations/1795046400000-AddFinishedAtIndexToWorkflowExecution.ts',
				'src/database/migrations/1795050000000-WidenStepStaleAfterIndex.ts',
				'src/database/migrations/1795132800000-AddErrorWorkflowColumnsToWorkflowExecution.ts',
				'src/database/migrations/1795136400000-AddStepAttempt.ts',
				'src/database/migrations/1796083200000-AddStepKindsAndWorkflowStepRound.ts',
				'src/database/migrations/1796688000000-CreateWorkflowStepJournal.ts',
				'src/database/migrations/1797465600000-AddDeadlineToWorkflowExecution.ts',
			],
			rules: { 'unicorn/filename-case': 'off' },
		},
	],
});

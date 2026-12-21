import { createVitestConfigWithDecorators } from '@n8n/vitest-config/node-decorators';
import { mergeConfig } from 'vite';
import { configDefaults } from 'vitest/config';

export default mergeConfig(
	createVitestConfigWithDecorators({}, { pinCjs: ['@n8n/backend-common', '@n8n/decorators'] }),
	{
		test: {
			pool: 'forks',
			globalSetup: ['./test/setup-sqlite.ts'],
			setupFiles: ['./test/setup-test-folder.ts'],
			exclude: [...configDefaults.exclude, '**/dist/**'],
		},
	},
);

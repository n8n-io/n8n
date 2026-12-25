import { createVitestConfig } from '@n8n/vitest-config/node';
import { mergeConfig } from 'vitest/config';

export default mergeConfig(
	createVitestConfig({
		include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
	}),
	{
		test: {
			// The Node suite has no Vue compiler. Astro compiles the demos.
			coverage: { exclude: ['**/*.vue'] },
		},
	},
);

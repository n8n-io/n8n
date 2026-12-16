import { configFixtures, environmentFixture, type ConfigFixtures } from './environment';
import { observabilityFixtures } from './observability';
import type { Environment } from './sut';
import { test as base } from '../quality-test';

// Destructive scenarios need a new stack for every test, including retries.
export const test = base
	.extend<{ environment: Environment }, ConfigFixtures>({
		...configFixtures,
		environment: [
			async ({ n8nStackConfig, seedDatabase }, use, testInfo) => {
				testInfo.skip(!!process.env.N8N_BASE_URL, 'Requires an isolated environment');
				await environmentFixture({ n8nStackConfig, seedDatabase }, use);
			},
			// Keep stack setup and teardown outside the scenario's timeout.
			{ timeout: 180_000 },
		],
	})
	.extend(observabilityFixtures);

export { expect } from '../quality-test';

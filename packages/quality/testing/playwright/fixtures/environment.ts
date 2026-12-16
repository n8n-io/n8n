import type { Fixtures } from '@playwright/test';
import type { N8NConfig, N8NStack } from 'n8n-containers/stack';

import type { CapabilityOption } from './capabilities';
import { resolveConfig } from './resolve-config';
import { startEnvironment, type Environment } from './sut';

export type ConfigFixtures = {
	containerConfig: N8NConfig;
	capability?: CapabilityOption;
	n8nStackConfig: N8NConfig;
	seedDatabase: boolean;
};

export type EnvironmentWorkerFixtures = ConfigFixtures & { environment: Environment };
export type EnvironmentTestFixtures = { n8nContainer: N8NStack };

export const configFixtures = {
	containerConfig: [{}, { scope: 'worker', option: true }],
	capability: [undefined, { scope: 'worker', option: true }],
	seedDatabase: [false, { scope: 'worker', option: true }],
	n8nStackConfig: [
		async ({ containerConfig, capability }, use) => {
			await use(resolveConfig(containerConfig, capability, process.env));
		},
		{ scope: 'worker', box: true },
	],
} satisfies Fixtures<object, ConfigFixtures>;

export async function environmentFixture(
	{ n8nStackConfig, seedDatabase }: Pick<ConfigFixtures, 'n8nStackConfig' | 'seedDatabase'>,
	use: (environment: Environment) => Promise<void>,
) {
	const environment = await startEnvironment(n8nStackConfig);
	try {
		if (seedDatabase && environment.ownership === 'managed') await environment.reset();
		await use(environment);
	} finally {
		await environment.stop();
	}
}

export const environmentFixtures = {
	...configFixtures,
	environment: [environmentFixture, { scope: 'worker', box: true }],
	n8nContainer: async ({ environment: { stack } }, use, testInfo) => {
		if (!stack) return testInfo.skip(true, 'Needs a Docker stack that the harness controls');
		await use(stack);
	},
} satisfies Fixtures<EnvironmentTestFixtures, EnvironmentWorkerFixtures>;

import {
	environmentFixtures,
	type EnvironmentTestFixtures,
	type EnvironmentWorkerFixtures,
} from './fixtures/environment';
import { observabilityFixtures, type ObservabilityTestFixtures } from './fixtures/observability';
import { test as base } from './quality-test';

export { expect } from './quality-test';
export type { EnvironmentWorkerFixtures as ContainerWorkerFixtures } from './fixtures/environment';
export type { N8NConfig, N8NStack } from 'n8n-containers/stack';

export const test = base.extend<
	EnvironmentTestFixtures & ObservabilityTestFixtures,
	EnvironmentWorkerFixtures
>({
	...environmentFixtures,
	...observabilityFixtures,
});

import { Container } from '@n8n/di';

import { TypeAvailabilityPoliciesModule } from '../type-availability-policies.module';

const ENV_NAME = 'N8N_NODE_AND_CREDENTIAL_PROJECT_POLICIES_ENABLED';

describe('TypeAvailabilityPoliciesModule settings', () => {
	// The config reads the env when the container builds it, so each test needs a fresh one.
	beforeEach(() => {
		delete process.env[ENV_NAME];
		Container.reset();
	});

	afterEach(() => {
		delete process.env[ENV_NAME];
	});

	it('hides the project policy pages by default', async () => {
		await expect(new TypeAvailabilityPoliciesModule().settings()).resolves.toEqual({
			projectPoliciesEnabled: false,
		});
	});

	it('shows the project policy pages when the env var turns them on', async () => {
		process.env[ENV_NAME] = 'true';

		await expect(new TypeAvailabilityPoliciesModule().settings()).resolves.toEqual({
			projectPoliciesEnabled: true,
		});
	});
});

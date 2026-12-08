import { AgentsConfig } from '@n8n/config';
import { Container } from '@n8n/di';

import { isServiceAccountsFeatureEnabled } from '../service-accounts-flag';

describe('isServiceAccountsFeatureEnabled', () => {
	const originalValue = process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS;

	afterEach(() => {
		if (originalValue === undefined) delete process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS;
		else process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS = originalValue;
	});

	it('should be off when the variable is not set', () => {
		delete process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS;

		expect(isServiceAccountsFeatureEnabled()).toBe(false);
	});

	it('should be on when the variable is true', () => {
		process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS = 'true';

		expect(isServiceAccountsFeatureEnabled()).toBe(true);
	});

	it.each(['false', '1', 'TRUE', ''])('should be off when the variable is %j', (value) => {
		process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS = value;

		expect(isServiceAccountsFeatureEnabled()).toBe(false);
	});

	describe('independence from the switch for agent service accounts', () => {
		const agentsConfig = Container.get(AgentsConfig);
		const originalAgentsValue = agentsConfig.serviceAccountsEnabled;

		afterEach(() => {
			agentsConfig.serviceAccountsEnabled = originalAgentsValue;
		});

		it('should stay off when only the agents switch is on', () => {
			delete process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS;
			agentsConfig.serviceAccountsEnabled = true;

			expect(isServiceAccountsFeatureEnabled()).toBe(false);
		});

		it('should not change the agents switch when it is on', () => {
			process.env.N8N_ENV_FEAT_SERVICE_ACCOUNTS = 'true';
			agentsConfig.serviceAccountsEnabled = false;

			expect(isServiceAccountsFeatureEnabled()).toBe(true);
			expect(agentsConfig.serviceAccountsEnabled).toBe(false);
		});
	});
});

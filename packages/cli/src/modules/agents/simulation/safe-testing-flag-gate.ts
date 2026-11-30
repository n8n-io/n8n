import { AGENT_SAFE_TESTING_FLAG } from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';

import { CliFeatureFlagService } from '@/services/feature-flag.service';

/** Per-user safe testing flag resolved via {@link CliFeatureFlagService}. */
@Service()
export class SafeTestingFlagGate {
	constructor(private readonly featureFlags: CliFeatureFlagService) {}

	async isEnabled(user: User): Promise<boolean> {
		return await this.featureFlags.isEnabled(AGENT_SAFE_TESTING_FLAG, user);
	}

	// 404 rather than 403: a flag-off surface should look unknown, not forbidden.
	async assertEnabled(user: User): Promise<void> {
		if (!(await this.isEnabled(user))) throw new NotFoundError('Not found');
	}
}

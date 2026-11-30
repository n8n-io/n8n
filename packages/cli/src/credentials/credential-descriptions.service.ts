import { CREDENTIAL_DESCRIPTIONS_FLAG } from '@n8n/api-types';
import { Service } from '@n8n/di';

import { CliFeatureFlagService } from '@/services/feature-flag.service';

@Service()
export class CredentialDescriptionsService {
	constructor(private readonly featureFlags: CliFeatureFlagService) {}

	async isEnabled(): Promise<boolean> {
		return await this.featureFlags.isEnabled(CREDENTIAL_DESCRIPTIONS_FLAG);
	}

	/** Remove the field from a response or write payload. Stored values stay intact. */
	async stripIfDisabled<T extends { description?: unknown }>(credentials: T | T[]): Promise<void> {
		if (await this.isEnabled()) return;
		this.strip(credentials);
	}

	/**
	 * Remove the field without a flag lookup. Use it when the caller already resolved
	 * `isEnabled()` and must filter more than one payload. Stored values stay intact.
	 */
	strip<T extends { description?: unknown }>(credentials: T | T[]): void {
		for (const credential of Array.isArray(credentials) ? credentials : [credentials])
			delete credential.description;
	}
}

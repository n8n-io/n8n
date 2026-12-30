import { GATEWAY_CREDITS_ADOPTION_NUDGES_FLAG } from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

/** Gateway credits actions are visible only to the `variant` group of the adoption experiment. */
@Service()
export class GatewayActionsFlagGate {
	constructor(private readonly postHogClient: PostHogClient) {}

	async isEnabled(user: User): Promise<boolean> {
		const flags = await this.postHogClient.getFeatureFlags(user);
		return flags?.[GATEWAY_CREDITS_ADOPTION_NUDGES_FLAG] === 'variant';
	}
}

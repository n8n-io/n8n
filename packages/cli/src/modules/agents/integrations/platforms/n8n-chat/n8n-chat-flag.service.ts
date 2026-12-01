import { AGENTS_N8N_CHAT_FLAG } from '@n8n/api-types';
import { PostHogClient } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

/** Backend read of the n8n Chat experiment flag, for the paths the editor's gate cannot reach. */
@Service()
export class N8nChatFlagService {
	constructor(private readonly postHogClient: PostHogClient) {}

	/** Mirrors the editor's `useAgentsN8nChatFlag`: every variant except `control` is on. Fails closed. */
	async isEnabledFor(user: User): Promise<boolean> {
		const variant = await this.variantFor(user);
		return typeof variant === 'string' && variant !== 'control';
	}

	/**
	 * Whether a new agent starts with n8n Chat added: on for variant A, off for control and for
	 * variant C, whose builder suggests Chat instead ("Chat · Suggested").
	 */
	async isAddedToNewAgentsFor(user: User): Promise<boolean> {
		const variant = await this.variantFor(user);
		return typeof variant === 'string' && variant !== 'control' && variant !== 'variant-c';
	}

	private async variantFor(user: User): Promise<unknown> {
		try {
			return (await this.postHogClient.getFeatureFlags(user))[AGENTS_N8N_CHAT_FLAG];
		} catch {
			return undefined;
		}
	}
}

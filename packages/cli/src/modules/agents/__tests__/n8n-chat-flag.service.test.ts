import { AGENTS_N8N_CHAT_FLAG } from '@n8n/api-types';
import type { PostHogClient } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { N8nChatFlagService } from '../integrations/platforms/n8n-chat/n8n-chat-flag.service';

describe('N8nChatFlagService', () => {
	const user = mock<User>();

	function makeService(flags: Record<string, unknown> | Error) {
		const postHogClient = mock<PostHogClient>();
		if (flags instanceof Error) postHogClient.getFeatureFlags.mockRejectedValue(flags);
		else postHogClient.getFeatureFlags.mockResolvedValue(flags as never);
		return new N8nChatFlagService(postHogClient);
	}

	it.each([
		['variant-a', true, true],
		['variant-c', true, false],
		['control', false, false],
	])('for %s: enabled=%s, added to new agents=%s', async (variant, enabled, added) => {
		const service = makeService({ [AGENTS_N8N_CHAT_FLAG]: variant });

		await expect(service.isEnabledFor(user)).resolves.toBe(enabled);
		await expect(service.isAddedToNewAgentsFor(user)).resolves.toBe(added);
	});

	it.each([[{}], [{ [AGENTS_N8N_CHAT_FLAG]: true }], [new Error('posthog down')]])(
		'fails closed without a variant string (%s)',
		async (flags) => {
			const service = makeService(flags);

			await expect(service.isEnabledFor(user)).resolves.toBe(false);
			await expect(service.isAddedToNewAgentsFor(user)).resolves.toBe(false);
		},
	);
});

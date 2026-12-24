import { KNOWLEDGE_COLLECTIONS_FLAG } from '@n8n/api-types';
import type { ModuleRegistry } from '@n8n/backend-common';
import { mockLogger } from '@n8n/backend-test-utils';
import type { PostHogClient } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import type { SandboxSettingsService } from '@/services/sandbox-settings.service';

import type { KnowledgeCollectionsSettingsService } from '../../collections/knowledge-collections-settings.service';
import { KnowledgeAvailabilityService } from '../../knowledge-availability.service';
import { KnowledgeCollectionUsageProxy } from '../../knowledge-collection-usage-proxy';
import type { KnowledgeConfig } from '../../knowledge.config';

/**
 * A real `KnowledgeAvailabilityService` over mocked settings, so a consumer test
 * exercises its own check instead of a mocked assertion. All inputs default to on,
 * except the collections override.
 */
export function makeKnowledgeAvailabilityService({
	isSandboxEnabled = true,
	isKnowledgeActive = true,
	collectionsFlag = true,
	collectionsOverride = false,
	isAgentsEnabled = true,
	isAgentsActive = true,
	collectionsSwitch = true,
}: {
	isSandboxEnabled?: boolean;
	isKnowledgeActive?: boolean;
	/** What PostHog answers for the collections flag. */
	collectionsFlag?: boolean | string;
	/** The value of `N8N_KNOWLEDGE_COLLECTIONS_ENABLED`. */
	collectionsOverride?: boolean;
	/** The "Enable Agents" switch, or a function that answers it, to count the reads. */
	isAgentsEnabled?: boolean | (() => Promise<boolean>);
	/** Whether the agents module registered its collection usage. */
	isAgentsActive?: boolean;
	/** The admin collections switch. */
	collectionsSwitch?: boolean;
} = {}): KnowledgeAvailabilityService {
	const collectionUsage = new KnowledgeCollectionUsageProxy();
	if (isAgentsActive) {
		collectionUsage.register({
			countAgentsByCollection: async () => new Map(),
			findAgents: async () => [],
			isAgentsEnabled:
				typeof isAgentsEnabled === 'function' ? isAgentsEnabled : async () => isAgentsEnabled,
		});
	}

	return new KnowledgeAvailabilityService(
		mock<ModuleRegistry>({ isActive: (name) => name === 'knowledge' && isKnowledgeActive }),
		mock<SandboxSettingsService>({ isAgentSandboxEnabled: () => isSandboxEnabled }),
		mock<PostHogClient>({
			getFeatureFlagForInstance: async (flag) =>
				flag === KNOWLEDGE_COLLECTIONS_FLAG ? collectionsFlag : undefined,
		}),
		mock<KnowledgeConfig>({ collectionsEnabled: collectionsOverride }),
		collectionUsage,
		mock<KnowledgeCollectionsSettingsService>({ isEnabled: async () => collectionsSwitch }),
		mockLogger(),
	);
}

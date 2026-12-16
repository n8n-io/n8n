import { KNOWLEDGE_COLLECTIONS_FLAG } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { PostHogClient } from '@n8n/backend-services';
import { Service } from '@n8n/di';

import { NotFoundError } from '@n8n/errors';

import { SandboxSettingsService } from '@/services/sandbox-settings.service';

import { KnowledgeCollectionsSettingsService } from './collections/knowledge-collections-settings.service';
import { KnowledgeCollectionUsageProxy } from './knowledge-collection-usage-proxy';
import { KnowledgeConfig } from './knowledge.config';

/**
 * Answers whether knowledge is available on this instance. Consumers ask here
 * before they call into the module and derive their own availability flags from
 * these answers instead of computing them.
 */
@Service()
export class KnowledgeAvailabilityService {
	constructor(
		private readonly moduleRegistry: ModuleRegistry,
		private readonly sandboxSettingsService: SandboxSettingsService,
		private readonly postHogClient: PostHogClient,
		private readonly knowledgeConfig: KnowledgeConfig,
		private readonly collectionUsage: KnowledgeCollectionUsageProxy,
		private readonly collectionsSettings: KnowledgeCollectionsSettingsService,
	) {}

	/**
	 * Whether the knowledge module is active. `N8N_DISABLED_MODULES=knowledge`
	 * skips its `init()` and `entities()`. Consumers check this before every
	 * knowledge call so the feature switches off cleanly; once the module owns its
	 * entities, an unguarded repository call would fail with a TypeORM metadata
	 * error instead.
	 */
	isModuleActive(): boolean {
		return this.moduleRegistry.isActive('knowledge');
	}

	/** Uploaded-file knowledge needs the module and a sandbox for retrieval. */
	isFileKnowledgeEnabled(): boolean {
		return this.isModuleActive() && this.sandboxSettingsService.isAgentSandboxEnabled();
	}

	/**
	 * Whether collections are on: the module is active, Agents are on, the admin collections
	 * switch is on, and the operator override or the instance flag is on. The flag is read for the instance because
	 * retrieval runs without a user. The Agents check is temporary: Agents are the only
	 * consumer of knowledge today. Remove it when knowledge serves other consumers.
	 */
	async isCollectionsEnabled(): Promise<boolean> {
		if (!this.isModuleActive()) {
			return false;
		}

		const flagOn =
			this.knowledgeConfig.collectionsEnabled ||
			(await this.postHogClient.getFeatureFlagForInstance(KNOWLEDGE_COLLECTIONS_FLAG)) === true;

		// The switches are database reads and retrieval calls this on every search, so read them last.
		return (
			flagOn &&
			(await this.collectionsSettings.isEnabled()) &&
			(await this.collectionUsage.isAgentsEnabled())
		);
	}

	/** For calls that need the module's entities but not the sandbox, such as file cleanup. */
	assertModuleActive(): void {
		if (!this.isModuleActive()) {
			throw new NotFoundError('The knowledge module is not active');
		}
	}
}

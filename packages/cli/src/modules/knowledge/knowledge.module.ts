import type { FrontendModuleSettings } from '@n8n/api-types';
import type { EntityClass, ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

/**
 * Shared knowledge retrieval layer: uploaded files and their retrieval, and external
 * vector-store connections. See AGENTS.md for the module boundary.
 */
@BackendModule({ name: 'knowledge' })
export class KnowledgeModule implements ModuleInterface {
	/**
	 * Settings exposed to the frontend under `/rest/module-settings`. The editor
	 * rejects an upload with these limits before the request, so a configured
	 * limit shows up as the friendly client message and not as a server error.
	 * `collectionsEnabled` is the operator override of the collections flag.
	 * `sandboxConfigured` tells the editor whether agents can search collections.
	 * `collectionsSwitchEnabled` and `collectionsManagedByEnv` describe the admin switch.
	 */
	async settings() {
		const { KnowledgeConfig } = await import('./knowledge.config.js');
		const { KnowledgeCollectionsSettingsService } = await import(
			'./collections/knowledge-collections-settings.service.js'
		);
		const config = Container.get(KnowledgeConfig);
		const collectionsSettings = Container.get(KnowledgeCollectionsSettingsService);

		return {
			limits: {
				maxFileSizeBytes: config.maxFileSizeBytes,
				maxFilesPerUpload: config.maxFilesPerUpload,
				maxTotalSizeBytes: config.maxTotalSizeBytes,
			},
			collectionsEnabled: config.collectionsEnabled,
			collectionsSwitchEnabled: await collectionsSettings.isEnabled(),
			collectionsManagedByEnv: collectionsSettings.isManagedByEnv,
			sandboxConfigured: await this.isSandboxConfigured(),
		} satisfies FrontendModuleSettings['knowledge'];
	}

	/**
	 * Not `KnowledgeAvailabilityService`: the registry calls `settings()` during init, before
	 * the module counts as active, so its module check would always answer false. Only the
	 * editor reads the answer, so other instance types skip the credential read.
	 */
	private async isSandboxConfigured(): Promise<boolean> {
		if (Container.get(InstanceSettings).instanceType !== 'main') return false;

		const { SandboxSettingsService } = await import('@/services/sandbox-settings.service.js');
		return await Container.get(SandboxSettingsService).isAgentSandboxConfigured();
	}

	async init() {
		// Register blob backends for knowledge files. The fs backend is always
		// available; s3/az reuse the clients base-command already initialized
		// (initBinaryDataService runs before module init in all commands), which
		// exits the process when the configured execution data backend cannot be
		// reached — so a live process in s3/az mode always has that location
		// registered here.
		const { KnowledgeFileStore } = await import('./files/knowledge-file-store.js');
		const { ExecutionDataJsonStore } = await import('@n8n/backend-services');
		const { registerKnowledgeByteStores } = await import(
			'./files/register-knowledge-byte-stores.js'
		);
		await registerKnowledgeByteStores({
			executionDataJsonStore: Container.get(ExecutionDataJsonStore),
			knowledgeFileStore: Container.get(KnowledgeFileStore),
		});

		const { KnowledgeCollectionsSettingsService } = await import(
			'./collections/knowledge-collections-settings.service.js'
		);
		await Container.get(KnowledgeCollectionsSettingsService).init();

		const { registerUserDeletionHandler } = await import('./register-user-deletion-handler.js');
		registerUserDeletionHandler();

		const { registerProjectDeletionProvider } = await import(
			'./register-project-deletion-provider.js'
		);
		registerProjectDeletionProvider();

		await import('./collections/knowledge-collections.controller.js');
		await import('./collections/knowledge-collection-files.controller.js');
		await import('./collections/knowledge-collection-list.controller.js');
		await import('./collections/knowledge-collections-settings.controller.js');
	}

	async entities(): Promise<EntityClass[]> {
		const {
			AgentFile,
			KnowledgeCollection,
			SharedKnowledgeCollection,
			KnowledgeFile,
			KnowledgeMcpServerFile,
			KnowledgeVectorStore,
			AgentKnowledgeDependency,
		} = await import('./entities/index.js');

		return [
			AgentFile,
			KnowledgeCollection,
			SharedKnowledgeCollection,
			KnowledgeFile,
			KnowledgeMcpServerFile,
			KnowledgeVectorStore,
			AgentKnowledgeDependency,
		];
	}
}

import type { FrontendModuleSettings } from '@n8n/api-types';
import { ExecutionDataJsonStore } from '@n8n/backend-services';
import { S3ByteStore } from '@n8n/blob-storage';
import { ObjectStoreService } from '@n8n/blob-storage/object-store';
import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import {
	AgentFile,
	AgentKnowledgeDependency,
	KnowledgeCollection,
	KnowledgeFile,
	KnowledgeMcpServerFile,
	KnowledgeVectorStore,
	SharedKnowledgeCollection,
} from '../entities';
import { KnowledgeCollectionsSettingsService } from '../collections/knowledge-collections-settings.service';
import { KnowledgeFileStore } from '../files/knowledge-file-store';
import { SandboxSettingsService } from '@/services/sandbox-settings.service';

import { KnowledgeConfig } from '../knowledge.config';
import { KnowledgeModule } from '../knowledge.module';

// Compile-time pin: the settings this module returns are read by the frontend
// under this exact key, so the decorator name must stay a member of
// `FrontendModuleSettings`.
const MODULE_NAME = 'knowledge' satisfies keyof FrontendModuleSettings;

describe('KnowledgeModule', () => {
	it('registers the module entrypoint under the name the registry loads', () => {
		expect(Container.get(ModuleMetadata).get(MODULE_NAME)?.class).toBe(KnowledgeModule);
	});

	describe('settings()', () => {
		beforeEach(() => {
			Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType: 'main' }));
			Container.set(
				KnowledgeCollectionsSettingsService,
				mock<KnowledgeCollectionsSettingsService>({
					isEnabled: async () => true,
					isManagedByEnv: false,
				}),
			);
		});

		// The registry calls settings() during the init of the module, before it counts as active.
		it.each([true, false])(
			'reports the sandbox state %s while the module is not active yet',
			async (sandboxConfigured) => {
				Container.set(KnowledgeConfig, mock<KnowledgeConfig>({ collectionsEnabled: false }));
				Container.set(
					SandboxSettingsService,
					mock<SandboxSettingsService>({
						isAgentSandboxConfigured: async () => sandboxConfigured,
					}),
				);

				await expect(new KnowledgeModule().settings()).resolves.toMatchObject({
					sandboxConfigured,
				});
			},
		);

		it.each(['worker', 'webhook'] as const)(
			'reports no sandbox and reads no sandbox connection on a %s, where no editor reads the settings',
			async (instanceType) => {
				Container.set(InstanceSettings, mock<InstanceSettings>({ instanceType }));
				Container.set(KnowledgeConfig, mock<KnowledgeConfig>({ collectionsEnabled: false }));
				const sandboxSettings = mock<SandboxSettingsService>();
				sandboxSettings.isAgentSandboxConfigured.mockResolvedValue(true);
				Container.set(SandboxSettingsService, sandboxSettings);

				await expect(new KnowledgeModule().settings()).resolves.toMatchObject({
					sandboxConfigured: false,
				});
				expect(sandboxSettings.isAgentSandboxConfigured).not.toHaveBeenCalled();
			},
		);

		it('exposes the configured upload limits in bytes and counts, the collections override and the sandbox state', async () => {
			Container.set(
				SandboxSettingsService,
				mock<SandboxSettingsService>({ isAgentSandboxConfigured: async () => false }),
			);
			Container.set(
				KnowledgeConfig,
				mock<KnowledgeConfig>({
					maxFileSizeBytes: 5 * 1024 * 1024,
					maxFilesPerUpload: 3,
					maxTotalSizeBytes: 500 * 1024 * 1024,
					collectionsEnabled: true,
				}),
			);

			await expect(new KnowledgeModule().settings()).resolves.toEqual({
				limits: {
					maxFileSizeBytes: 5 * 1024 * 1024,
					maxFilesPerUpload: 3,
					maxTotalSizeBytes: 500 * 1024 * 1024,
				},
				collectionsEnabled: true,
				collectionsSwitchEnabled: true,
				collectionsManagedByEnv: false,
				sandboxConfigured: false,
			});
		});
	});

	it('is unlicensed and runs on every instance type', () => {
		const entry = Container.get(ModuleMetadata).get('knowledge');

		expect(entry?.licenseFlag).toBeUndefined();
		expect(entry?.instanceTypes).toBeUndefined();
	});

	it('registers the agent file entity, the collection entities and the server file entity', async () => {
		await expect(new KnowledgeModule().entities()).resolves.toEqual([
			AgentFile,
			KnowledgeCollection,
			SharedKnowledgeCollection,
			KnowledgeFile,
			KnowledgeMcpServerFile,
			KnowledgeVectorStore,
			AgentKnowledgeDependency,
		]);
	});

	it('registers the configured blob backends on the knowledge file store on init', async () => {
		const knowledgeFileStore = mock<KnowledgeFileStore>();
		Container.set(KnowledgeFileStore, knowledgeFileStore);
		Container.set(
			ExecutionDataJsonStore,
			mock<ExecutionDataJsonStore>({ hasLocation: (location: string) => location === 's3' }),
		);
		Container.set(ObjectStoreService, mock<ObjectStoreService>());
		Container.set(KnowledgeCollectionsSettingsService, mock<KnowledgeCollectionsSettingsService>());

		await new KnowledgeModule().init();

		expect(knowledgeFileStore.registerByteStore).toHaveBeenCalledTimes(1);
		expect(knowledgeFileStore.registerByteStore).toHaveBeenCalledWith(
			's3',
			expect.any(S3ByteStore),
		);
	});
});

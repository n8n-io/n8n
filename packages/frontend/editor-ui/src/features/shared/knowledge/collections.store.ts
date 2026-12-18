import type {
	CreateKnowledgeCollectionDto,
	KnowledgeCollectionAgentDto,
	KnowledgeCollectionDto,
	KnowledgeCollectionFileDto,
	KnowledgeCollectionFileListResponse,
	KnowledgeCollectionTransferPreviewDto,
	KnowledgeFileContentDto,
	UpdateKnowledgeCollectionDto,
} from '@n8n/api-types';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';

import * as api from './collections.api';

/** The knowledge collections in Settings > Context > Collections. */
export const useCollectionsStore = defineStore('contextCollections', () => {
	const rootStore = useRootStore();
	const settingsStore = useSettingsStore();

	const collections = ref<KnowledgeCollectionDto[]>([]);
	const count = ref(0);
	const loading = ref(false);

	// Only the newest read commits, so a slow earlier read cannot overwrite a later one.
	let latestRead = 0;

	async function fetchCollections() {
		const read = ++latestRead;
		loading.value = true;
		try {
			const response = await api.fetchCollections(rootStore.restApiContext);
			if (read === latestRead) {
				collections.value = response.data;
				count.value = response.count;
			}

			return response;
		} catch (error) {
			// A newer read owns the result, so an older failure reports nothing.
			if (read === latestRead) {
				throw error;
			}

			return undefined;
		} finally {
			if (read === latestRead) {
				loading.value = false;
			}
		}
	}

	async function createCollection(
		projectId: string,
		payload: CreateKnowledgeCollectionDto,
	): Promise<KnowledgeCollectionDto> {
		return await api.createCollection(rootStore.restApiContext, projectId, payload);
	}

	async function updateCollection(
		projectId: string,
		collectionId: string,
		payload: UpdateKnowledgeCollectionDto,
	): Promise<KnowledgeCollectionDto> {
		return await api.updateCollection(rootStore.restApiContext, projectId, collectionId, payload);
	}

	async function deleteCollection(projectId: string, collectionId: string): Promise<void> {
		await api.deleteCollection(rootStore.restApiContext, projectId, collectionId);
	}

	async function getMovePreview(
		projectId: string,
		collectionId: string,
		destinationProjectId: string,
	): Promise<KnowledgeCollectionTransferPreviewDto> {
		return await api.getCollectionTransferPreview(
			rootStore.restApiContext,
			projectId,
			collectionId,
			destinationProjectId,
		);
	}

	/** Puts the moved collection in the list in place, so its row shows the new project. */
	async function moveCollection(
		projectId: string,
		collectionId: string,
		destinationProjectId: string,
	): Promise<KnowledgeCollectionDto> {
		const moved = await api.transferCollection(
			rootStore.restApiContext,
			projectId,
			collectionId,
			destinationProjectId,
		);
		collections.value = collections.value.map((collection) =>
			collection.id === moved.id ? moved : collection,
		);

		// A read that started before the move would put the old row back. A newer read drops it.
		if (loading.value) {
			void fetchCollections().catch(() => {
				// The list already shows the moved row.
			});
		}

		return moved;
	}

	async function getCollection(
		projectId: string,
		collectionId: string,
	): Promise<KnowledgeCollectionDto> {
		return await api.getCollection(rootStore.restApiContext, projectId, collectionId);
	}

	async function listCollectionFiles(
		projectId: string,
		collectionId: string,
	): Promise<KnowledgeCollectionFileListResponse> {
		return await api.listCollectionFiles(rootStore.restApiContext, projectId, collectionId);
	}

	async function uploadCollectionFiles(
		projectId: string,
		collectionId: string,
		files: File[],
	): Promise<KnowledgeCollectionFileDto[]> {
		return await api.uploadCollectionFiles(
			rootStore.restApiContext,
			projectId,
			collectionId,
			files,
		);
	}

	async function replaceCollectionFile(
		projectId: string,
		collectionId: string,
		fileId: string,
		file: File,
	): Promise<KnowledgeCollectionFileDto> {
		return await api.replaceCollectionFile(
			rootStore.restApiContext,
			projectId,
			collectionId,
			fileId,
			file,
		);
	}

	async function getCollectionFileContent(
		projectId: string,
		collectionId: string,
		fileId: string,
	): Promise<KnowledgeFileContentDto> {
		return await api.getCollectionFileContent(
			rootStore.restApiContext,
			projectId,
			collectionId,
			fileId,
		);
	}

	async function createCollectionTextFile(
		projectId: string,
		collectionId: string,
		body: { fileName: string; content: string },
	): Promise<KnowledgeCollectionFileDto> {
		return await api.createCollectionTextFile(
			rootStore.restApiContext,
			projectId,
			collectionId,
			body,
		);
	}

	async function deleteCollectionFile(
		projectId: string,
		collectionId: string,
		fileId: string,
	): Promise<void> {
		await api.deleteCollectionFile(rootStore.restApiContext, projectId, collectionId, fileId);
	}

	async function listCollectionAgents(
		projectId: string,
		collectionId: string,
	): Promise<KnowledgeCollectionAgentDto[]> {
		return await api.listCollectionAgents(rootStore.restApiContext, projectId, collectionId);
	}

	async function setCollectionsEnabled(enabled: boolean) {
		const saved = await api.updateCollectionsSettings(rootStore.restApiContext, { enabled });
		if (settingsStore.moduleSettings.knowledge) {
			settingsStore.moduleSettings.knowledge.collectionsSwitchEnabled = saved.enabled;
		}
	}

	return {
		collections,
		count,
		loading,
		fetchCollections,
		createCollection,
		updateCollection,
		deleteCollection,
		getMovePreview,
		moveCollection,
		getCollection,
		listCollectionFiles,
		uploadCollectionFiles,
		replaceCollectionFile,
		getCollectionFileContent,
		createCollectionTextFile,
		deleteCollectionFile,
		listCollectionAgents,
		setCollectionsEnabled,
	};
});

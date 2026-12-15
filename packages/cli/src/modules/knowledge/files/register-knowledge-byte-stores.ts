import type { ExecutionDataJsonStore } from '@n8n/backend-services';
import { AzureByteStore, S3ByteStore } from '@n8n/blob-storage';
import { Container } from '@n8n/di';

import type { KnowledgeFileStore } from './knowledge-file-store';

/**
 * Lets the knowledge file store read, write and delete files in S3 and Azure.
 * It adds S3 only when n8n keeps execution data in S3, and Azure only when n8n keeps it in Azure.
 * The local disk always works, so it needs no step here.
 */
export async function registerKnowledgeByteStores(stores: {
	executionDataJsonStore: ExecutionDataJsonStore;
	knowledgeFileStore: KnowledgeFileStore;
}): Promise<void> {
	const { executionDataJsonStore, knowledgeFileStore } = stores;

	if (executionDataJsonStore.hasLocation('s3')) {
		const { ObjectStoreService } = await import('@n8n/blob-storage/object-store');
		knowledgeFileStore.registerByteStore('s3', new S3ByteStore(Container.get(ObjectStoreService)));
	}

	if (executionDataJsonStore.hasLocation('az')) {
		const { AzureBlobService } = await import('@n8n/blob-storage/azure-blob');
		knowledgeFileStore.registerByteStore('az', new AzureByteStore(Container.get(AzureBlobService)));
	}
}

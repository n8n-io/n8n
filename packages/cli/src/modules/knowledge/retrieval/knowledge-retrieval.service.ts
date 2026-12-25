import { Service } from '@n8n/di';

import { KnowledgeOwnFileReaderService } from '../files/knowledge-own-file-reader.service';
import type { KnowledgeConsumerScope } from '../knowledge-consumer-scope';
import type { KnowledgeRetrievalObserver, KnowledgeRetriever } from '../knowledge-retriever';
import { KnowledgeSandboxProviderProxy } from '../knowledge-sandbox-provider-proxy';
import { KnowledgeStorageUsageService } from '../files/knowledge-storage-usage.service';
import { KnowledgeCollectionSourceService } from './collection-source.service';
import { KnowledgeMirrorService } from './mirror.service';
import type {
	FindKnowledgeFilesRequest,
	FindKnowledgeFilesResult,
	ReadKnowledgeFileRequest,
	ReadKnowledgeFileResult,
	SearchKnowledgeTextRequest,
	SearchKnowledgeTextResult,
} from './retrieval-schemas';

/**
 * The retrieval entry point of the module. Consumers inject this class and
 * call it with their scope. It also owns the explicit warm-up and teardown of
 * the sandbox that retrieval runs in. The caller owns the availability and
 * ownership checks.
 */
@Service()
export class KnowledgeRetrievalService implements KnowledgeRetriever {
	constructor(
		private readonly ownFileReader: KnowledgeOwnFileReaderService,
		private readonly mirrorService: KnowledgeMirrorService,
		private readonly sandboxProviderProxy: KnowledgeSandboxProviderProxy,
		private readonly collectionSourceService: KnowledgeCollectionSourceService,
		private readonly storageUsage: KnowledgeStorageUsageService,
	) {}

	/**
	 * An empty collection counts: the tools attach once per runtime, so a file
	 * added to it later must reach the agent without a change to the agent.
	 */
	async hasFiles(scope: KnowledgeConsumerScope): Promise<boolean> {
		return (
			(await this.hasOwnFiles(scope)) ||
			(await this.collectionSourceService.hasSearchableCollection(scope))
		);
	}

	/**
	 * Boots the sandbox ahead of use. Without a file to mirror, no search or read reaches a sandbox.
	 * An agent over its storage limit is not warmed: the sandbox stays, and each search syncs it.
	 */
	async warmSandbox(scope: KnowledgeConsumerScope): Promise<void> {
		if (!(await this.hasFilesToMirror(scope))) {
			return;
		}
		if (await this.storageUsage.isOverLimit(scope.agentId, {})) {
			return;
		}

		await this.sandboxProviderProxy.warm(scope);
	}

	private async hasFilesToMirror(scope: KnowledgeConsumerScope): Promise<boolean> {
		return (
			(await this.hasOwnFiles(scope)) ||
			(await this.collectionSourceService.hasSearchableCollectionFile(scope))
		);
	}

	private async hasOwnFiles(scope: KnowledgeConsumerScope): Promise<boolean> {
		return await this.ownFileReader.hasFiles(scope.agentId);
	}

	/** Deletes the sandbox of the scope. Reads no file row, so it also runs while the module is off. Never throws. */
	async destroySandbox(scope: KnowledgeConsumerScope): Promise<void> {
		await this.sandboxProviderProxy.destroy(scope);
	}

	/** Deletes the sandbox unless the scope still has a file to mirror. */
	async destroySandboxWithoutFiles(scope: KnowledgeConsumerScope): Promise<void> {
		if (await this.hasFilesToMirror(scope)) {
			return;
		}

		await this.sandboxProviderProxy.destroy(scope);
	}

	async findFiles(
		scope: KnowledgeConsumerScope,
		request: FindKnowledgeFilesRequest,
	): Promise<FindKnowledgeFilesResult> {
		return await this.mirrorService.findFiles(scope, request);
	}

	async searchText(
		scope: KnowledgeConsumerScope,
		request: SearchKnowledgeTextRequest,
		observer?: KnowledgeRetrievalObserver,
	): Promise<SearchKnowledgeTextResult> {
		return await this.mirrorService.searchText(scope, request, observer);
	}

	async readFile(
		scope: KnowledgeConsumerScope,
		request: ReadKnowledgeFileRequest,
		observer?: KnowledgeRetrievalObserver,
	): Promise<ReadKnowledgeFileResult> {
		return await this.mirrorService.readFile(scope, request, observer);
	}
}

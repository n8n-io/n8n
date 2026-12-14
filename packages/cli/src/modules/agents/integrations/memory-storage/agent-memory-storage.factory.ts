import type { CredentialProvider } from '@n8n/agents';
import {
	DEFAULT_MONGODB_MEMORY_COLLECTION_NAME,
	DEFAULT_POSTGRES_MEMORY_TABLE_NAME,
	DEFAULT_REDIS_MEMORY_KEY_PREFIX,
	DEFAULT_REDIS_MEMORY_TTL_SECONDS,
	type AgentJsonMemoryConfig,
	type ExternalMemoryStorageConfig,
} from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';

import { CredentialsService } from '@/credentials/credentials.service';

import { createAgentCredentialProvider } from '../../utils/agent-credential-provider';
import { N8nMemory } from '../n8n-memory';
import type { AgentMemoryStorage } from './agent-memory-storage.interface';
import { MongoDbMemoryStorage, type MongoDbCredentialData } from './mongodb-memory-storage';
import { PostgresMemoryStorage, type PostgresCredentialData } from './postgres-memory-storage';
import { RedisMemoryStorage, type RedisCredentialData } from './redis-memory-storage';

interface CachedExternalStorage {
	storage: AgentMemoryStorage;
	cacheKey: string;
}

/**
 * Resolves the `AgentMemoryStorage` backend for an agent based on its `memory` config.
 * Defaults to n8n's built-in database (`N8nMemoryImpl`), or connects to Postgres,
 * MongoDB, or Redis using the configured n8n credential.
 */
@Service()
export class AgentMemoryStorageFactory {
	private readonly externalCache = new Map<string, CachedExternalStorage>();

	constructor(
		private readonly n8nMemory: N8nMemory,
		private readonly credentialsService: CredentialsService,
	) {}

	async resolve(params: {
		agentId: string;
		memoryConfig?: AgentJsonMemoryConfig;
		credentialProvider: CredentialProvider;
	}): Promise<AgentMemoryStorage> {
		const { agentId, memoryConfig, credentialProvider } = params;

		if (!memoryConfig || memoryConfig.storage === 'n8n') {
			return this.n8nMemory.getImplementation(agentId);
		}

		const externalConfig = memoryConfig.externalStorage;
		if (!externalConfig || externalConfig.type !== memoryConfig.storage) {
			throw new UserError(
				`External memory storage configuration is missing or mismatched for storage "${memoryConfig.storage}".`,
			);
		}

		if (!externalConfig.credential?.trim()) {
			throw new UserError(
				`A credential is required to use "${externalConfig.type}" as agent memory storage.`,
			);
		}

		const decrypted = await credentialProvider.resolve(externalConfig.credential);
		const cacheKey = this.buildCacheKey(agentId, externalConfig, decrypted);
		const existing = this.externalCache.get(agentId);
		if (existing && existing.cacheKey === cacheKey) {
			return existing.storage;
		}
		if (existing) {
			// Config or credential changed for this agent: close the old connection pool.
			await existing.storage.close?.();
			this.externalCache.delete(agentId);
		}

		const storage = this.createExternalStorage(agentId, externalConfig, decrypted);
		this.externalCache.set(agentId, { storage, cacheKey });
		return storage;
	}

	async resolveForProject(params: {
		agentId: string;
		projectId: string;
		memoryConfig?: AgentJsonMemoryConfig;
		user?: User;
	}): Promise<AgentMemoryStorage> {
		if (!params.memoryConfig || params.memoryConfig.storage === 'n8n') {
			return this.n8nMemory.getImplementation(params.agentId);
		}
		const credentialProvider = createAgentCredentialProvider(
			this.credentialsService,
			params.projectId,
			params.user,
			params.agentId,
		);
		return await this.resolve({
			agentId: params.agentId,
			memoryConfig: params.memoryConfig,
			credentialProvider,
		});
	}

	async closeAll(): Promise<void> {
		const entries = [...this.externalCache.values()];
		this.externalCache.clear();
		await Promise.all(entries.map(async ({ storage }) => await storage.close?.()));
	}

	private createExternalStorage(
		agentId: string,
		config: ExternalMemoryStorageConfig,
		decryptedCredential: Record<string, unknown>,
	): AgentMemoryStorage {
		switch (config.type) {
			case 'postgres':
				return new PostgresMemoryStorage(agentId, {
					tableName: config.tableName || DEFAULT_POSTGRES_MEMORY_TABLE_NAME,
					credential: decryptedCredential as PostgresCredentialData,
				});
			case 'mongodb':
				return new MongoDbMemoryStorage(agentId, {
					collectionName: config.collectionName || DEFAULT_MONGODB_MEMORY_COLLECTION_NAME,
					databaseName: config.databaseName,
					credential: decryptedCredential as MongoDbCredentialData,
				});
			case 'redis':
				return new RedisMemoryStorage(agentId, {
					keyPrefix: config.keyPrefix ?? DEFAULT_REDIS_MEMORY_KEY_PREFIX,
					ttlSeconds: config.ttlSeconds ?? DEFAULT_REDIS_MEMORY_TTL_SECONDS,
					credential: decryptedCredential as RedisCredentialData,
				});
		}
	}

	private buildCacheKey(
		agentId: string,
		config: ExternalMemoryStorageConfig,
		decryptedCredential: Record<string, unknown>,
	): string {
		// Include non-secret config + credential identity/fields so credential edits invalidate the pool.
		return JSON.stringify({ agentId, config, decryptedCredential });
	}
}

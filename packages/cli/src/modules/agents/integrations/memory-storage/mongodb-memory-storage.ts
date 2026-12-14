import { OperationalError, UserError } from '@n8n/errors';
import type { Collection, Filter, MongoClient, MongoClientOptions } from 'mongodb';

import {
	type ExternalMemoryRecordStore,
	type MemoryLockAcquireOptions,
	type MemoryLockReleaseOptions,
	type MemoryRecord,
	type MemoryRecordQuery,
	type MemoryRecordType,
} from './agent-memory-storage.interface';
import { BaseExternalMemoryStorage } from './base-external-memory-storage';

export interface MongoDbCredentialData {
	configurationType?: 'values' | 'connectionString';
	connectionString?: string;
	host?: string;
	port?: number;
	database?: string;
	user?: string;
	password?: string;
	tls?: boolean;
	ca?: string;
	cert?: string;
	key?: string;
	passphrase?: string;
}

export interface MongoDbMemoryStorageOptions {
	collectionName: string;
	databaseName?: string;
	credential: MongoDbCredentialData;
	/** Optional pre-built MongoClient (useful for tests). */
	client?: MongoClient;
}

interface MongoMemoryDocument {
	_id: string;
	agentId: string;
	recordType: string;
	recordId: string;
	scopeId: string;
	status: string | null;
	payload: Record<string, unknown>;
	createdAt: Date;
	updatedAt: Date;
}

const LOCK_RECORD_TYPE = 'lock';

export function buildMongoConnectionUri(cred: MongoDbCredentialData): string {
	if (cred.configurationType === 'connectionString' && cred.connectionString?.trim()) {
		return cred.connectionString.trim();
	}
	const host = cred.host?.trim() || 'localhost';
	const port = typeof cred.port === 'number' ? cred.port : 27017;
	const auth =
		cred.user && cred.password
			? `${encodeURIComponent(cred.user)}:${encodeURIComponent(cred.password)}@`
			: cred.user
				? `${encodeURIComponent(cred.user)}@`
				: '';
	const params = new URLSearchParams({ appname: 'n8n' });
	if (cred.tls) params.set('tls', 'true');
	return `mongodb://${auth}${host}:${port}/?${params.toString()}`;
}

export function sanitizeMongoErrorMessage(message: string): string {
	return message.replace(/(mongodb(?:\+srv)?:\/\/[^:\s/]+:)[^@\s/]+@/gi, '$1***@');
}

function docId(agentId: string, recordType: string, recordId: string): string {
	return `${agentId}:${recordType}:${recordId}`;
}

function isDuplicateKeyError(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		(error as { code?: unknown }).code === 11000
	);
}

export class MongoDbMemoryRecordStore implements ExternalMemoryRecordStore {
	readonly backendName = 'mongodb';

	private readonly collectionName: string;
	private readonly databaseName: string;
	private client: MongoClient | null;
	private readonly ownsClient: boolean;
	private collectionPromise: Promise<Collection<MongoMemoryDocument>> | null = null;

	constructor(private readonly options: MongoDbMemoryStorageOptions) {
		const collectionName = options.collectionName.trim();
		if (!collectionName) {
			throw new UserError('MongoDB collection name must not be empty.');
		}
		this.collectionName = collectionName;
		this.databaseName =
			options.databaseName?.trim() || options.credential.database?.trim() || 'n8n';
		this.client = options.client ?? null;
		this.ownsClient = !options.client;
	}

	private async getCollection(): Promise<Collection<MongoMemoryDocument>> {
		if (!this.collectionPromise) {
			this.collectionPromise = this.connectAndInit().catch((error) => {
				this.collectionPromise = null;
				const rawMessage = error instanceof Error ? error.message : String(error);
				throw new OperationalError(
					`Failed to connect to MongoDB agent memory collection "${this.collectionName}": ${sanitizeMongoErrorMessage(rawMessage)}`,
					{ cause: error },
				);
			});
		}
		return await this.collectionPromise;
	}

	private async connectAndInit(): Promise<Collection<MongoMemoryDocument>> {
		if (!this.client) {
			const { MongoClient: DriverMongoClient } = await import('mongodb');
			const uri = buildMongoConnectionUri(this.options.credential);
			const clientOptions: MongoClientOptions = {
				minPoolSize: 0,
				maxPoolSize: 5,
				maxIdleTimeMS: 30_000,
			};
			if (this.options.credential.tls) {
				clientOptions.tls = true;
			}
			this.client = new DriverMongoClient(uri, clientOptions);
			await this.client.connect();
		}

		const db = this.client.db(this.databaseName);
		const collection = db.collection<MongoMemoryDocument>(this.collectionName);
		await collection.createIndex(
			{ agentId: 1, recordType: 1, scopeId: 1, createdAt: 1 },
			{ background: true },
		);
		return collection;
	}

	async get<TPayload extends Record<string, unknown>>(
		agentId: string,
		recordType: MemoryRecordType,
		recordId: string,
	): Promise<MemoryRecord<TPayload> | null> {
		const collection = await this.getCollection();
		const doc = await collection.findOne({ _id: docId(agentId, recordType, recordId) });
		return doc ? this.toRecord<TPayload>(doc) : null;
	}

	async put<TPayload extends Record<string, unknown>>(
		record: MemoryRecord<TPayload>,
	): Promise<void> {
		const collection = await this.getCollection();
		const _id = docId(record.agentId, record.recordType, record.recordId);
		await collection.replaceOne(
			{ _id },
			{
				agentId: record.agentId,
				recordType: record.recordType,
				recordId: record.recordId,
				scopeId: record.scopeId,
				status: record.status ?? null,
				payload: record.payload,
				createdAt: record.createdAt,
				updatedAt: record.updatedAt,
			},
			{ upsert: true },
		);
	}

	async putMany<TPayload extends Record<string, unknown>>(
		records: Array<MemoryRecord<TPayload>>,
	): Promise<void> {
		if (records.length === 0) return;
		const collection = await this.getCollection();
		await collection.bulkWrite(
			records.map((record) => {
				const _id = docId(record.agentId, record.recordType, record.recordId);
				return {
					replaceOne: {
						filter: { _id },
						replacement: {
							_id,
							agentId: record.agentId,
							recordType: record.recordType,
							recordId: record.recordId,
							scopeId: record.scopeId,
							status: record.status ?? null,
							payload: record.payload,
							createdAt: record.createdAt,
							updatedAt: record.updatedAt,
						},
						upsert: true,
					},
				};
			}),
			{ ordered: false },
		);
	}

	async delete(agentId: string, recordType: MemoryRecordType, recordId: string): Promise<boolean> {
		const collection = await this.getCollection();
		const result = await collection.deleteOne({ _id: docId(agentId, recordType, recordId) });
		return result.deletedCount > 0;
	}

	async deleteMany(
		agentId: string,
		recordType: MemoryRecordType,
		recordIds: string[],
	): Promise<void> {
		if (recordIds.length === 0) return;
		const collection = await this.getCollection();
		await collection.deleteMany({
			_id: { $in: recordIds.map((id) => docId(agentId, recordType, id)) },
		});
	}

	async query<TPayload extends Record<string, unknown>>(
		query: MemoryRecordQuery,
	): Promise<Array<MemoryRecord<TPayload>>> {
		const collection = await this.getCollection();
		const filter: Filter<MongoMemoryDocument> = {
			agentId: query.agentId,
			recordType: query.recordType,
		};

		if (query.scopeId !== undefined) {
			filter.scopeId = query.scopeId;
		}
		if (query.scopeIds !== undefined) {
			if (query.scopeIds.length === 0) return [];
			filter.scopeId = { $in: query.scopeIds };
		}
		if (query.recordIds !== undefined) {
			if (query.recordIds.length === 0) return [];
			filter.recordId = { $in: query.recordIds };
		}
		if (query.status !== undefined) {
			filter.status = query.status;
		}
		if (query.statuses !== undefined) {
			if (query.statuses.length === 0) return [];
			filter.status = { $in: query.statuses };
		}

		const docs = await collection.find(filter).sort({ createdAt: 1, recordId: 1 }).toArray();

		return docs.map((doc) => this.toRecord<TPayload>(doc));
	}

	async acquireLock(opts: MemoryLockAcquireOptions): Promise<{ heldUntil: Date } | null> {
		const collection = await this.getCollection();
		const now = new Date();
		const heldUntil = new Date(now.getTime() + opts.ttlMs);
		const _id = docId(opts.agentId, LOCK_RECORD_TYPE, opts.lockKey);

		try {
			const updated = await collection.findOneAndUpdate(
				{
					_id,
					$or: [
						{ 'payload.holderId': opts.holderId },
						{ 'payload.heldUntil': { $lte: now.toISOString() } },
					],
				},
				{
					$set: {
						agentId: opts.agentId,
						recordType: LOCK_RECORD_TYPE,
						recordId: opts.lockKey,
						scopeId: opts.lockKey,
						status: 'locked',
						payload: {
							holderId: opts.holderId,
							heldUntil: heldUntil.toISOString(),
						},
						updatedAt: now,
					},
					$setOnInsert: {
						createdAt: now,
					},
				},
				{ upsert: true, returnDocument: 'after' },
			);
			return updated ? { heldUntil } : null;
		} catch (error) {
			// Duplicate key means another holder currently holds an unexpired lock.
			if (isDuplicateKeyError(error)) return null;
			throw error;
		}
	}

	async releaseLock(opts: MemoryLockReleaseOptions): Promise<void> {
		const collection = await this.getCollection();
		await collection.deleteOne({
			_id: docId(opts.agentId, LOCK_RECORD_TYPE, opts.lockKey),
			'payload.holderId': opts.holderId,
		});
	}

	async close(): Promise<void> {
		if (this.ownsClient && this.client) {
			const client = this.client;
			this.client = null;
			this.collectionPromise = null;
			await client.close();
		}
	}

	private toRecord<TPayload extends Record<string, unknown>>(
		doc: MongoMemoryDocument,
	): MemoryRecord<TPayload> {
		return {
			agentId: doc.agentId,
			recordType: doc.recordType as MemoryRecordType,
			recordId: doc.recordId,
			scopeId: doc.scopeId,
			status: doc.status,
			payload: doc.payload as TPayload,
			createdAt: doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt),
			updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt : new Date(doc.updatedAt),
		};
	}
}

export class MongoDbMemoryStorage extends BaseExternalMemoryStorage {
	constructor(agentId: string, options: MongoDbMemoryStorageOptions) {
		super(agentId, new MongoDbMemoryRecordStore(options), {
			storage: 'mongodb',
			collectionName: options.collectionName,
			...(options.databaseName ? { databaseName: options.databaseName } : {}),
		});
	}
}

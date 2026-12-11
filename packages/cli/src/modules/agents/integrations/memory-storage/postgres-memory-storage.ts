import { OperationalError, UserError } from '@n8n/errors';
import type { Pool, PoolConfig } from 'pg';

import {
	type ExternalMemoryRecordStore,
	type MemoryLockAcquireOptions,
	type MemoryLockReleaseOptions,
	type MemoryRecord,
	type MemoryRecordQuery,
	type MemoryRecordType,
} from './agent-memory-storage.interface';
import { BaseExternalMemoryStorage } from './base-external-memory-storage';

export interface PostgresCredentialData {
	host?: string;
	port?: number;
	database?: string;
	user?: string;
	password?: string;
	maxConnections?: number;
	ssl?: 'allow' | 'disable' | 'require' | boolean;
	allowUnauthorizedCerts?: boolean;
	caCertificate?: string;
	clientCertificate?: string;
	clientPrivateKey?: string;
}

export interface PostgresMemoryStorageOptions {
	tableName: string;
	credential: PostgresCredentialData;
	/** Optional pre-built pg Pool (useful for tests or shared pools). */
	pool?: Pool;
}

const SQL_IDENTIFIER_SEGMENT = /^[A-Za-z_][A-Za-z0-9_$]*$/;

/**
 * Validates a Postgres table name (`table` or `schema.table`) so DDL/DML interpolation
 * cannot be used for SQL injection. Mirrors `MemoryPostgresChat`.
 */
export function isSafeQualifiedSqlIdentifier(identifier: string): boolean {
	const trimmed = identifier.trim();
	if (!trimmed) return false;
	const parts = trimmed.split('.');
	if (parts.length > 2) return false;
	return parts.every((part) => SQL_IDENTIFIER_SEGMENT.test(part));
}

export function escapeQualifiedSqlIdentifier(identifier: string): string {
	if (!isSafeQualifiedSqlIdentifier(identifier)) {
		throw new UserError(
			`Invalid Postgres table name "${identifier}". Use letters, numbers, underscores, and an optional schema prefix (e.g. "public.n8n_agent_memory").`,
		);
	}
	return identifier
		.trim()
		.split('.')
		.map((part) => `"${part.replace(/"/g, '""')}"`)
		.join('.');
}

function buildPgPoolConfig(cred: PostgresCredentialData): PoolConfig {
	const config: PoolConfig = {
		host: cred.host ?? 'localhost',
		port: typeof cred.port === 'number' ? cred.port : 5432,
		database: cred.database,
		user: cred.user,
		password: cred.password,
		max:
			typeof cred.maxConnections === 'number' && cred.maxConnections > 0 ? cred.maxConnections : 10,
	};

	const sslMode = cred.ssl;
	if (sslMode === 'disable' || sslMode === false) {
		config.ssl = false;
	} else if (
		sslMode === 'require' ||
		sslMode === true ||
		cred.allowUnauthorizedCerts ||
		cred.caCertificate ||
		cred.clientCertificate ||
		cred.clientPrivateKey
	) {
		config.ssl = {
			rejectUnauthorized: !cred.allowUnauthorizedCerts,
			...(cred.caCertificate ? { ca: cred.caCertificate } : {}),
			...(cred.clientCertificate ? { cert: cred.clientCertificate } : {}),
			...(cred.clientPrivateKey ? { key: cred.clientPrivateKey } : {}),
		};
	}

	return config;
}

interface PostgresMemoryRow {
	agent_id: string;
	record_type: string;
	record_id: string;
	scope_id: string;
	status: string | null;
	payload: Record<string, unknown>;
	created_at: Date | string;
	updated_at: Date | string;
}

const LOCK_RECORD_TYPE = 'lock';

export class PostgresMemoryRecordStore implements ExternalMemoryRecordStore {
	readonly backendName = 'postgres';

	private readonly quotedTable: string;
	private readonly indexName: string;
	private pool: Pool | null;
	private readonly ownsPool: boolean;
	private schemaReadyPromise: Promise<void> | null = null;

	constructor(private readonly options: PostgresMemoryStorageOptions) {
		this.quotedTable = escapeQualifiedSqlIdentifier(options.tableName);
		const safeIndexSuffix = options.tableName.trim().replace(/[^A-Za-z0-9_]/g, '_');
		this.indexName = `"idx_${safeIndexSuffix}_scope"`;
		this.pool = options.pool ?? null;
		this.ownsPool = !options.pool;
	}

	private async getPool(): Promise<Pool> {
		if (!this.pool) {
			const { Pool: PgPool } = await import('pg');
			this.pool = new PgPool(buildPgPoolConfig(this.options.credential));
		}
		if (!this.schemaReadyPromise) {
			this.schemaReadyPromise = this.ensureSchema(this.pool).catch((error) => {
				this.schemaReadyPromise = null;
				throw new OperationalError(
					`Failed to initialize Postgres agent memory table "${this.options.tableName}": ${error instanceof Error ? error.message : String(error)}`,
					{ cause: error },
				);
			});
		}
		await this.schemaReadyPromise;
		return this.pool;
	}

	private async ensureSchema(pool: Pool): Promise<void> {
		await pool.query(`
			CREATE TABLE IF NOT EXISTS ${this.quotedTable} (
				agent_id    VARCHAR(64)  NOT NULL,
				record_type VARCHAR(32)  NOT NULL,
				record_id   VARCHAR(255) NOT NULL,
				scope_id    VARCHAR(255) NOT NULL DEFAULT '',
				status      VARCHAR(32)  NULL,
				payload     JSONB        NOT NULL,
				created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
				updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
				PRIMARY KEY (agent_id, record_type, record_id)
			)
		`);
		await pool.query(`
			CREATE INDEX IF NOT EXISTS ${this.indexName}
			ON ${this.quotedTable} (agent_id, record_type, scope_id, created_at)
		`);
	}

	async get<TPayload extends Record<string, unknown>>(
		agentId: string,
		recordType: MemoryRecordType,
		recordId: string,
	): Promise<MemoryRecord<TPayload> | null> {
		const pool = await this.getPool();
		const result = await pool.query<PostgresMemoryRow>(
			`SELECT agent_id, record_type, record_id, scope_id, status, payload, created_at, updated_at
			 FROM ${this.quotedTable}
			 WHERE agent_id = $1 AND record_type = $2 AND record_id = $3`,
			[agentId, recordType, recordId],
		);
		const row = result.rows[0];
		return row ? this.toRecord<TPayload>(row) : null;
	}

	async put<TPayload extends Record<string, unknown>>(
		record: MemoryRecord<TPayload>,
	): Promise<void> {
		const pool = await this.getPool();
		await pool.query(
			`INSERT INTO ${this.quotedTable}
				(agent_id, record_type, record_id, scope_id, status, payload, created_at, updated_at)
			 VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
			 ON CONFLICT (agent_id, record_type, record_id) DO UPDATE SET
				scope_id   = EXCLUDED.scope_id,
				status     = EXCLUDED.status,
				payload    = EXCLUDED.payload,
				updated_at = EXCLUDED.updated_at`,
			[
				record.agentId,
				record.recordType,
				record.recordId,
				record.scopeId,
				record.status ?? null,
				JSON.stringify(record.payload),
				record.createdAt,
				record.updatedAt,
			],
		);
	}

	async putMany<TPayload extends Record<string, unknown>>(
		records: Array<MemoryRecord<TPayload>>,
	): Promise<void> {
		if (records.length === 0) return;
		const pool = await this.getPool();
		const client = await pool.connect();
		try {
			await client.query('BEGIN');
			for (const record of records) {
				await client.query(
					`INSERT INTO ${this.quotedTable}
						(agent_id, record_type, record_id, scope_id, status, payload, created_at, updated_at)
					 VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
					 ON CONFLICT (agent_id, record_type, record_id) DO UPDATE SET
						scope_id   = EXCLUDED.scope_id,
						status     = EXCLUDED.status,
						payload    = EXCLUDED.payload,
						updated_at = EXCLUDED.updated_at`,
					[
						record.agentId,
						record.recordType,
						record.recordId,
						record.scopeId,
						record.status ?? null,
						JSON.stringify(record.payload),
						record.createdAt,
						record.updatedAt,
					],
				);
			}
			await client.query('COMMIT');
		} catch (error) {
			await client.query('ROLLBACK');
			throw error;
		} finally {
			client.release();
		}
	}

	async delete(agentId: string, recordType: MemoryRecordType, recordId: string): Promise<boolean> {
		const pool = await this.getPool();
		const result = await pool.query(
			`DELETE FROM ${this.quotedTable}
			 WHERE agent_id = $1 AND record_type = $2 AND record_id = $3`,
			[agentId, recordType, recordId],
		);
		return (result.rowCount ?? 0) > 0;
	}

	async deleteMany(
		agentId: string,
		recordType: MemoryRecordType,
		recordIds: string[],
	): Promise<void> {
		if (recordIds.length === 0) return;
		const pool = await this.getPool();
		await pool.query(
			`DELETE FROM ${this.quotedTable}
			 WHERE agent_id = $1 AND record_type = $2 AND record_id = ANY($3::text[])`,
			[agentId, recordType, recordIds],
		);
	}

	async query<TPayload extends Record<string, unknown>>(
		query: MemoryRecordQuery,
	): Promise<Array<MemoryRecord<TPayload>>> {
		const pool = await this.getPool();
		const conditions = ['agent_id = $1', 'record_type = $2'];
		const params: unknown[] = [query.agentId, query.recordType];

		if (query.scopeId !== undefined) {
			params.push(query.scopeId);
			conditions.push(`scope_id = $${params.length}`);
		}
		if (query.scopeIds !== undefined) {
			if (query.scopeIds.length === 0) return [];
			params.push(query.scopeIds);
			conditions.push(`scope_id = ANY($${params.length}::text[])`);
		}
		if (query.recordIds !== undefined) {
			if (query.recordIds.length === 0) return [];
			params.push(query.recordIds);
			conditions.push(`record_id = ANY($${params.length}::text[])`);
		}
		if (query.status !== undefined) {
			params.push(query.status);
			conditions.push(`status = $${params.length}`);
		}
		if (query.statuses !== undefined) {
			if (query.statuses.length === 0) return [];
			params.push(query.statuses);
			conditions.push(`status = ANY($${params.length}::text[])`);
		}

		const result = await pool.query<PostgresMemoryRow>(
			`SELECT agent_id, record_type, record_id, scope_id, status, payload, created_at, updated_at
			 FROM ${this.quotedTable}
			 WHERE ${conditions.join(' AND ')}
			 ORDER BY created_at ASC, record_id ASC`,
			params,
		);

		return result.rows.map((row) => this.toRecord<TPayload>(row));
	}

	async acquireLock(opts: MemoryLockAcquireOptions): Promise<{ heldUntil: Date } | null> {
		const pool = await this.getPool();
		const now = new Date();
		const heldUntil = new Date(now.getTime() + opts.ttlMs);
		const payload = JSON.stringify({
			holderId: opts.holderId,
			heldUntil: heldUntil.toISOString(),
		});

		const result = await pool.query(
			`INSERT INTO ${this.quotedTable}
				(agent_id, record_type, record_id, scope_id, status, payload, created_at, updated_at)
			 VALUES ($1, $2, $3, $3, 'locked', $4::jsonb, $5, $5)
			 ON CONFLICT (agent_id, record_type, record_id) DO UPDATE SET
				payload    = EXCLUDED.payload,
				updated_at = EXCLUDED.updated_at
			 WHERE ${this.quotedTable}.payload->>'holderId' = $6
				OR (${this.quotedTable}.payload->>'heldUntil')::timestamptz <= $5
			 RETURNING record_id`,
			[opts.agentId, LOCK_RECORD_TYPE, opts.lockKey, payload, now, opts.holderId],
		);

		return (result.rowCount ?? 0) > 0 ? { heldUntil } : null;
	}

	async releaseLock(opts: MemoryLockReleaseOptions): Promise<void> {
		const pool = await this.getPool();
		await pool.query(
			`DELETE FROM ${this.quotedTable}
			 WHERE agent_id = $1
				AND record_type = $2
				AND record_id = $3
				AND payload->>'holderId' = $4`,
			[opts.agentId, LOCK_RECORD_TYPE, opts.lockKey, opts.holderId],
		);
	}

	async close(): Promise<void> {
		if (this.ownsPool && this.pool) {
			const pool = this.pool;
			this.pool = null;
			this.schemaReadyPromise = null;
			await pool.end();
		}
	}

	private toRecord<TPayload extends Record<string, unknown>>(
		row: PostgresMemoryRow,
	): MemoryRecord<TPayload> {
		return {
			agentId: row.agent_id,
			recordType: row.record_type as MemoryRecordType,
			recordId: row.record_id,
			scopeId: row.scope_id,
			status: row.status,
			payload: row.payload as TPayload,
			createdAt: row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
			updatedAt: row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at),
		};
	}
}

export class PostgresMemoryStorage extends BaseExternalMemoryStorage {
	constructor(agentId: string, options: PostgresMemoryStorageOptions) {
		super(agentId, new PostgresMemoryRecordStore(options), {
			storage: 'postgres',
			tableName: options.tableName,
		});
	}
}

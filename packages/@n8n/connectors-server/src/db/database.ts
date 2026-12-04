import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS user (
	id TEXT PRIMARY KEY,
	email TEXT NOT NULL UNIQUE,
	password_hash TEXT NOT NULL,
	role TEXT NOT NULL,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session (
	token_hash TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
	expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS registry_endpoint (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	url TEXT NOT NULL,
	priority INTEGER NOT NULL,
	enabled INTEGER NOT NULL,
	built_in INTEGER NOT NULL,
	last_fetched_at TEXT,
	last_error TEXT,
	entry_errors TEXT NOT NULL DEFAULT '[]',
	entries TEXT NOT NULL DEFAULT '[]',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS connection (
	id TEXT PRIMARY KEY,
	owner_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
	integration_slug TEXT NOT NULL,
	auth_method_id TEXT NOT NULL,
	name TEXT NOT NULL,
	data TEXT NOT NULL,
	source TEXT NOT NULL,
	source_instance_id TEXT,
	source_credential_id TEXT,
	source_credential_name TEXT,
	last_tested_at TEXT,
	last_test_status TEXT,
	last_test_error TEXT,
	is_active INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS n8n_instance (
	id TEXT PRIMARY KEY,
	owner_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	url TEXT NOT NULL,
	-- The encrypted API key, or the encrypted OAuth client and tokens.
	api_key TEXT NOT NULL,
	auth_type TEXT NOT NULL DEFAULT 'apiKey',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tool_setting (
	user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
	integration_slug TEXT NOT NULL,
	tool_key TEXT NOT NULL,
	enabled INTEGER NOT NULL,
	PRIMARY KEY (user_id, integration_slug, tool_key)
);

CREATE TABLE IF NOT EXISTS connect_link (
	code_hash TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
	integration_slug TEXT NOT NULL,
	expires_at TEXT NOT NULL,
	used_at TEXT
);

CREATE TABLE IF NOT EXISTS oauth_client (
	client_id TEXT PRIMARY KEY,
	data TEXT NOT NULL,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_request (
	id TEXT PRIMARY KEY,
	client_id TEXT NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
	redirect_uri TEXT NOT NULL,
	state TEXT,
	code_challenge TEXT NOT NULL,
	resource TEXT,
	expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_code (
	code_hash TEXT PRIMARY KEY,
	client_id TEXT NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
	user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
	redirect_uri TEXT NOT NULL,
	code_challenge TEXT NOT NULL,
	resource TEXT,
	expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_token (
	token_hash TEXT PRIMARY KEY,
	kind TEXT NOT NULL,
	client_id TEXT NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
	user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
	resource TEXT,
	expires_at TEXT NOT NULL,
	created_at TEXT NOT NULL,
	last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS personal_token (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	hash TEXT NOT NULL UNIQUE,
	prefix TEXT NOT NULL,
	created_at TEXT NOT NULL,
	last_used_at TEXT,
	revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS tool_call_log (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
	agent_name TEXT NOT NULL,
	tool TEXT NOT NULL,
	integration_slug TEXT,
	connection_id TEXT,
	status TEXT NOT NULL,
	duration_ms INTEGER NOT NULL,
	error TEXT,
	created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS tool_call_log_created_at ON tool_call_log (created_at);

-- A sign-in to an upstream MCP server that waits for the OAuth callback.
CREATE TABLE IF NOT EXISTS upstream_oauth_flow (
	state_hash TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
	-- 'integration': a connection. 'n8nInstance': an n8n instance at target_url.
	kind TEXT NOT NULL DEFAULT 'integration',
	target_url TEXT,
	-- The n8n instance that signs in again.
	instance_id TEXT,
	integration_slug TEXT NOT NULL,
	auth_method_id TEXT NOT NULL,
	name TEXT,
	connect_link_hash TEXT,
	return_path TEXT NOT NULL,
	data TEXT NOT NULL,
	expires_at TEXT NOT NULL
);

-- One dynamic client registration for each upstream MCP server, shared by all users.
CREATE TABLE IF NOT EXISTS upstream_oauth_client (
	key TEXT PRIMARY KEY,
	data TEXT NOT NULL,
	created_at TEXT NOT NULL
);

-- The last tool list of each upstream MCP server, so agents can find its tools before they connect.
CREATE TABLE IF NOT EXISTS upstream_tool_cache (
	integration_slug TEXT PRIMARY KEY,
	mcp_url TEXT NOT NULL,
	tools TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
`;

const SCHEMA_VERSION = 4;

export type Row = Record<string, unknown>;

/** A small wrapper around `node:sqlite`, so the rest of the code works with plain rows. */
export class Database {
	private readonly db: DatabaseSync;

	constructor(path: string) {
		this.db = new DatabaseSync(path);
		this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
		this.migrate();
		this.db.exec(SCHEMA);
		this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
	}

	/**
	 * Upgrades an older data directory. Version 1 had toolsets. Version 2 had a
	 * default connection, which is now the active connection. Version 3 had n8n
	 * instances with API keys only.
	 */
	private migrate() {
		const version = num(this.get('PRAGMA user_version') ?? { user_version: 0 }, 'user_version');
		if (version < 3) this.migrateToV3(version);
		if (version < 4) {
			this.addColumn('n8n_instance', 'auth_type', "TEXT NOT NULL DEFAULT 'apiKey'");
			this.addColumn('upstream_oauth_flow', 'kind', "TEXT NOT NULL DEFAULT 'integration'");
			this.addColumn('upstream_oauth_flow', 'target_url', 'TEXT');
			this.addColumn('upstream_oauth_flow', 'instance_id', 'TEXT');
		}
	}

	/** Adds a column to an existing table. A missing table gets it from the schema. */
	private addColumn(table: string, column: string, definition: string) {
		const columns = this.all(`PRAGMA table_info(${table})`).map((row) => row.name);
		if (columns.length > 0 && !columns.includes(column)) {
			this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
		}
	}

	private migrateToV3(version: number) {
		if (version < 2) {
			this.db.exec(
				'DROP TABLE IF EXISTS toolset_token; DROP TABLE IF EXISTS toolset; DROP TABLE IF EXISTS tool_call_log;',
			);
		}
		const columns = this.all('PRAGMA table_info(connection)').map((row) => row.name);
		if (columns.length === 0 || columns.includes('is_active')) return;
		if (columns.includes('is_default')) {
			this.db.exec('ALTER TABLE connection RENAME COLUMN is_default TO is_active');
		} else {
			// Version 1 had no default, so the oldest connection of each integration becomes active.
			this.db.exec(`ALTER TABLE connection ADD COLUMN is_active INTEGER NOT NULL DEFAULT 0;
				UPDATE connection SET is_active = 1 WHERE id IN (
					SELECT id FROM connection c WHERE created_at = (
						SELECT MIN(created_at) FROM connection
						WHERE owner_id = c.owner_id AND integration_slug = c.integration_slug));`);
		}
	}

	all(sql: string, ...params: SQLInputValue[]): Row[] {
		return this.db.prepare(sql).all(...params);
	}

	get(sql: string, ...params: SQLInputValue[]): Row | undefined {
		return this.db.prepare(sql).get(...params);
	}

	run(sql: string, ...params: SQLInputValue[]): number {
		return Number(this.db.prepare(sql).run(...params).changes);
	}

	close() {
		this.db.close();
	}
}

export function str(row: Row, key: string): string {
	const value = row[key];
	if (typeof value !== 'string') throw new Error(`Column "${key}" is not a string`);
	return value;
}

export function optStr(row: Row, key: string): string | null {
	const value = row[key];
	return typeof value === 'string' ? value : null;
}

export function num(row: Row, key: string): number {
	const value = row[key];
	if (typeof value === 'number') return value;
	if (typeof value === 'bigint') return Number(value);
	throw new Error(`Column "${key}" is not a number`);
}

export function bool(row: Row, key: string): boolean {
	return num(row, key) !== 0;
}

export function now(): string {
	return new Date().toISOString();
}

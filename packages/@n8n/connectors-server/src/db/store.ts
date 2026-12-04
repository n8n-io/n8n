import { z } from 'zod';

import { generateId } from '../crypto';
import { bool, type Database, num, now, optStr, type Row, str } from './database';

export interface User {
	id: string;
	email: string;
	passwordHash: string;
	role: 'owner' | 'member';
}

export interface RegistryEndpoint {
	id: string;
	name: string;
	url: string;
	priority: number;
	enabled: boolean;
	builtIn: boolean;
	lastFetchedAt: string | null;
	lastError: string | null;
	entryErrors: Array<{ slug: string; message: string }>;
	/** Raw registry entries from the last successful fetch. They are checked again when loaded. */
	entries: unknown[];
	createdAt: string;
}

export interface Connection {
	id: string;
	ownerId: string;
	integrationSlug: string;
	authMethodId: string;
	name: string;
	encryptedData: string;
	source: 'manual' | 'n8n';
	sourceInstanceId: string | null;
	sourceCredentialId: string | null;
	sourceCredentialName: string | null;
	lastTestedAt: string | null;
	lastTestStatus: 'ok' | 'error' | null;
	lastTestError: string | null;
	isActive: boolean;
	createdAt: string;
}

export interface N8nInstance {
	id: string;
	ownerId: string;
	name: string;
	url: string;
	authType: 'apiKey' | 'oauth';
	/** The encrypted API key, or the encrypted OAuth client and tokens. */
	encryptedData: string;
	createdAt: string;
}

export interface ToolCall {
	id: string;
	userId: string;
	agentName: string;
	tool: string;
	integrationSlug: string | null;
	connectionId: string | null;
	status: 'success' | 'error';
	durationMs: number;
	error: string | null;
	createdAt: string;
}

export interface ConnectLink {
	userId: string;
	integrationSlug: string;
	expiresAt: string;
	usedAt: string | null;
}

export interface OAuthRequest {
	id: string;
	clientId: string;
	redirectUri: string;
	state: string | null;
	codeChallenge: string;
	resource: string | null;
	expiresAt: string;
}

export interface OAuthCode {
	clientId: string;
	userId: string;
	redirectUri: string;
	codeChallenge: string;
	resource: string | null;
	expiresAt: string;
}

export interface OAuthToken {
	kind: 'access' | 'refresh';
	clientId: string;
	userId: string;
	resource: string | null;
	expiresAt: string;
}

export interface PersonalToken {
	id: string;
	userId: string;
	name: string;
	prefix: string;
	createdAt: string;
	lastUsedAt: string | null;
}

export interface UpstreamOAuthFlow {
	userId: string;
	/** `integration`: a connection. `n8nInstance`: an n8n instance at `targetUrl`. */
	kind: 'integration' | 'n8nInstance';
	targetUrl: string | null;
	/** The n8n instance that signs in again. */
	instanceId: string | null;
	integrationSlug: string;
	authMethodId: string;
	name: string | null;
	connectLinkHash: string | null;
	returnPath: string;
	/** The encrypted OAuth client and PKCE code verifier of the flow. */
	encryptedData: string;
	expiresAt: string;
}

/** An OAuth client with active tokens for a user. */
export interface UserAgent {
	clientId: string;
	clientData: string;
	connectedAt: string;
	lastUsedAt: string | null;
}

const entryErrorsSchema = z.array(z.object({ slug: z.string(), message: z.string() }));

function json<T>(schema: z.ZodType<T>, row: Row, key: string): T {
	return schema.parse(JSON.parse(str(row, key)));
}

function toUser(row: Row): User {
	const role = str(row, 'role');
	return {
		id: str(row, 'id'),
		email: str(row, 'email'),
		passwordHash: str(row, 'password_hash'),
		role: role === 'owner' ? 'owner' : 'member',
	};
}

function toEndpoint(row: Row): RegistryEndpoint {
	return {
		id: str(row, 'id'),
		name: str(row, 'name'),
		url: str(row, 'url'),
		priority: num(row, 'priority'),
		enabled: bool(row, 'enabled'),
		builtIn: bool(row, 'built_in'),
		lastFetchedAt: optStr(row, 'last_fetched_at'),
		lastError: optStr(row, 'last_error'),
		entryErrors: json(entryErrorsSchema, row, 'entry_errors'),
		entries: json(z.array(z.unknown()), row, 'entries'),
		createdAt: str(row, 'created_at'),
	};
}

function toConnection(row: Row): Connection {
	const status = optStr(row, 'last_test_status');
	return {
		id: str(row, 'id'),
		ownerId: str(row, 'owner_id'),
		integrationSlug: str(row, 'integration_slug'),
		authMethodId: str(row, 'auth_method_id'),
		name: str(row, 'name'),
		encryptedData: str(row, 'data'),
		source: str(row, 'source') === 'n8n' ? 'n8n' : 'manual',
		sourceInstanceId: optStr(row, 'source_instance_id'),
		sourceCredentialId: optStr(row, 'source_credential_id'),
		sourceCredentialName: optStr(row, 'source_credential_name'),
		lastTestedAt: optStr(row, 'last_tested_at'),
		lastTestStatus: status === 'ok' || status === 'error' ? status : null,
		lastTestError: optStr(row, 'last_test_error'),
		isActive: bool(row, 'is_active'),
		createdAt: str(row, 'created_at'),
	};
}

function toInstance(row: Row): N8nInstance {
	return {
		id: str(row, 'id'),
		ownerId: str(row, 'owner_id'),
		name: str(row, 'name'),
		url: str(row, 'url'),
		authType: str(row, 'auth_type') === 'oauth' ? 'oauth' : 'apiKey',
		encryptedData: str(row, 'api_key'),
		createdAt: str(row, 'created_at'),
	};
}

function toToolCall(row: Row): ToolCall {
	return {
		id: str(row, 'id'),
		userId: str(row, 'user_id'),
		agentName: str(row, 'agent_name'),
		tool: str(row, 'tool'),
		integrationSlug: optStr(row, 'integration_slug'),
		connectionId: optStr(row, 'connection_id'),
		status: str(row, 'status') === 'success' ? 'success' : 'error',
		durationMs: num(row, 'duration_ms'),
		error: optStr(row, 'error'),
		createdAt: str(row, 'created_at'),
	};
}

function toPersonalToken(row: Row): PersonalToken {
	return {
		id: str(row, 'id'),
		userId: str(row, 'user_id'),
		name: str(row, 'name'),
		prefix: str(row, 'prefix'),
		createdAt: str(row, 'created_at'),
		lastUsedAt: optStr(row, 'last_used_at'),
	};
}

/** All persistence of the server. Every method is a named use case with plain parameters. */
export class Store {
	constructor(private readonly db: Database) {}

	// ---- Users and sessions ----

	countUsers(): number {
		return num(this.db.get('SELECT COUNT(*) AS n FROM user') ?? { n: 0 }, 'n');
	}

	createUser(email: string, passwordHash: string, role: User['role']): User {
		const id = generateId();
		this.db.run(
			'INSERT INTO user (id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)',
			id,
			email,
			passwordHash,
			role,
			now(),
		);
		return { id, email, passwordHash, role };
	}

	findUserByEmail(email: string): User | undefined {
		const row = this.db.get('SELECT * FROM user WHERE email = ?', email);
		return row ? toUser(row) : undefined;
	}

	findUserById(id: string): User | undefined {
		const row = this.db.get('SELECT * FROM user WHERE id = ?', id);
		return row ? toUser(row) : undefined;
	}

	createSession(tokenHash: string, userId: string, expiresAt: string) {
		this.db.run(
			'INSERT INTO session (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
			tokenHash,
			userId,
			expiresAt,
		);
	}

	findSessionUser(tokenHash: string): User | undefined {
		const row = this.db.get(
			'SELECT user.* FROM session JOIN user ON user.id = session.user_id WHERE session.token_hash = ? AND session.expires_at > ?',
			tokenHash,
			now(),
		);
		return row ? toUser(row) : undefined;
	}

	deleteSession(tokenHash: string) {
		this.db.run('DELETE FROM session WHERE token_hash = ?', tokenHash);
	}

	// ---- Registry endpoints ----

	listEndpoints(): RegistryEndpoint[] {
		return this.db
			.all('SELECT * FROM registry_endpoint ORDER BY priority ASC, created_at ASC')
			.map(toEndpoint);
	}

	findEndpoint(id: string): RegistryEndpoint | undefined {
		const row = this.db.get('SELECT * FROM registry_endpoint WHERE id = ?', id);
		return row ? toEndpoint(row) : undefined;
	}

	createEndpoint(input: {
		id?: string;
		name: string;
		url: string;
		priority: number;
		builtIn: boolean;
	}): RegistryEndpoint {
		const id = input.id ?? generateId();
		this.db.run(
			'INSERT INTO registry_endpoint (id, name, url, priority, enabled, built_in, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
			id,
			input.name,
			input.url,
			input.priority,
			input.builtIn ? 1 : 0,
			now(),
		);
		const created = this.findEndpoint(id);
		if (!created) throw new Error('Failed to create the registry endpoint');
		return created;
	}

	updateEndpoint(
		id: string,
		changes: Partial<Pick<RegistryEndpoint, 'name' | 'url' | 'priority' | 'enabled'>>,
	) {
		const current = this.findEndpoint(id);
		if (!current) return;
		const next = { ...current, ...changes };
		this.db.run(
			'UPDATE registry_endpoint SET name = ?, url = ?, priority = ?, enabled = ? WHERE id = ?',
			next.name,
			next.url,
			next.priority,
			next.enabled ? 1 : 0,
			id,
		);
	}

	saveEndpointFetch(
		id: string,
		result:
			| { ok: true; entries: unknown[]; entryErrors: RegistryEndpoint['entryErrors'] }
			| { ok: false; error: string },
	) {
		if (result.ok) {
			this.db.run(
				'UPDATE registry_endpoint SET last_fetched_at = ?, last_error = NULL, entries = ?, entry_errors = ? WHERE id = ?',
				now(),
				JSON.stringify(result.entries),
				JSON.stringify(result.entryErrors),
				id,
			);
		} else {
			// Keep the entries of the last successful fetch, so a short outage does not empty the catalog.
			this.db.run(
				'UPDATE registry_endpoint SET last_fetched_at = ?, last_error = ? WHERE id = ?',
				now(),
				result.error,
				id,
			);
		}
	}

	deleteEndpoint(id: string) {
		this.db.run('DELETE FROM registry_endpoint WHERE id = ? AND built_in = 0', id);
	}

	// ---- Connections ----

	listConnections(ownerId: string): Connection[] {
		return this.db
			.all('SELECT * FROM connection WHERE owner_id = ? ORDER BY created_at ASC', ownerId)
			.map(toConnection);
	}

	findConnection(ownerId: string, id: string): Connection | undefined {
		const row = this.db.get('SELECT * FROM connection WHERE id = ? AND owner_id = ?', id, ownerId);
		return row ? toConnection(row) : undefined;
	}

	findConnectionBySource(
		ownerId: string,
		instanceId: string,
		credentialId: string,
	): Connection | undefined {
		const row = this.db.get(
			'SELECT * FROM connection WHERE owner_id = ? AND source_instance_id = ? AND source_credential_id = ?',
			ownerId,
			instanceId,
			credentialId,
		);
		return row ? toConnection(row) : undefined;
	}

	createConnection(input: {
		ownerId: string;
		integrationSlug: string;
		authMethodId: string;
		name: string;
		encryptedData: string;
		source: Connection['source'];
		sourceInstanceId?: string;
		sourceCredentialId?: string;
		sourceCredentialName?: string;
	}): Connection {
		const id = generateId();
		this.db.run(
			`INSERT INTO connection (id, owner_id, integration_slug, auth_method_id, name, data, source,
				source_instance_id, source_credential_id, source_credential_name, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id,
			input.ownerId,
			input.integrationSlug,
			input.authMethodId,
			input.name,
			input.encryptedData,
			input.source,
			input.sourceInstanceId ?? null,
			input.sourceCredentialId ?? null,
			input.sourceCredentialName ?? null,
			now(),
		);
		const created = this.findConnection(input.ownerId, id);
		if (!created) throw new Error('Failed to create the connection');
		return created;
	}

	updateConnection(
		ownerId: string,
		id: string,
		changes: { name?: string; encryptedData?: string; sourceCredentialName?: string },
	) {
		const current = this.findConnection(ownerId, id);
		if (!current) return;
		this.db.run(
			'UPDATE connection SET name = ?, data = ?, source_credential_name = ? WHERE id = ? AND owner_id = ?',
			changes.name ?? current.name,
			changes.encryptedData ?? current.encryptedData,
			changes.sourceCredentialName ?? current.sourceCredentialName,
			id,
			ownerId,
		);
	}

	saveConnectionTest(id: string, ok: boolean, error: string | null) {
		this.db.run(
			'UPDATE connection SET last_tested_at = ?, last_test_status = ?, last_test_error = ? WHERE id = ?',
			now(),
			ok ? 'ok' : 'error',
			error,
			id,
		);
	}

	deleteConnection(ownerId: string, id: string): boolean {
		return this.db.run('DELETE FROM connection WHERE id = ? AND owner_id = ?', id, ownerId) > 0;
	}

	// ---- n8n instances ----

	listInstances(ownerId: string): N8nInstance[] {
		return this.db
			.all('SELECT * FROM n8n_instance WHERE owner_id = ? ORDER BY created_at ASC', ownerId)
			.map(toInstance);
	}

	findInstance(ownerId: string, id: string): N8nInstance | undefined {
		const row = this.db.get(
			'SELECT * FROM n8n_instance WHERE id = ? AND owner_id = ?',
			id,
			ownerId,
		);
		return row ? toInstance(row) : undefined;
	}

	createInstance(input: {
		ownerId: string;
		name: string;
		url: string;
		authType: N8nInstance['authType'];
		encryptedData: string;
	}): N8nInstance {
		const id = generateId();
		this.db.run(
			`INSERT INTO n8n_instance (id, owner_id, name, url, auth_type, api_key, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			id,
			input.ownerId,
			input.name,
			input.url,
			input.authType,
			input.encryptedData,
			now(),
		);
		const created = this.findInstance(input.ownerId, id);
		if (!created) throw new Error('Failed to create the n8n instance');
		return created;
	}

	/** Replaces the credentials of an instance, for example after the user signs in again. */
	updateInstanceAuth(
		ownerId: string,
		id: string,
		authType: N8nInstance['authType'],
		encryptedData: string,
	) {
		this.db.run(
			'UPDATE n8n_instance SET auth_type = ?, api_key = ? WHERE id = ? AND owner_id = ?',
			authType,
			encryptedData,
			id,
			ownerId,
		);
	}

	/** Stores refreshed OAuth tokens of an instance. */
	saveInstanceData(id: string, encryptedData: string) {
		this.db.run('UPDATE n8n_instance SET api_key = ? WHERE id = ?', encryptedData, id);
	}

	findInstanceData(id: string): string | undefined {
		const row = this.db.get('SELECT api_key FROM n8n_instance WHERE id = ?', id);
		return row ? str(row, 'api_key') : undefined;
	}

	deleteInstance(ownerId: string, id: string): boolean {
		return this.db.run('DELETE FROM n8n_instance WHERE id = ? AND owner_id = ?', id, ownerId) > 0;
	}

	// ---- Active connections ----

	findActiveConnection(ownerId: string, integrationSlug: string): Connection | undefined {
		const row = this.db.get(
			'SELECT * FROM connection WHERE owner_id = ? AND integration_slug = ? AND is_active = 1 LIMIT 1',
			ownerId,
			integrationSlug,
		);
		return row ? toConnection(row) : undefined;
	}

	countConnections(ownerId: string, integrationSlug: string): number {
		const row = this.db.get(
			'SELECT COUNT(*) AS count FROM connection WHERE owner_id = ? AND integration_slug = ?',
			ownerId,
			integrationSlug,
		);
		return row ? num(row, 'count') : 0;
	}

	/** Activating a connection turns off the other connections of its integration. */
	setConnectionActive(
		ownerId: string,
		connection: Pick<Connection, 'id' | 'integrationSlug'>,
		active: boolean,
	) {
		if (active) {
			this.db.run(
				'UPDATE connection SET is_active = (id = ?) WHERE owner_id = ? AND integration_slug = ?',
				connection.id,
				ownerId,
				connection.integrationSlug,
			);
		} else {
			this.db.run(
				'UPDATE connection SET is_active = 0 WHERE id = ? AND owner_id = ?',
				connection.id,
				ownerId,
			);
		}
	}

	// ---- Upstream OAuth ----

	createUpstreamOAuthFlow(flow: UpstreamOAuthFlow & { stateHash: string }) {
		this.db.run(
			`INSERT INTO upstream_oauth_flow (state_hash, user_id, kind, target_url, instance_id,
				integration_slug, auth_method_id, name, connect_link_hash, return_path, data, expires_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			flow.stateHash,
			flow.userId,
			flow.kind,
			flow.targetUrl,
			flow.instanceId,
			flow.integrationSlug,
			flow.authMethodId,
			flow.name,
			flow.connectLinkHash,
			flow.returnPath,
			flow.encryptedData,
			flow.expiresAt,
		);
	}

	/** Finds a flow and deletes it, so a callback works only once. */
	takeUpstreamOAuthFlow(stateHash: string): UpstreamOAuthFlow | undefined {
		const row = this.db.get('SELECT * FROM upstream_oauth_flow WHERE state_hash = ?', stateHash);
		if (!row) return undefined;
		this.db.run('DELETE FROM upstream_oauth_flow WHERE state_hash = ?', stateHash);
		return {
			userId: str(row, 'user_id'),
			kind: str(row, 'kind') === 'n8nInstance' ? 'n8nInstance' : 'integration',
			targetUrl: optStr(row, 'target_url'),
			instanceId: optStr(row, 'instance_id'),
			integrationSlug: str(row, 'integration_slug'),
			authMethodId: str(row, 'auth_method_id'),
			name: optStr(row, 'name'),
			connectLinkHash: optStr(row, 'connect_link_hash'),
			returnPath: str(row, 'return_path'),
			encryptedData: str(row, 'data'),
			expiresAt: str(row, 'expires_at'),
		};
	}

	deleteExpiredUpstreamOAuthFlows() {
		this.db.run('DELETE FROM upstream_oauth_flow WHERE expires_at < ?', now());
	}

	findUpstreamOAuthClient(key: string): string | undefined {
		const row = this.db.get('SELECT data FROM upstream_oauth_client WHERE key = ?', key);
		return row ? str(row, 'data') : undefined;
	}

	saveUpstreamOAuthClient(key: string, encryptedData: string) {
		this.db.run(
			`INSERT INTO upstream_oauth_client (key, data, created_at) VALUES (?, ?, ?)
			ON CONFLICT (key) DO UPDATE SET data = excluded.data`,
			key,
			encryptedData,
			now(),
		);
	}

	deleteUpstreamOAuthClient(key: string) {
		this.db.run('DELETE FROM upstream_oauth_client WHERE key = ?', key);
	}

	/** Stores the encrypted data of a connection without the owner check, for token refreshes. */
	saveConnectionData(id: string, encryptedData: string) {
		this.db.run('UPDATE connection SET data = ? WHERE id = ?', encryptedData, id);
	}

	findConnectionData(id: string): string | undefined {
		const row = this.db.get('SELECT data FROM connection WHERE id = ?', id);
		return row ? str(row, 'data') : undefined;
	}

	// ---- Upstream tool cache ----

	findUpstreamTools(integrationSlug: string, mcpUrl: string): unknown[] | undefined {
		const row = this.db.get(
			'SELECT tools FROM upstream_tool_cache WHERE integration_slug = ? AND mcp_url = ?',
			integrationSlug,
			mcpUrl,
		);
		if (!row) return undefined;
		const tools: unknown = JSON.parse(str(row, 'tools'));
		return Array.isArray(tools) ? tools : undefined;
	}

	saveUpstreamTools(integrationSlug: string, mcpUrl: string, tools: unknown[]) {
		this.db.run(
			`INSERT INTO upstream_tool_cache (integration_slug, mcp_url, tools, updated_at) VALUES (?, ?, ?, ?)
			ON CONFLICT (integration_slug) DO UPDATE SET mcp_url = excluded.mcp_url, tools = excluded.tools,
				updated_at = excluded.updated_at`,
			integrationSlug,
			mcpUrl,
			JSON.stringify(tools),
			now(),
		);
	}

	// ---- Tool settings ----

	/** Keys of the disabled tools of an integration. Tools without a setting are enabled. */
	listDisabledTools(userId: string, integrationSlug: string): Set<string> {
		return new Set(
			this.db
				.all(
					'SELECT tool_key FROM tool_setting WHERE user_id = ? AND integration_slug = ? AND enabled = 0',
					userId,
					integrationSlug,
				)
				.map((row) => str(row, 'tool_key')),
		);
	}

	setToolEnabled(userId: string, integrationSlug: string, toolKey: string, enabled: boolean) {
		if (enabled) {
			this.db.run(
				'DELETE FROM tool_setting WHERE user_id = ? AND integration_slug = ? AND tool_key = ?',
				userId,
				integrationSlug,
				toolKey,
			);
		} else {
			this.db.run(
				`INSERT INTO tool_setting (user_id, integration_slug, tool_key, enabled) VALUES (?, ?, ?, 0)
				ON CONFLICT (user_id, integration_slug, tool_key) DO UPDATE SET enabled = 0`,
				userId,
				integrationSlug,
				toolKey,
			);
		}
	}

	// ---- Connect links ----

	createConnectLink(codeHash: string, userId: string, integrationSlug: string, expiresAt: string) {
		this.db.run(
			'INSERT INTO connect_link (code_hash, user_id, integration_slug, expires_at) VALUES (?, ?, ?, ?)',
			codeHash,
			userId,
			integrationSlug,
			expiresAt,
		);
	}

	findConnectLink(codeHash: string): ConnectLink | undefined {
		const row = this.db.get('SELECT * FROM connect_link WHERE code_hash = ?', codeHash);
		if (!row) return undefined;
		return {
			userId: str(row, 'user_id'),
			integrationSlug: str(row, 'integration_slug'),
			expiresAt: str(row, 'expires_at'),
			usedAt: optStr(row, 'used_at'),
		};
	}

	/** Marks a link as used. Returns `false` when it was already used. */
	useConnectLink(codeHash: string): boolean {
		return (
			this.db.run(
				'UPDATE connect_link SET used_at = ? WHERE code_hash = ? AND used_at IS NULL',
				now(),
				codeHash,
			) > 0
		);
	}

	// ---- OAuth ----

	findOAuthClient(clientId: string): string | undefined {
		const row = this.db.get('SELECT data FROM oauth_client WHERE client_id = ?', clientId);
		return row ? str(row, 'data') : undefined;
	}

	createOAuthClient(clientId: string, data: string) {
		this.db.run(
			'INSERT INTO oauth_client (client_id, data, created_at) VALUES (?, ?, ?)',
			clientId,
			data,
			now(),
		);
	}

	createOAuthRequest(request: OAuthRequest) {
		this.db.run(
			`INSERT INTO oauth_request (id, client_id, redirect_uri, state, code_challenge, resource, expires_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			request.id,
			request.clientId,
			request.redirectUri,
			request.state,
			request.codeChallenge,
			request.resource,
			request.expiresAt,
		);
	}

	findOAuthRequest(id: string): OAuthRequest | undefined {
		const row = this.db.get('SELECT * FROM oauth_request WHERE id = ?', id);
		if (!row) return undefined;
		return {
			id: str(row, 'id'),
			clientId: str(row, 'client_id'),
			redirectUri: str(row, 'redirect_uri'),
			state: optStr(row, 'state'),
			codeChallenge: str(row, 'code_challenge'),
			resource: optStr(row, 'resource'),
			expiresAt: str(row, 'expires_at'),
		};
	}

	deleteOAuthRequest(id: string): boolean {
		return this.db.run('DELETE FROM oauth_request WHERE id = ?', id) > 0;
	}

	createOAuthCode(codeHash: string, code: OAuthCode) {
		this.db.run(
			`INSERT INTO oauth_code (code_hash, client_id, user_id, redirect_uri, code_challenge, resource, expires_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			codeHash,
			code.clientId,
			code.userId,
			code.redirectUri,
			code.codeChallenge,
			code.resource,
			code.expiresAt,
		);
	}

	findOAuthCode(codeHash: string): OAuthCode | undefined {
		const row = this.db.get('SELECT * FROM oauth_code WHERE code_hash = ?', codeHash);
		if (!row) return undefined;
		return {
			clientId: str(row, 'client_id'),
			userId: str(row, 'user_id'),
			redirectUri: str(row, 'redirect_uri'),
			codeChallenge: str(row, 'code_challenge'),
			resource: optStr(row, 'resource'),
			expiresAt: str(row, 'expires_at'),
		};
	}

	/** Deletes a code. Returns `false` when another request used it first. */
	consumeOAuthCode(codeHash: string): boolean {
		return this.db.run('DELETE FROM oauth_code WHERE code_hash = ?', codeHash) > 0;
	}

	createOAuthToken(tokenHash: string, token: OAuthToken) {
		this.db.run(
			`INSERT INTO oauth_token (token_hash, kind, client_id, user_id, resource, expires_at, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			tokenHash,
			token.kind,
			token.clientId,
			token.userId,
			token.resource,
			token.expiresAt,
			now(),
		);
	}

	findOAuthToken(tokenHash: string): OAuthToken | undefined {
		const row = this.db.get('SELECT * FROM oauth_token WHERE token_hash = ?', tokenHash);
		if (!row) return undefined;
		return {
			kind: str(row, 'kind') === 'refresh' ? 'refresh' : 'access',
			clientId: str(row, 'client_id'),
			userId: str(row, 'user_id'),
			resource: optStr(row, 'resource'),
			expiresAt: str(row, 'expires_at'),
		};
	}

	touchOAuthToken(tokenHash: string) {
		this.db.run('UPDATE oauth_token SET last_used_at = ? WHERE token_hash = ?', now(), tokenHash);
	}

	deleteOAuthToken(tokenHash: string): boolean {
		return this.db.run('DELETE FROM oauth_token WHERE token_hash = ?', tokenHash) > 0;
	}

	deleteOAuthTokensOf(userId: string, clientId: string): boolean {
		return (
			this.db.run('DELETE FROM oauth_token WHERE user_id = ? AND client_id = ?', userId, clientId) >
			0
		);
	}

	listUserAgents(userId: string): UserAgent[] {
		return this.db
			.all(
				`SELECT oauth_client.client_id, oauth_client.data,
					MIN(oauth_token.created_at) AS connected_at, MAX(oauth_token.last_used_at) AS last_used_at
				FROM oauth_token JOIN oauth_client ON oauth_client.client_id = oauth_token.client_id
				WHERE oauth_token.user_id = ? AND oauth_token.expires_at > ?
				GROUP BY oauth_client.client_id ORDER BY connected_at ASC`,
				userId,
				now(),
			)
			.map((row) => ({
				clientId: str(row, 'client_id'),
				clientData: str(row, 'data'),
				connectedAt: str(row, 'connected_at'),
				lastUsedAt: optStr(row, 'last_used_at'),
			}));
	}

	// ---- Personal tokens ----

	listPersonalTokens(userId: string): PersonalToken[] {
		return this.db
			.all(
				'SELECT * FROM personal_token WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at ASC',
				userId,
			)
			.map(toPersonalToken);
	}

	createPersonalToken(input: { userId: string; name: string; hash: string; prefix: string }) {
		const id = generateId();
		this.db.run(
			'INSERT INTO personal_token (id, user_id, name, hash, prefix, created_at) VALUES (?, ?, ?, ?, ?, ?)',
			id,
			input.userId,
			input.name,
			input.hash,
			input.prefix,
			now(),
		);
		const row = this.db.get('SELECT * FROM personal_token WHERE id = ?', id);
		if (!row) throw new Error('Failed to create the token');
		return toPersonalToken(row);
	}

	revokePersonalToken(userId: string, id: string): boolean {
		return (
			this.db.run(
				'UPDATE personal_token SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
				now(),
				id,
				userId,
			) > 0
		);
	}

	/** Finds the active personal token with this hash and records that it was used. */
	usePersonalToken(hash: string): PersonalToken | undefined {
		const row = this.db.get(
			'SELECT * FROM personal_token WHERE hash = ? AND revoked_at IS NULL',
			hash,
		);
		if (!row) return undefined;
		this.db.run('UPDATE personal_token SET last_used_at = ? WHERE hash = ?', now(), hash);
		return toPersonalToken(row);
	}

	// ---- Activity ----

	logToolCall(input: Omit<ToolCall, 'id' | 'createdAt'>) {
		this.db.run(
			`INSERT INTO tool_call_log (id, user_id, agent_name, tool, integration_slug, connection_id,
				status, duration_ms, error, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			generateId(),
			input.userId,
			input.agentName,
			input.tool,
			input.integrationSlug,
			input.connectionId,
			input.status,
			Math.round(input.durationMs),
			input.error,
			now(),
		);
	}

	listToolCalls(
		userId: string,
		filter: { agent?: string; status?: ToolCall['status']; limit: number },
	): ToolCall[] {
		const conditions = ['user_id = ?'];
		const params: string[] = [userId];
		if (filter.agent) {
			conditions.push('agent_name = ?');
			params.push(filter.agent);
		}
		if (filter.status) {
			conditions.push('status = ?');
			params.push(filter.status);
		}
		return this.db
			.all(
				`SELECT * FROM tool_call_log WHERE ${conditions.join(' AND ')}
				ORDER BY created_at DESC, rowid DESC LIMIT ?`,
				...params,
				filter.limit,
			)
			.map(toToolCall);
	}
}

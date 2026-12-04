import {
	type ConnectionDto,
	type CreateConnectionBody,
	getMcpToolName,
	isApiKeyAuthMethod,
	isMcpToolExposed,
	type McpBinding,
	type ResolvedIntegration,
	type TestResultDto,
	type UpdateConnectionBody,
	type UpstreamMcpToolDto,
} from '@n8n/connectors-manifest';
import { isRecord } from '@n8n/utils/is-record';

import {
	parseUpstreamOAuthState,
	UpstreamOAuthClient,
	type UpstreamOAuthState,
	upstreamRedirectUrl,
} from '../auth/upstream-oauth-client';
import type { Config } from '../config';
import type { SecretBox } from '../crypto';
import type { Connection, Store } from '../db/store';
import { badRequest, errorMessage, notFound, ToolError } from '../errors';
import { buildConnectionAuth, type Executor, withFieldDefaults } from '../execution/executor';
import type { ConnectionAuth } from '../execution/http-client';
import type { UpstreamCredentials, UpstreamMcpPool } from '../execution/upstream-mcp';
import type { RegistryService } from '../registry/registry.service';

export interface UpstreamAccess {
	binding: McpBinding;
	credentials: UpstreamCredentials;
	/** Cache key of the upstream MCP client of the connection. */
	key: string;
}

export class ConnectionService {
	constructor(
		private readonly store: Store,
		private readonly secrets: SecretBox,
		private readonly config: Config,
		private readonly registry: RegistryService,
		private readonly executor: Executor,
		private readonly upstream: UpstreamMcpPool,
	) {}

	readData(connection: Connection): Record<string, string> {
		const data = this.secrets.decrypt(connection.encryptedData);
		if (!isRecord(data)) return {};
		const result: Record<string, string> = {};
		for (const [key, value] of Object.entries(data)) {
			if (typeof value === 'string') result[key] = value;
		}
		return result;
	}

	private readOAuthState(encryptedData: string): UpstreamOAuthState {
		const data = this.secrets.decrypt(encryptedData);
		return parseUpstreamOAuthState(isRecord(data) ? data.oauth : undefined);
	}

	private encryptOAuthState(state: UpstreamOAuthState): string {
		return this.secrets.encrypt({ oauth: { client: state.client, tokens: state.tokens } });
	}

	toDto(connection: Connection): ConnectionDto {
		const integration = this.registry.getIntegration(connection.integrationSlug);
		const method = integration?.manifest.auth.find((m) => m.id === connection.authMethodId);
		const apiKeyFields = method && isApiKeyAuthMethod(method) ? method.fields : [];
		const data = this.readData(connection);
		const fields: Record<string, string> = {};
		const secretFieldsSet: string[] = [];
		for (const [name, value] of Object.entries(data)) {
			const field = apiKeyFields.find((f) => f.name === name);
			// Without the manifest, the server cannot tell which fields are secret, so it hides all of them.
			if (!field || field.secret) {
				if (value) secretFieldsSet.push(name);
			} else {
				fields[name] = value;
			}
		}
		const instance = connection.sourceInstanceId
			? this.store.findInstance(connection.ownerId, connection.sourceInstanceId)
			: undefined;
		return {
			id: connection.id,
			name: connection.name,
			integrationSlug: connection.integrationSlug,
			authMethodId: connection.authMethodId,
			source: connection.source,
			sourceRef:
				connection.source === 'n8n' && connection.sourceInstanceId && connection.sourceCredentialId
					? {
							instanceId: connection.sourceInstanceId,
							instanceName: instance?.name ?? 'Deleted instance',
							credentialId: connection.sourceCredentialId,
							credentialName: connection.sourceCredentialName ?? '',
						}
					: null,
			fields,
			secretFieldsSet,
			lastTestedAt: connection.lastTestedAt,
			lastTestStatus: connection.lastTestStatus,
			lastTestError: connection.lastTestError,
			isActive: connection.isActive,
			createdAt: connection.createdAt,
		};
	}

	private requireIntegration(slug: string): ResolvedIntegration {
		const integration = this.registry.getIntegration(slug);
		if (!integration) throw badRequest(`The catalog has no integration "${slug}"`);
		return integration;
	}

	/** Keeps only the fields of the auth method and checks the required ones. */
	cleanData(
		integration: ResolvedIntegration,
		authMethodId: string,
		data: Record<string, string>,
	): Record<string, string> {
		const method = integration.manifest.auth.find((m) => m.id === authMethodId);
		if (!method) throw badRequest(`The integration has no auth method "${authMethodId}"`);
		if (!isApiKeyAuthMethod(method)) {
			throw badRequest(`"${method.title}" needs a sign-in in the browser`);
		}
		const result: Record<string, string> = {};
		for (const field of method.fields) {
			const value = data[field.name];
			if (typeof value === 'string' && value !== '') result[field.name] = value;
			else if (field.required) throw badRequest(`"${field.title}" is required`);
		}
		buildConnectionAuth(integration.manifest, authMethodId, withFieldDefaults(method, result));
		return result;
	}

	list(ownerId: string): ConnectionDto[] {
		return this.store.listConnections(ownerId).map((c) => this.toDto(c));
	}

	get(ownerId: string, id: string): Connection {
		const connection = this.store.findConnection(ownerId, id);
		if (!connection) throw notFound('Connection');
		return connection;
	}

	create(ownerId: string, body: CreateConnectionBody): Connection {
		const integration = this.requireIntegration(body.integrationSlug);
		const data = this.wrapUserError(() =>
			this.cleanData(integration, body.authMethodId, body.data),
		);
		const connection = this.store.createConnection({
			ownerId,
			integrationSlug: body.integrationSlug,
			authMethodId: body.authMethodId,
			name: body.name,
			encryptedData: this.secrets.encrypt(data),
			source: 'manual',
		});
		this.activateIfFirst(ownerId, connection);
		return this.get(ownerId, connection.id);
	}

	/** Creates a connection from a finished OAuth sign-in. The caller decides if it becomes active. */
	createOAuth(
		ownerId: string,
		input: {
			integrationSlug: string;
			authMethodId: string;
			name: string;
			state: UpstreamOAuthState;
		},
	): Connection {
		return this.store.createConnection({
			ownerId,
			integrationSlug: input.integrationSlug,
			authMethodId: input.authMethodId,
			name: input.name,
			encryptedData: this.encryptOAuthState(input.state),
			source: 'manual',
		});
	}

	/**
	 * The first connection of an integration becomes active. A later connection
	 * stays inactive, so it never changes the account that agents use without a request.
	 */
	activateIfFirst(ownerId: string, connection: Connection) {
		if (this.store.countConnections(ownerId, connection.integrationSlug) === 1) {
			this.store.setConnectionActive(ownerId, connection, true);
		}
	}

	update(ownerId: string, id: string, body: UpdateConnectionBody): Connection {
		const connection = this.get(ownerId, id);
		let encryptedData: string | undefined;
		if (body.data) {
			const integration = this.requireIntegration(connection.integrationSlug);
			const method = integration.manifest.auth.find((m) => m.id === connection.authMethodId);
			if (!method || !isApiKeyAuthMethod(method)) {
				throw badRequest('This connection has no fields. Sign in again to change it');
			}
			const merged = { ...this.readData(connection) };
			for (const [name, value] of Object.entries(body.data)) {
				const field = method.fields.find((f) => f.name === name);
				// An empty secret means "keep the stored value". An empty normal field clears it.
				if (field?.secret && value === '') continue;
				merged[name] = value;
			}
			const data = this.wrapUserError(() =>
				this.cleanData(integration, connection.authMethodId, merged),
			);
			encryptedData = this.secrets.encrypt(data);
		}
		this.store.updateConnection(ownerId, id, { name: body.name, encryptedData });
		if (body.isActive !== undefined) {
			this.store.setConnectionActive(ownerId, connection, body.isActive);
		}
		return this.get(ownerId, id);
	}

	/** Deleting the active connection leaves the integration with no active connection. */
	delete(ownerId: string, id: string) {
		const connection = this.get(ownerId, id);
		this.store.deleteConnection(ownerId, id);
		this.upstream.forget(this.oauthKey(connection));
	}

	private isOAuth(connection: Connection): boolean {
		const integration = this.registry.getIntegration(connection.integrationSlug);
		const method = integration?.manifest.auth.find((m) => m.id === connection.authMethodId);
		return method?.type === 'mcpOAuth';
	}

	/** Builds the auth of an API key connection for requests. Throws a ToolError when it cannot be used. */
	getAuth(connection: Connection): { integration: ResolvedIntegration; auth: ConnectionAuth } {
		const integration = this.registry.getIntegration(connection.integrationSlug);
		if (!integration)
			throw badRequest(`The catalog has no integration "${connection.integrationSlug}"`);
		const method = integration.manifest.auth.find((m) => m.id === connection.authMethodId);
		const data = method ? withFieldDefaults(method, this.readData(connection)) : {};
		return {
			integration,
			auth: buildConnectionAuth(integration.manifest, connection.authMethodId, data),
		};
	}

	private oauthKey(connection: Connection): string {
		return `${connection.id}:oauth`;
	}

	/**
	 * How the connection signs in to the integration's MCP server. OAuth tokens are read from
	 * the database on each request, and refreshed tokens are written back.
	 */
	getUpstreamAccess(connection: Connection): UpstreamAccess {
		const integration = this.requireIntegration(connection.integrationSlug);
		const binding = integration.manifest.mcp;
		if (!binding) throw new ToolError(`${integration.manifest.title} has no MCP server.`);
		if (!binding.auth.includes(connection.authMethodId)) {
			throw new ToolError(
				`The ${integration.manifest.title} MCP server does not accept this connection.`,
			);
		}
		const method = integration.manifest.auth.find((m) => m.id === connection.authMethodId);
		if (method?.type !== 'mcpOAuth') {
			return {
				binding,
				credentials: { type: 'apiKey', auth: this.getAuth(connection).auth },
				key: `${connection.id}:${connection.encryptedData}`,
			};
		}
		const provider = new UpstreamOAuthClient({
			redirectUrl: upstreamRedirectUrl(this.config),
			scope: method.scopes?.join(' '),
			interactive: false,
			load: () => {
				const data = this.store.findConnectionData(connection.id);
				return data ? this.readOAuthState(data) : {};
			},
			save: (state) => this.store.saveConnectionData(connection.id, this.encryptOAuthState(state)),
		});
		return { binding, credentials: { type: 'oauth', provider }, key: this.oauthKey(connection) };
	}

	/** Tests an API key with its test request. Tests an OAuth sign-in by listing the MCP tools. */
	async test(ownerId: string, id: string): Promise<TestResultDto> {
		const connection = this.get(ownerId, id);
		let result: TestResultDto;
		try {
			if (this.isOAuth(connection)) {
				const access = this.getUpstreamAccess(connection);
				this.upstream.forget(access.key);
				await this.upstream.listTools(access.key, access.binding, access.credentials);
				result = { ok: true, message: null };
			} else {
				const { auth } = this.getAuth(connection);
				result = await this.executor.testConnection(auth);
			}
		} catch (error) {
			result = { ok: false, message: errorMessage(error) };
		}
		this.store.saveConnectionTest(connection.id, result.ok, result.ok ? null : result.message);
		return result;
	}

	async listUpstreamTools(ownerId: string, id: string): Promise<UpstreamMcpToolDto[]> {
		const connection = this.get(ownerId, id);
		const integration = this.requireIntegration(connection.integrationSlug);
		const binding = integration.manifest.mcp;
		if (!binding) return [];
		const tools = await this.wrapUserErrorAsync(async () => {
			const access = this.getUpstreamAccess(connection);
			return await this.upstream.listTools(access.key, access.binding, access.credentials);
		});
		return tools.map((tool) => ({
			name: tool.name,
			toolName: getMcpToolName(integration.manifest.slug, tool.name),
			description: tool.description ?? '',
			exposed: isMcpToolExposed(binding, tool.name),
		}));
	}

	private wrapUserError<T>(fn: () => T): T {
		try {
			return fn();
		} catch (error) {
			throw badRequest(errorMessage(error));
		}
	}

	private async wrapUserErrorAsync<T>(fn: () => Promise<T>): Promise<T> {
		try {
			return await fn();
		} catch (error) {
			throw badRequest(errorMessage(error));
		}
	}
}

import type {
	CredentialProvider,
	ResolvedCredential,
	CredentialListItem,
	FetchFn,
} from '@n8n/agents';
import { Logger } from '@n8n/backend-common';
import type { CredentialsEntity, OperationContext, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type { ICredentialDataDecryptedObject, McpAiGatewayCredentialType } from 'n8n-workflow';

import type { CredentialsService } from '@/credentials/credentials.service';
import { CredentialsHelper } from '@/credentials-helper';
import { AiGatewayService } from '@/services/ai-gateway.service';

import {
	assertAgentAccessClearedFor,
	type AgentAccessClearance,
} from '../access/agent-access-clearance';
import { AgentConnectionService } from '../agent-connection.service';

import type { AiGatewayModelCredentialResolver } from '../agent-credential-provider.contracts';
import type { AiGatewayMcpCredentialResolver } from '../json-config/mcp-client-factory';
import type { AiGatewaySearchCredentialResolver } from '../json-config/web-search-credential';
import { decryptAgentCredential } from '../utils/decrypt-agent-credential';
import { subAgentUsageKey } from '../utils/extract-agent-resource-usages';

function toResolvedCredential(data: unknown): ResolvedCredential & { apiKey: string } {
	const resolved = data !== null && typeof data === 'object' && !Array.isArray(data) ? data : {};
	const apiKey = 'apiKey' in resolved && typeof resolved.apiKey === 'string' ? resolved.apiKey : '';

	return { ...resolved, apiKey };
}

/**
 * Resolves and lists n8n credentials for use by SDK agents.
 *
 * This is not a DI-managed singleton — a new instance is created per request,
 * scoped to a specific project. When a request user is provided, list/resolve
 * follows the same credential set as the workflow editor for that project.
 * Published runtime execution can omit the user and stays project-scoped.
 */
export class AgentsCredentialProvider
	implements
		CredentialProvider,
		AiGatewayModelCredentialResolver,
		AiGatewaySearchCredentialResolver,
		AiGatewayMcpCredentialResolver
{
	/**
	 * AI Gateway tokens this provider set in model configs, and the origins they
	 * are sent to. A sub-agent built later can get a newer token, so there can be
	 * more than one.
	 */
	private aiGatewayModelMint?: {
		credentialType: string;
		configTokens: Set<string>;
		origins: Set<string>;
	};

	constructor(
		private readonly credentialsService: CredentialsService,
		private readonly projectId: string,
		private readonly user?: User,
		private readonly agentId?: string,
		/** The `ctx` of the run that this provider serves. Empty when the caller has none. */
		readonly ctx: OperationContext = {},
		/**
		 * Set for a published run that acts as the agent's account: the provider
		 * then lists and resolves only the credentials that the account owns a
		 * connection to.
		 */
		private readonly agentAccountId?: string,
		/**
		 * The config entry that asks, for example `mcp:github`. A run that acts as
		 * the agent's account then gets only the credentials given for this entry.
		 * Without it, a credential given for any entry counts.
		 */
		private readonly usageKey?: string,
	) {}

	/** A provider for one config entry of the same run. See `usageKey`. */
	forUsage(usageKey: string): AgentsCredentialProvider {
		return new AgentsCredentialProvider(
			this.credentialsService,
			this.projectId,
			this.user,
			this.agentId,
			this.ctx,
			this.agentAccountId,
			usageKey,
		);
	}

	/**
	 * A provider for the same scope that serves one run with its own `ctx`. A
	 * cached runtime keeps the provider of its first build, so a run binds its
	 * `ctx` here and does not share the first caller's.
	 */
	withContext(ctx: OperationContext): AgentsCredentialProvider {
		return new AgentsCredentialProvider(
			this.credentialsService,
			this.projectId,
			this.user,
			this.agentId,
			ctx,
			this.agentAccountId,
			this.usageKey,
		);
	}

	/**
	 * A provider for a delegated run that acts as another agent's account. The
	 * child sees the connections of its own account, not the parent's. The
	 * clearance proves that this account may delegate to that agent.
	 */
	forAgentAccount(
		agentAccountId: string,
		agentId: string,
		ctx: OperationContext,
		access: AgentAccessClearance,
	): AgentsCredentialProvider {
		assertAgentAccessClearedFor(access, {
			accountId: this.agentAccountId,
			resourceType: 'agent',
			resourceId: agentId,
			usageKey: subAgentUsageKey(agentId),
		});
		return new AgentsCredentialProvider(
			this.credentialsService,
			this.projectId,
			this.user,
			this.agentId,
			ctx,
			agentAccountId,
		);
	}

	/**
	 * Mint the n8n Connect (AI Gateway) synthetic credential for a model slot
	 * marked with `AI_GATEWAY_MANAGED_TAG`, keyed by the model's provider prefix
	 * (e.g. `openai`). The provider → credential-type mapping and support check
	 * live in `AiGatewayService`, resolved lazily so no gateway wiring leaks into
	 * this provider's construction sites.
	 */
	async resolveAiGatewayModelCredential(provider: string): Promise<ResolvedCredential> {
		const credentialType =
			await Container.get(AiGatewayService).getCredentialTypeForProvider(provider);
		if (!credentialType) {
			throw new UserError(`Gateway credits do not support the "${provider}" model provider.`);
		}
		return await this.mintAiGatewayModelCredential(credentialType);
	}

	/**
	 * Create a model `fetch` that sets the current AI Gateway token on a request
	 * that carries a token from this provider. The token expires, but the runtime
	 * that holds the model config can live longer. Other requests pass through.
	 */
	createAiGatewayTokenRefreshFetch(baseFetch: FetchFn): FetchFn {
		return async (input, init) => {
			const mint = this.aiGatewayModelMint;
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (!mint || !init?.headers || !URL.canParse(url) || !mint.origins.has(new URL(url).origin)) {
				return await baseFetch(input, init);
			}

			const headers = new Headers(init.headers);
			let token: string | undefined;
			for (const [name, value] of [...headers]) {
				const sentToken = value.replace(/^Bearer /, '');
				if (!mint.configTokens.has(sentToken)) continue;
				token ??= await this.mintGatewayCredential(mint.credentialType).then(
					(credential) => toResolvedCredential(credential).apiKey,
					// The sent token can still be valid, so a failed mint must not fail the request.
					(error: unknown) => {
						Container.get(Logger).warn(
							'Failed to refresh the AI Gateway token of a model request',
							{
								error: error instanceof Error ? error.message : String(error),
							},
						);
						return undefined;
					},
				);
				if (!token) return await baseFetch(input, init);
				headers.set(name, value.replace(sentToken, token));
			}
			if (!token) return await baseFetch(input, init);

			return await baseFetch(input, { ...init, headers });
		};
	}

	/**
	 * Mint the n8n Connect (AI Gateway) synthetic credential for a web-search
	 * provider, keyed by n8n credential type (e.g. `braveSearchApi`). Same gateway
	 * mint as models — the returned credential points the search at the gateway
	 * instead of the real provider, so no user API key is needed.
	 */
	async resolveAiGatewaySearchCredential(credentialType: string): Promise<ResolvedCredential> {
		return toResolvedCredential(await this.mintGatewayCredential(credentialType));
	}

	/**
	 * Mint the Gateway credits credential of an MCP registry server. The AI
	 * Gateway pins its token to the AI Gateway host, so it needs no `apiKey`.
	 */
	async resolveAiGatewayMcpCredential(
		credentialType: McpAiGatewayCredentialType,
	): Promise<ICredentialDataDecryptedObject> {
		return await this.mintGatewayCredential(credentialType);
	}

	/** Mint a model credential and record its token for `createAiGatewayTokenRefreshFetch`. */
	private async mintAiGatewayModelCredential(credentialType: string) {
		const credential = await this.mintGatewayCredential(credentialType);
		const mint = (this.aiGatewayModelMint ??= {
			credentialType,
			configTokens: new Set(),
			origins: new Set(),
		});
		const { apiKey } = toResolvedCredential(credential);
		if (apiKey) mint.configTokens.add(apiKey);
		for (const value of Object.values(credential)) {
			if (typeof value === 'string' && URL.canParse(value)) mint.origins.add(new URL(value).origin);
		}
		return credential;
	}

	/** Mint the gateway synthetic credential for an already-resolved credential type. */
	private async mintGatewayCredential(credentialType: string) {
		return await Container.get(AiGatewayService).getSyntheticCredential({
			credentialType,
			userId: this.user?.id,
			projectId: this.projectId,
			agentId: this.agentId,
		});
	}

	/**
	 * Resolve a credential by ID, then decrypt and return the usable data.
	 *
	 * Only credentials visible to this provider's scope are considered — the
	 * same user-scoped intersection as `list()` when a request user is set, so
	 * a user can never decrypt a credential they wouldn't see listed.
	 */
	async resolve(credentialId: string): Promise<ResolvedCredential> {
		// Step 1: the grant. A run that acts as the agent's account starts with
		// nothing: the account must have been given this credential, for the
		// config entry that asks when the caller names it.
		if (this.agentAccountId) {
			await Container.get(AgentConnectionService).clear(
				this.agentAccountId,
				{
					resourceType: 'credential',
					resourceIds: [credentialId],
					...(this.usageKey ? { usageKey: this.usageKey } : {}),
				},
				this.ctx,
			);
		}
		// Step 2: the grant is valid while the project of the agent has the credential.
		const credential = await this.findCredentialEntity(credentialId);

		if (!credential) {
			throw new Error(`Credential "${credentialId}" not found or not accessible`);
		}

		const data = await decryptAgentCredential(Container.get(CredentialsHelper), credential, {
			userId: this.user?.id,
			projectId: this.projectId,
		});
		return toResolvedCredential(data);
	}

	/**
	 * List all credentials available in this provider's scope.
	 */
	async list(): Promise<CredentialListItem[]> {
		// Step 1: what the agent's account was given. Nothing given, nothing listed.
		const granted = await this.grantedCredentialIds();
		if (granted?.size === 0) return [];

		// Step 2: of those, the ones that are still valid. A draft run has a user
		// and acts as the agent's account: it gets only what both can use.
		const inSource = this.user
			? await this.getUserAccessibleCredentials()
			: await this.getAllProjectAndGlobalCredentials();
		const valid = granted ? inSource.filter((c) => granted.has(c.id)) : inSource;

		return valid.map((c) => ({ id: c.id, name: c.name, type: c.type }));
	}

	/** Step 2 for one credential. `resolve` runs step 1 before it. */
	private async findCredentialEntity(credentialId: string): Promise<CredentialsEntity | null> {
		if (this.user) {
			// Same user-scoped intersection as list() — a credential the project
			// or global scope allows but this user can't see must not resolve.
			const userAccessible = await this.getUserAccessibleCredentials();
			if (!userAccessible.some((c) => c.id === credentialId)) return null;
		}

		const inSource = await this.getAllProjectAndGlobalCredentials();
		return inSource.find((c) => c.id === credentialId) ?? null;
	}

	/**
	 * The credential ids given to the account that this run acts as. Undefined
	 * when the run acts as no account, or while the checks are off: the run
	 * then uses what its scope has.
	 */
	private async grantedCredentialIds(): Promise<Set<string> | undefined> {
		if (!this.agentAccountId) return undefined;
		const connections = Container.get(AgentConnectionService);
		if (!connections.enforced) return undefined;
		return await connections.grantedCredentialIds(this.agentAccountId, this.usageKey, this.ctx);
	}

	private async getUserAccessibleCredentials() {
		if (!this.user) return [];
		// this fetches intersection of project and global credentials the user has access to
		// credentials available to project but not user are not listed
		// used to limit available credentials to the user's access when calling agent builder
		return await this.credentialsService.getCredentialsAUserCanUseInAWorkflow(this.user, {
			projectId: this.projectId,
			excludePersonalRoute: true,
			excludeResolvable: true,
		});
	}

	private async getAllProjectAndGlobalCredentials(): Promise<CredentialsEntity[]> {
		// A run that acts as the agent's account reaches the project of its agent.
		const reachProjectId =
			(this.agentAccountId
				? await Container.get(AgentConnectionService).reachProjectId(this.agentAccountId)
				: undefined) ?? this.projectId;
		const projectCredentials =
			await this.credentialsService.findAllCredentialIdsForProject(reachProjectId);
		// No `includeData` — only id/name/type are read here, and `getDecrypted`
		// re-reads the row it decrypts.
		const globalCredentials = await this.credentialsService.findAllGlobalCredentialIds();
		const allCredsSet = new Set();
		const allCreds: CredentialsEntity[] = [];

		const addCreds = (creds: CredentialsEntity[]) => {
			for (const cred of creds) {
				if (!cred.isResolvable && !allCredsSet.has(cred.id)) {
					allCredsSet.add(cred.id);
					allCreds.push(cred);
				}
			}
		};

		addCreds(projectCredentials);
		addCreds(globalCredentials);

		return allCreds;
	}
}

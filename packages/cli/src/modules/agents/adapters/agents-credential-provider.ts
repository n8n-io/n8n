import type {
	CredentialProvider,
	ResolvedCredential,
	CredentialListItem,
	FetchFn,
	ModelConfig,
} from '@n8n/agents';
import { Logger } from '@n8n/backend-common';
import type { CredentialsEntity, OperationContext, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type { ICredentialDataDecryptedObject, McpAiGatewayCredentialType } from 'n8n-workflow';

import type { CredentialsService } from '@/credentials/credentials.service';
import { CredentialsHelper } from '@/credentials-helper';
import { AiGatewayService } from '@/services/ai-gateway.service';
import { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';

import type {
	AiGatewayModelCredentialResolver,
	ChatModelNodeResolver,
} from '../agent-credential-provider.contracts';
import type { AiGatewayMcpCredentialResolver } from '../json-config/mcp-client-factory';
import type { AiGatewaySearchCredentialResolver } from '../json-config/web-search-credential';
import { decryptAgentCredential } from '../utils/decrypt-agent-credential';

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
 * Published runtime execution can omit the user. It stays project-scoped, then
 * falls back to the acting user's personal route.
 */
export class AgentsCredentialProvider
	implements
		CredentialProvider,
		AiGatewayModelCredentialResolver,
		AiGatewaySearchCredentialResolver,
		AiGatewayMcpCredentialResolver,
		ChatModelNodeResolver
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
		 * Publisher of a run that has no interactive user. Used only when the
		 * project does not carry the credential. Never replaces the project set.
		 */
		private readonly actingUserId?: string,
	) {}

	/**
	 * A provider for the same scope that serves one run with its own `ctx`.
	 */
	withContext(ctx: OperationContext): AgentsCredentialProvider {
		return new AgentsCredentialProvider(
			this.credentialsService,
			this.projectId,
			this.user,
			this.agentId,
			ctx,
			this.actingUserId,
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
	 * When a request user is set, resolve uses the same set as `list()`.
	 * When no user is set, resolve uses project and global credentials first,
	 * then the acting user's personal route.
	 */
	async resolve(credentialId: string): Promise<ResolvedCredential> {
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
	 * Lives on the provider because only the provider knows the user and project
	 * that may use the credential. The node module loads lazily, because only a
	 * `community/` model needs the node runtime.
	 */
	async resolveChatModelNode(model: string, credentialId: string): Promise<ModelConfig> {
		const credential = await this.findCredentialEntity(credentialId);
		if (!credential) {
			throw new UserError(`Credential "${credentialId}" not found or not accessible`);
		}
		const { buildChatModelNodeModel } = await import('../json-config/chat-model-node.js');
		const actingUserId = this.user?.id ?? this.actingUserId;
		return await buildChatModelNodeModel({
			projectId: this.projectId,
			credential: { id: credential.id, name: credential.name, type: credential.type },
			model,
			...(actingUserId !== undefined ? { actingUserId } : {}),
		});
	}

	/**
	 * List all credentials available in this provider's scope.
	 */
	async list(): Promise<CredentialListItem[]> {
		if (this.user) {
			const accessible = await this.getUserAccessibleCredentials();

			return accessible.map((c) => ({
				id: c.id,
				name: c.name,
				type: c.type,
			}));
		}

		// this fetches all credentials accessible to the project
		const accessible = await this.getAllProjectAndGlobalCredentials();

		return accessible.map((c) => ({
			id: c.id,
			name: c.name,
			type: c.type,
		}));
	}

	/**
	 * With a request user, the same set as list(): a personal-route credential is
	 * in it, a project credential this user cannot read is not. Without one, the
	 * project and global credentials, then the acting user's personal route. A
	 * project or global credential stays usable after the publisher loses their
	 * own access to it. Checks only this ID, because every agent turn resolves its
	 * model credential and the full lists grow with the instance.
	 */
	private async findCredentialEntity(
		credentialId: string,
	): Promise<Pick<CredentialsEntity, 'id' | 'name' | 'type'> | null> {
		return await this.credentialsService.findCredentialAnAgentCanUse(
			credentialId,
			this.projectId,
			this.user,
			this.actingUserId,
		);
	}

	private async getUserAccessibleCredentials() {
		if (!this.user) return [];
		// Project, global, and personal-route credentials this user can use here.
		// A credential the project carries but this user cannot read is excluded.
		// The personal route stays closed while the feature flag is off.
		const sharedPersonalCredentialsEnabled = await Container.get(
			SharedPersonalCredentialsFlagGate,
		).isEnabled();
		return await this.credentialsService.getCredentialsAUserCanUseInAWorkflow(this.user, {
			projectId: this.projectId,
			excludeResolvable: true,
			...(sharedPersonalCredentialsEnabled ? {} : { excludePersonalRoute: true }),
		});
	}

	private async getAllProjectAndGlobalCredentials(): Promise<CredentialsEntity[]> {
		const projectCredentials = await this.credentialsService.findAllCredentialIdsForProject(
			this.projectId,
		);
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

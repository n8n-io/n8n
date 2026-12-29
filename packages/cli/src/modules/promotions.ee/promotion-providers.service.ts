import type {
	CreatePromotionProviderDto,
	PromotionGitHostConfig,
	PromotionProviderAuthInput,
	PromotionProviderAuthType,
	PromotionProviderConfig,
	PromotionProviderCreatedPublicDto,
	PromotionProviderPublicDto,
	PromotionProviderType,
	UpdatePromotionProviderDto,
} from '@n8n/api-types';
import {
	isPromotionGitHostType,
	promotionGitHostConfigSchema,
	promotionGitSshKeyConfigSchema,
	promotionProviderTypeCapabilities,
	supportsPromotionAuthType,
} from '@n8n/api-types';
import { EventService, loginOf } from '@n8n/backend-services';
import type { OperationContext, User } from '@n8n/db';
import { Service } from '@n8n/di';
import { Cipher } from 'n8n-core';
import { jsonParse } from 'n8n-workflow';

import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';

import type { PromotionProvider } from './database/entities/promotion-provider.entity';
import { PromotionEnvironmentRepository } from './database/repositories/promotion-environment.repository';
import { PromotionProviderRepository } from './database/repositories/promotion-provider.repository';
import { GitHostClients } from './git-hosts/git-host-clients';
import type { GitHostDiscoveryQuery } from './git-hosts/git-host.types';
import { PromotionCheckoutCleanupService } from './promotion-checkout-cleanup.service';
import { mapPromotionConflicts } from './promotion-conflicts';
import { observePromotion } from './promotion-telemetry';
import { PromotionsGitService } from './promotions-git.service';
import {
	promotionSshKeyAuthPayloadSchema,
	promotionTokenAuthPayloadSchema,
	type PromotionGitCredentials,
} from './promotions.types';

/**
 * Owns provider credentials. Default environments can share one provider, so
 * editing it changes authentication for all of them.
 */
@Service()
export class PromotionProvidersService {
	constructor(
		private readonly providerRepository: PromotionProviderRepository,
		private readonly environmentRepository: PromotionEnvironmentRepository,
		private readonly gitService: PromotionsGitService,
		private readonly cipher: Cipher,
		private readonly gitHosts: GitHostClients,
		private readonly eventService: EventService,
		private readonly checkoutCleanup: PromotionCheckoutCleanupService,
	) {}

	async create(
		input: CreatePromotionProviderDto,
		actor: User,
		ctx: OperationContext = {},
	): Promise<PromotionProviderCreatedPublicDto> {
		return await observePromotion(
			async () => await this.createProvider(input),
			(observed) =>
				this.eventService.emit('promotion-provider-created', {
					user: actor,
					...(observed.ok && {
						providerId: observed.result.provider.id,
						providerName: observed.result.provider.name,
						hostBaseUrl: gitHostBaseUrl(observed.result.provider),
					}),
					providerType: input.type,
					authType: input.auth.authType,
					outcome: observed.ok ? 'success' : 'failed',
					...(!observed.ok && { failureKind: observed.failureKind }),
					durationMs: observed.durationMs,
					...loginOf(ctx),
				}),
		);
	}

	private async createProvider(
		input: CreatePromotionProviderDto,
	): Promise<PromotionProviderCreatedPublicDto> {
		const hostConfig = this.resolveHostConfig(input.type, input.auth.authType, input.config);
		const { config, credentials } = await this.buildAuthentication(
			input.type,
			input.auth,
			hostConfig,
		);
		await this.validateHostAccess(input.type, config, credentials);
		const auth = await this.encryptCredentials(credentials);
		const provider = await this.providerRepository.insertProvider(
			{
				name: input.name,
				type: input.type,
				authType: input.auth.authType,
				config,
				auth,
			},
			{},
		);
		return { provider: this.toPublic(provider), publicKey: this.publicKeyOf(provider) };
	}

	async findOne(id: string): Promise<PromotionProviderPublicDto> {
		return this.toPublic(await this.getEntity(id));
	}

	async list(offset: number, limit: number) {
		const { data, count } = await this.providerRepository.listProviders({ offset, limit }, {});
		return { count, data: data.map((provider) => this.toSummary(provider)) };
	}

	async listRepositories(id: string, query: GitHostDiscoveryQuery) {
		const { client, access } = await this.discoveryAccess(id);
		return await client.listRepositories(access, query);
	}

	async listBranches(id: string, repositoryId: string, query: GitHostDiscoveryQuery) {
		const { client, access } = await this.discoveryAccess(id);
		return await client.listBranches(access, repositoryId, query);
	}

	private async discoveryAccess(id: string) {
		const provider = await this.getEntity(id);
		if (!isPromotionGitHostType(provider.type)) {
			throw new BadRequestError(
				'This provider has no Git host API. Use a GitLab provider to list repositories and branches.',
			);
		}
		const config = promotionGitHostConfigSchema.safeParse(provider.config);
		if (!config.success) {
			throw new BadRequestError(
				'The stored provider config cannot be read. Update the provider to replace it.',
			);
		}
		const credentials = await this.decryptCredentials(provider);
		if (credentials.authType !== 'token') throw unreadableCredentialsError();
		return {
			client: this.gitHosts.clientFor(provider.type),
			access: {
				baseUrl: config.data.baseUrl,
				accessToken: credentials.password,
			},
		};
	}

	/**
	 * Type and auth type are immutable. Leaving `auth` out keeps the stored
	 * credentials; sending it replaces them for every environment on this provider.
	 */
	async update(
		id: string,
		input: UpdatePromotionProviderDto,
		actor: User,
		ctx: OperationContext = {},
	): Promise<PromotionProviderPublicDto> {
		if (Object.keys(input).length === 0) {
			throw new BadRequestError('At least one field is required');
		}
		const current = await this.getEntity(id);
		return await observePromotion(
			async () => await this.updateProvider(current, input),
			(observed) =>
				this.eventService.emit('promotion-provider-updated', {
					user: actor,
					providerId: id,
					...(observed.ok && {
						providerName: observed.result.name,
						hostBaseUrl: gitHostBaseUrl(observed.result),
					}),
					providerType: current.type,
					authType: current.authType,
					changedFields: [
						...(input.name !== undefined ? ['name' as const] : []),
						...(input.auth !== undefined ? ['auth' as const] : []),
						...(input.config !== undefined ? ['config' as const] : []),
					],
					outcome: observed.ok ? 'success' : 'failed',
					...(!observed.ok && { failureKind: observed.failureKind }),
					durationMs: observed.durationMs,
					...loginOf(ctx),
				}),
		);
	}

	private async updateProvider(
		current: PromotionProvider,
		input: UpdatePromotionProviderDto,
	): Promise<PromotionProviderPublicDto> {
		const { id } = current;
		const { changes, config, credentials } = await this.prepareUpdate(current, input);
		const updatesAuthentication = input.auth !== undefined || input.config !== undefined;
		const changesHostUrl =
			input.config !== undefined && !this.isSameHostUrl(current.config, input.config);

		if (updatesAuthentication) {
			await this.validateHostAccess(
				current.type,
				config,
				credentials ?? (await this.decryptCredentials(current)),
			);
		}
		if (credentials) changes.auth = await this.encryptCredentials(credentials);

		const writeProvider = async () => {
			if (updatesAuthentication) {
				const updated = await this.providerRepository.updateProviderIfUnchanged(
					id,
					{ config: current.config, auth: current.auth },
					changes,
					{},
				);
				if (!updated) {
					throw new ConflictError(
						'The provider changed during the update. Reload it and try again.',
					);
				}
			} else {
				await this.providerRepository.updateProvider(id, changes, {});
			}
		};
		// Lock after the host access check, so the locks are held only for the write.
		if (changesHostUrl) await this.checkoutCleanup.changeHostUrl(id, writeProvider);
		else await writeProvider();
		// Read the row back. A provider deleted in between fails the update.
		return this.toPublic(await this.getEntity(id));
	}

	/**
	 * A provider in use cannot be deleted. The pre-check answers 409 for the normal
	 * case; the foreign key is the final guard when an environment appears in between.
	 */
	async delete(id: string, actor: User, ctx: OperationContext = {}): Promise<void> {
		const provider = await this.getEntity(id);
		if ((await this.environmentRepository.countByProviderId(id, {})) > 0) {
			throw new ConflictError('This provider is used by a promotion environment');
		}
		const deleted = await mapPromotionConflicts(
			async () => await this.providerRepository.deleteProvider(id, {}),
		);
		if (deleted) this.emitDeleted(provider, actor, ctx);
	}

	async lock(id: string, ctx: OperationContext): Promise<void> {
		await this.providerRepository.lockProvider(id, ctx);
	}

	/** Runs in the caller's transaction. The caller reports the deletion after the commit. */
	async deleteIfUnused(id: string, ctx: OperationContext): Promise<boolean> {
		if ((await this.environmentRepository.countByProviderId(id, ctx)) > 0) return false;
		return await this.providerRepository.deleteProvider(id, ctx);
	}

	emitDeleted(provider: PromotionProvider, actor: User, ctx: OperationContext) {
		this.eventService.emit('promotion-provider-deleted', {
			user: actor,
			providerId: provider.id,
			providerName: provider.name,
			providerType: provider.type,
			authType: provider.authType,
			hostBaseUrl: gitHostBaseUrl(provider),
			...loginOf(ctx),
		});
	}

	async getEntity(id: string): Promise<PromotionProvider> {
		const provider = await this.providerRepository.findById(id, {});
		if (!provider) throw new NotFoundError('Promotion provider not found');
		return provider;
	}

	private async prepareUpdate(current: PromotionProvider, input: UpdatePromotionProviderDto) {
		const changes: Partial<Pick<PromotionProvider, 'name' | 'config' | 'auth'>> = {};
		if (input.name !== undefined) changes.name = input.name;
		if (input.config !== undefined) {
			changes.config = this.resolveHostConfig(current.type, current.authType, input.config);
			if (!input.auth && !this.isSameHostUrl(current.config, input.config)) {
				throw new BadRequestError(
					'Changing the Git host URL requires token authentication. Send auth and config in the same request.',
				);
			}
		}
		const config = changes.config ?? current.config;
		if (!input.auth) return { changes, config, credentials: undefined };

		if (input.auth.authType !== current.authType) {
			throw new BadRequestError(
				'A provider cannot change its authentication method. Create another provider instead.',
			);
		}
		const requested =
			input.auth.authType === 'ssh-key'
				? { ...input.auth, keyType: input.auth.keyType ?? this.storedKeyType(current) }
				: input.auth;
		const isGitHost = isPromotionGitHostType(current.type);
		const authentication = await this.buildAuthentication(
			current.type,
			requested,
			isGitHost ? config : undefined,
		);
		if (!isGitHost) changes.config = authentication.config;
		return { changes, ...authentication };
	}

	private isSameHostUrl(current: PromotionProviderConfig, next: PromotionGitHostConfig) {
		const parsed = promotionGitHostConfigSchema.safeParse(current);
		if (!parsed.success) return false;
		const currentUrl = new URL(parsed.data.baseUrl).href.replace(/\/$/, '');
		const nextUrl = new URL(next.baseUrl).href.replace(/\/$/, '');
		return currentUrl === nextUrl;
	}

	private async validateHostAccess(
		type: PromotionProviderType,
		publicConfig: PromotionProviderConfig,
		credentials: PromotionGitCredentials,
	) {
		if (!isPromotionGitHostType(type)) return;
		const config = promotionGitHostConfigSchema.safeParse(publicConfig);
		if (!config.success) {
			throw new BadRequestError(
				'The stored provider config cannot be read. Update the provider to replace it.',
			);
		}
		if (credentials.authType !== 'token') throw unreadableCredentialsError();
		await this.gitHosts.clientFor(type).validateAccess({
			baseUrl: config.data.baseUrl,
			accessToken: credentials.password,
		});
	}

	/**
	 * Decrypts credentials for one Git command or host API call. Nothing keeps the
	 * result: every call asks again.
	 */
	async decryptCredentials(source: {
		authType: PromotionProviderAuthType;
		auth: string;
	}): Promise<PromotionGitCredentials> {
		let stored: unknown;
		try {
			stored = jsonParse<unknown>(await this.cipher.decryptV2(source.auth));
		} catch {
			throw unreadableCredentialsError();
		}

		if (source.authType === 'ssh-key') {
			const parsed = promotionSshKeyAuthPayloadSchema.safeParse(stored);
			if (!parsed.success) throw unreadableCredentialsError();
			return { authType: 'ssh-key', privateKey: parsed.data.privateKey };
		}

		const parsed = promotionTokenAuthPayloadSchema.safeParse(stored);
		if (!parsed.success) throw unreadableCredentialsError();
		return {
			authType: 'token',
			username: parsed.data.username,
			password: parsed.data.password,
		};
	}

	toPublic(provider: PromotionProvider): PromotionProviderPublicDto {
		return {
			id: provider.id,
			name: provider.name,
			type: provider.type,
			authType: provider.authType,
			config: provider.config,
			createdAt: provider.createdAt.toISOString(),
			updatedAt: provider.updatedAt.toISOString(),
		};
	}

	/** List rows and embedded providers leave out the public key. */
	toSummary(provider: PromotionProvider) {
		const { config: _, ...summary } = this.toPublic(provider);
		return summary;
	}

	private resolveHostConfig(
		type: PromotionProviderType,
		authType: PromotionProviderAuthType,
		config: PromotionGitHostConfig | undefined,
	) {
		if (!supportsPromotionAuthType(type, authType)) {
			throw new BadRequestError(`A ${type} provider does not support ${authType} authentication`);
		}
		if (isPromotionGitHostType(type)) {
			if (!config)
				throw new BadRequestError(`A ${type} provider requires a config with a base URL`);
			return config;
		}
		if (config) throw new BadRequestError('A git provider does not take a config');
		return undefined;
	}

	/** Prepares credentials and public settings for one auth variant. */
	private async buildAuthentication(
		type: PromotionProviderType,
		auth: PromotionProviderAuthInput,
		hostConfig?: PromotionProviderConfig,
	): Promise<{ config: PromotionProviderConfig; credentials: PromotionGitCredentials }> {
		if (auth.authType === 'ssh-key') {
			const keyPair = await this.gitService.generateSshKeyPair(auth.keyType);
			return {
				config: hostConfig ?? {
					schemaVersion: 1 as const,
					publicKey: keyPair.publicKey,
					keyType: auth.keyType,
				},
				credentials: { authType: 'ssh-key', privateKey: keyPair.privateKey },
			};
		}

		const username = promotionProviderTypeCapabilities[type].tokenUsername ?? auth.username;
		if (username === undefined) {
			throw new BadRequestError(
				'This provider requires a username for token authentication. Send username and password together.',
			);
		}
		this.assertUsableCredentials(username, auth.password);
		return {
			config: hostConfig ?? { schemaVersion: 1 as const },
			credentials: { authType: 'token', username, password: auth.password },
		};
	}

	private async encryptCredentials(credentials: PromotionGitCredentials) {
		const { authType: _, ...payload } = credentials;
		return await this.cipher.encryptV2(JSON.stringify({ schemaVersion: 1, ...payload }));
	}

	// The Git credential helper reads these line by line, so a newline would split it.
	private assertUsableCredentials(username: string, password: string) {
		if ([username, password].some((value) => /[\r\n\0]/.test(value))) {
			throw new BadRequestError('Credentials contain unsupported characters');
		}
	}

	private publicKeyOf(provider: PromotionProvider): string | null {
		const parsed = promotionGitSshKeyConfigSchema.safeParse(provider.config);
		return parsed.success ? parsed.data.publicKey : null;
	}

	/** Rotating a key keeps the algorithm the provider already uses. */
	private storedKeyType(provider: PromotionProvider) {
		const parsed = promotionGitSshKeyConfigSchema.safeParse(provider.config);
		return parsed.success ? parsed.data.keyType : 'ed25519';
	}
}

/** Does not throw, so a provider with an unreadable config can still be deleted. */
function gitHostBaseUrl(provider: {
	type: PromotionProviderType;
	config: PromotionProviderConfig;
}): string | undefined {
	if (!isPromotionGitHostType(provider.type)) return undefined;
	const parsed = promotionGitHostConfigSchema.safeParse(provider.config);
	return parsed.success ? parsed.data.baseUrl : undefined;
}

/** A row we cannot decrypt or parse. The admin has to replace the credentials. */
function unreadableCredentialsError() {
	return new BadRequestError(
		'The stored provider credentials cannot be read. Update the provider to replace them.',
	);
}

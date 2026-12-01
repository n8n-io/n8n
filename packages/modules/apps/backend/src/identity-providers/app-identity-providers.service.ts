import {
	appIdentityProviderSchema,
	type AppIdentityProviderListResponse,
	type AppIdentityProviderResponse,
	type AppIdentityProviderSummary,
	type CreateAppIdentityProviderDto,
	type UpdateAppIdentityProviderDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import { Cipher } from 'n8n-core';

import type { AppIdentityProvider, AppOidcConfig } from './app-identity-provider.entity';
import { AppIdentityProviderRepository } from './app-identity-provider.repository';
import { discoverOidc } from './oidc-discovery';
import { AppAuthService } from '../auth/app-auth.service';
import { AppHostService } from '../serving/app-host.service';

function toResponse(
	{ id, name, type, config, createdAt, updatedAt }: AppIdentityProvider,
	usedByAppCount: number,
): AppIdentityProviderResponse {
	return {
		id,
		name,
		type,
		issuer: config.issuer,
		clientId: config.clientId,
		hasClientSecret: !!config.clientSecretEncrypted,
		usedByAppCount,
		createdAt: createdAt.toISOString(),
		updatedAt: updatedAt.toISOString(),
	};
}

/** Manages the identity providers that admins set up once and that apps reuse for sign-in. */
@Service()
export class AppIdentityProvidersService {
	constructor(
		private readonly providers: AppIdentityProviderRepository,
		private readonly cipher: Cipher,
		private readonly hosts: AppHostService,
		private readonly auth: AppAuthService,
		private readonly logger: Logger,
	) {}

	async list(): Promise<AppIdentityProviderListResponse> {
		const rows = await this.providers.listWithUsage();
		return {
			data: rows.map(({ provider, usedByAppCount }) => toResponse(provider, usedByAppCount)),
			redirectUrl: this.hosts.oidcCallbackUrl(),
		};
	}

	/** What app editors need to choose a provider. */
	async listSummaries(): Promise<AppIdentityProviderSummary[]> {
		const providers = await this.providers.list();
		return providers.map(({ id, name, type }) => ({ id, name, type }));
	}

	async get(id: string): Promise<AppIdentityProviderResponse> {
		const provider = await this.require(id);
		const apps = await this.providers.findAppsUsing(id);
		return toResponse(provider, apps.length);
	}

	async create(dto: CreateAppIdentityProviderDto): Promise<AppIdentityProviderResponse> {
		const { name, type, issuer, clientId, clientSecret } = dto;
		await this.assertDiscoverable(issuer, clientId, clientSecret);
		const provider = await this.providers.create({
			name,
			type,
			config: await this.config(issuer, clientId, clientSecret),
		});
		this.logger.debug('Created app identity provider.', { id: provider.id });
		return toResponse(provider, 0);
	}

	/** Checks the provider again only when its connection changes. */
	async update(
		id: string,
		dto: UpdateAppIdentityProviderDto,
	): Promise<AppIdentityProviderResponse> {
		const current = await this.require(id);
		const { name, clientSecret } = dto;
		const issuer = dto.issuer ?? current.config.issuer;
		const clientId = dto.clientId ?? current.config.clientId;
		let config = current.config;
		if (
			issuer !== current.config.issuer ||
			clientId !== current.config.clientId ||
			clientSecret !== undefined
		) {
			await this.assertDiscoverable(issuer, clientId, clientSecret ?? (await this.secret(current)));
			config = clientSecret
				? await this.config(issuer, clientId, clientSecret)
				: { ...current.config, issuer, clientId };
		}

		const updated = await this.providers.update(id, {
			...(name !== undefined && { name }),
			config,
		});
		if (!updated) throw new NotFoundError('Sign-in provider not found.');
		const apps = await this.providers.findAppsUsing(id);
		// The apps hold the provider in their cached sign-ins.
		for (const app of apps) this.auth.forgetApp(app.id);
		this.logger.debug('Updated app identity provider.', { id });
		return toResponse(updated, apps.length);
	}

	async delete(id: string): Promise<void> {
		await this.require(id);
		const apps = await this.providers.findAppsUsing(id);
		if (apps.length > 0) {
			const names = apps.map((app) => app.name).join(', ');
			throw new ConflictError(
				`These apps use this sign-in provider: ${names}. Change their sign-in first.`,
			);
		}
		if (!(await this.providers.delete(id))) throw new NotFoundError('Sign-in provider not found.');
		this.logger.debug('Deleted app identity provider.', { id });
	}

	private async require(id: string): Promise<AppIdentityProvider> {
		const provider = appIdentityProviderSchema.shape.id.safeParse(id).success
			? await this.providers.findById(id)
			: null;
		if (!provider) throw new NotFoundError('Sign-in provider not found.');
		return provider;
	}

	private async config(
		issuer: string,
		clientId: string,
		clientSecret: string | undefined,
	): Promise<AppOidcConfig> {
		return {
			issuer,
			clientId,
			...(clientSecret && { clientSecretEncrypted: await this.cipher.encryptV2(clientSecret) }),
		};
	}

	private async secret({ config }: AppIdentityProvider): Promise<string | undefined> {
		return config.clientSecretEncrypted
			? await this.cipher.decryptV2(config.clientSecretEncrypted)
			: undefined;
	}

	/** Reads the provider metadata, so a wrong issuer fails on save and not at sign-in. */
	private async assertDiscoverable(
		issuer: string,
		clientId: string,
		clientSecret: string | undefined,
	): Promise<void> {
		try {
			await discoverOidc(issuer, clientId, clientSecret);
		} catch {
			throw new BadRequestError(
				`n8n could not read the OpenID Connect settings of ${issuer}. Check the issuer URL.`,
			);
		}
	}
}

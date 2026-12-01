import {
	appSchema,
	type AppAuth,
	type CreateAppDto,
	type UpdateAppDto,
	type AppResponse,
	type AppListResponse,
	type ListAppsQueryDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, ProjectScopeService } from '@n8n/backend-services';
import { DbLock, DbLockService, TransactionRunner, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import { Cipher } from 'n8n-core';

import type { AppActor } from './app-events';
import { AppGrantRevocation } from './auth/app-grant-revocation';
import { appStorageLockSubKey } from './storage/app-storage-lock';
import { AppVersionRepository } from './versions/app-version.repository';
import { AppWorkspaceService } from './build/app-workspace.service';
import type { App, StoredAppOidcAuth } from './app.entity';
import { AppRepository } from './app.repository';
import { AppAuthService } from './auth/app-auth.service';
import { AppHostService } from './serving/app-host.service';

function toAuthResponse(auth: StoredAppOidcAuth | null): AppAuth {
	if (!auth) return { provider: 'n8n' };
	const { clientSecretEncrypted, previewWithN8n = true, ...rest } = auth;
	return { ...rest, previewWithN8n, hasClientSecret: !!clientSecretEncrypted };
}

function toResponse(app: App, hosts: AppHostService): AppResponse {
	return {
		id: app.id,
		projectId: app.projectId,
		name: app.name,
		namespace: app.namespace,
		auth: toAuthResponse(app.auth),
		draftVersionId: app.draftVersionId,
		publishedVersionId: app.publishedVersionId,
		publishedUrl: app.publishedVersionId ? hosts.origin(app.namespace) : null,
		signInRedirectUrl: hosts.oidcCallbackUrl(),
		createdAt: app.createdAt.toISOString(),
		updatedAt: app.updatedAt.toISOString(),
	};
}

@Service()
export class AppsService {
	constructor(
		private readonly appRepository: AppRepository,
		private readonly appVersions: AppVersionRepository,
		private readonly projectScopeService: ProjectScopeService,
		private readonly locks: DbLockService,
		private readonly workspaces: AppWorkspaceService,
		private readonly logger: Logger,
		private readonly hosts: AppHostService,
		private readonly events: EventService,
		private readonly cipher: Cipher,
		private readonly auth: AppAuthService,
		private readonly grants: AppGrantRevocation,
		private readonly txRunner: TransactionRunner,
	) {}

	async createApp(
		projectId: string,
		dto: CreateAppDto,
		options: { id?: string; actor?: AppActor } = {},
	): Promise<AppResponse> {
		if (options.id && !appSchema.shape.id.safeParse(options.id).success) {
			throw new BadRequestError('App IDs must be UUIDs.');
		}
		await this.assertProjectExists(projectId);
		this.assertValidNamespace(dto.namespace);
		const app = await this.appRepository.createApp(projectId, { ...dto, id: options.id });
		this.logger.debug('Created app.', { projectId, appId: app.id });
		this.events.emit('app-created', {
			...options.actor,
			appId: app.id,
			projectId,
		});
		return toResponse(app, this.hosts);
	}

	/** The longest namespace that forms valid app URLs on this instance. */
	maxNamespaceLength(): number {
		return this.hosts.maxNamespaceLength();
	}

	async getApp(projectId: string, appId: string): Promise<AppResponse> {
		this.assertValidAppId(appId);
		const app = await this.appRepository.findInProject(projectId, appId);
		if (!app) throw new NotFoundError('App not found');
		return toResponse(app, this.hosts);
	}

	async listApps(projectId: string, query: ListAppsQueryDto): Promise<AppListResponse> {
		await this.assertProjectExists(projectId);
		const { data, count } = await this.appRepository.list([projectId], query);
		return { data: data.map((app) => toResponse(app, this.hosts)), count };
	}

	/** The address where the app is served once published. Null for a namespace that has no valid host. */
	appUrl(namespace: string): string | null {
		return this.hosts.origin(namespace);
	}

	async listAppsForUser(user: User, query: ListAppsQueryDto): Promise<AppListResponse> {
		const projectIds = await this.projectScopeService.getProjectIds(user, ['app:list']);
		const { data, count } = await this.appRepository.list(projectIds, query);
		return { data: data.map((app) => toResponse(app, this.hosts)), count };
	}

	async updateApp(projectId: string, appId: string, dto: UpdateAppDto): Promise<AppResponse> {
		if (Object.keys(dto).length === 0) {
			throw new BadRequestError('Select an app field to update.');
		}
		this.assertValidAppId(appId);
		if (dto.namespace !== undefined) this.assertValidNamespace(dto.namespace);
		const { auth, ...fields } = dto;
		const app = await this.txRunner.run({}, async (ctx) => {
			const before =
				dto.namespace !== undefined || auth !== undefined
					? await this.appRepository.findInProject(projectId, appId, ctx)
					: null;
			if (auth !== undefined && !before) return null;
			const updated = await this.appRepository.updateApp(
				projectId,
				appId,
				{
					...fields,
					...(auth !== undefined && { auth: await this.storeAuth(auth, before?.auth ?? null) }),
				},
				ctx,
			);
			// The callback URLs change with the namespace. Revoke the clients of the old URLs.
			if (updated && before && before.namespace !== updated.namespace) {
				await this.grants.revokeApps([before], ctx);
			}
			return updated;
		});
		if (!app) throw new NotFoundError('App not found');
		this.logger.debug('Updated app.', { projectId, appId });
		if (auth !== undefined) this.auth.forgetApp(appId);
		return toResponse(app, this.hosts);
	}

	async deleteApp(projectId: string, appId: string, actor?: AppActor) {
		this.assertValidAppId(appId);
		const deleted = await this.locks.withLockContext(
			DbLock.APPS_STORAGE,
			async (ctx) => {
				const app = await this.appRepository.findInProject(projectId, appId, ctx);
				if (!app) return null;
				if (await this.appVersions.hasRunningBuild(appId, ctx)) {
					throw new ConflictError(
						'The app has a running build. Wait for the build to finish before deleting it.',
					);
				}
				if (!(await this.appRepository.deleteInProject(projectId, appId, ctx))) return null;
				await this.grants.revokeApps([app], ctx);
				return app;
			},
			{ subKey: appStorageLockSubKey(appId) },
		);
		if (!deleted) {
			throw new NotFoundError('App not found');
		}
		this.logger.debug('Deleted app.', { projectId, appId });
		this.events.emit('app-deleted', {
			...actor,
			appId,
			wasPublished: deleted.publishedVersionId !== null,
		});
		try {
			await this.workspaces.delete(projectId, appId);
		} catch (error) {
			this.logger.warn('Could not delete app sandbox.', { appId, error });
		}
	}

	/** Encrypts a new client secret. An omitted secret keeps the stored one. */
	private async storeAuth(
		input: NonNullable<UpdateAppDto['auth']>,
		current: StoredAppOidcAuth | null,
	): Promise<StoredAppOidcAuth | null> {
		if (input.provider === 'n8n') return null;
		const { clientSecret, ...config } = input;
		const clientSecretEncrypted = clientSecret
			? await this.cipher.encryptV2(clientSecret)
			: current?.clientSecretEncrypted;
		return { ...config, ...(clientSecretEncrypted && { clientSecretEncrypted }) };
	}

	private assertValidNamespace(namespace: string) {
		if (!this.hosts.origin(namespace) || !this.hosts.previewOrigin(namespace)) {
			throw new BadRequestError(
				'This namespace produces an invalid app URL for this instance. Choose another namespace.',
			);
		}
	}

	private assertValidAppId(appId: string) {
		if (!appSchema.shape.id.safeParse(appId).success) {
			throw new NotFoundError('App not found');
		}
	}

	private async assertProjectExists(projectId: string) {
		if (!(await this.appRepository.projectExists(projectId))) {
			throw new NotFoundError('Project not found');
		}
	}
}

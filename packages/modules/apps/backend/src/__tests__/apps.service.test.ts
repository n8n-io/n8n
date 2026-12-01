import { CreateAppDto, ListAppsQueryDto, UpdateAppDto } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, ProjectScopeService, UrlService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import {
	DbLock,
	DbLockService,
	TransactionRunner,
	type OperationContext,
	type User,
} from '@n8n/db';
import { BadRequestError, ConflictError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { appStorageLockSubKey } from '../storage/app-storage-lock';
import { AppVersionRepository } from '../versions/app-version.repository';
import { AppWorkspaceService } from '../build/app-workspace.service';
import { AppGrantRevocation } from '../auth/app-grant-revocation';
import type { App } from '../app.entity';
import { AppRepository } from '../app.repository';
import { AppsConfig } from '../apps.config';
import { AppAuthService } from '../auth/app-auth.service';
import { AppsService } from '../apps.service';
import type { AppIdentityProvider } from '../identity-providers/app-identity-provider.entity';
import { AppIdentityProviderRepository } from '../identity-providers/app-identity-provider.repository';
import { AppHostService } from '../serving/app-host.service';

const txCtx: OperationContext = { trx: mock() };

/** An app that signs visitors in with n8n. */
const appMock = (fields: Partial<App>) =>
	mock<App>({ identityProviderId: null, identityProvider: null, auth: null, ...fields });

function createService({ deploymentType = 'default', host = 'n8n.example.net' } = {}) {
	const appRepository = mock<AppRepository>();
	const appVersions = mock<AppVersionRepository>();
	const projectScopeService = mock<ProjectScopeService>();
	const locks = mock<DbLockService>();
	const workspaces = mock<AppWorkspaceService>();
	const logger = mock<Logger>();
	const events = mock<EventService>();
	const grants = mock<AppGrantRevocation>();
	const txRunner = mock<TransactionRunner>();
	txRunner.run.mockImplementation(async (_ctx, fn) => await fn(txCtx));
	const configuredHosts = new AppHostService(
		mock<AppsConfig>({ baseUrl: 'https://apps.example.com' }),
		mock<GlobalConfig>({
			host,
			deployment: mock<GlobalConfig['deployment']>({ type: deploymentType }),
			sentry: mock<GlobalConfig['sentry']>({ deploymentName: host.split('.')[0] }),
		}),
		mock<UrlService>({
			getInstanceBaseUrl: () => 'https://n8n.example.net',
			getWebhookBaseUrl: () => 'https://hooks.example.net',
		}),
	);
	const hosts = mock<AppHostService>();
	hosts.origin.mockImplementation((namespace) => configuredHosts.origin(namespace));
	hosts.previewOrigin.mockImplementation((namespace) => configuredHosts.previewOrigin(namespace));
	locks.withLockContext.mockImplementation(async (_key, fn) => await fn({}));
	appVersions.hasRunningBuild.mockResolvedValue(false);
	const auth = mock<AppAuthService>();
	const identityProviders = mock<AppIdentityProviderRepository>();
	const service = new AppsService(
		appRepository,
		appVersions,
		projectScopeService,
		locks,
		workspaces,
		logger,
		hosts,
		events,
		identityProviders,
		auth,
		grants,
		txRunner,
	);
	return {
		service,
		appRepository,
		appVersions,
		projectScopeService,
		locks,
		workspaces,
		logger,
		hosts,
		events,
		auth,
		grants,
		identityProviders,
	};
}

describe('AppsService', () => {
	it.each([
		{ access: 'project list grants', projectIds: ['project-1'] },
		{ access: 'no list grants', projectIds: [] },
		{ access: 'global list grants', projectIds: null },
	])('filters the overview through $access', async ({ projectIds }) => {
		const { service, appRepository, projectScopeService } = createService();
		const user = mock<User>();
		const query = ListAppsQueryDto.parse({});
		projectScopeService.getProjectIds.mockResolvedValue(projectIds);
		appRepository.list.mockResolvedValue({ data: [], count: 0 });

		expect(await service.listAppsForUser(user, query)).toEqual({ data: [], count: 0 });
		expect(projectScopeService.getProjectIds).toHaveBeenCalledWith(user, ['app:list']);
		expect(appRepository.list).toHaveBeenCalledWith(projectIds, query);
	});

	it('creates an app in the project', async () => {
		const { service, appRepository } = createService();
		const dto = CreateAppDto.parse({ name: 'App', namespace: 'app' });
		const app = appMock({
			auth: null,
			id: '11111111-1111-4111-8111-111111111111',
			projectId: 'project-1',
			...dto,
			draftVersionId: null,
			publishedVersionId: null,
			createdAt: new Date('2026-10-13T00:00:00.000Z'),
			updatedAt: new Date('2026-10-13T00:00:00.000Z'),
		});
		appRepository.projectExists.mockResolvedValue(true);
		appRepository.createApp.mockResolvedValue(app);

		const response = await service.createApp('project-1', dto);
		expect(appRepository.createApp).toHaveBeenCalledExactlyOnceWith('project-1', dto);
		expect(response).toMatchObject({ id: app.id, projectId: 'project-1' });
	});

	it('creates an app with a caller-provided id', async () => {
		const { service, appRepository } = createService();
		const dto = CreateAppDto.parse({ name: 'App', namespace: 'app' });
		const id = '0190a5d2-6f4b-7c3e-8a1d-2b3c4d5e6f70';
		appRepository.projectExists.mockResolvedValue(true);
		appRepository.createApp.mockResolvedValue(
			appMock({ id, namespace: 'app', createdAt: new Date(), updatedAt: new Date() }),
		);

		await service.createApp('project-1', dto, { id });

		expect(appRepository.createApp).toHaveBeenCalledExactlyOnceWith('project-1', {
			...dto,
			id,
		});
	});

	it('rejects a caller-provided id that is not a UUID', async () => {
		const { service, appRepository } = createService();
		const dto = CreateAppDto.parse({ name: 'App', namespace: 'app' });

		await expect(service.createApp('project-1', dto, { id: 'not-a-uuid' })).rejects.toThrow(
			BadRequestError,
		);
		expect(appRepository.createApp).not.toHaveBeenCalled();
	});

	it('returns not found when creating an app in a missing project', async () => {
		const { service, appRepository } = createService();
		const dto = CreateAppDto.parse({ name: 'App', namespace: 'app' });
		appRepository.projectExists.mockResolvedValue(false);

		const creation = service.createApp('project-1', dto);
		await expect(creation).rejects.toThrow(NotFoundError);
		await expect(creation).rejects.toThrow('Project not found');
		expect(appRepository.projectExists).toHaveBeenCalledExactlyOnceWith('project-1');
		expect(appRepository.createApp).not.toHaveBeenCalled();
	});

	it('returns not found when listing apps in a missing project', async () => {
		const { service, appRepository } = createService();
		const query = ListAppsQueryDto.parse({});
		appRepository.projectExists.mockResolvedValue(false);

		const listing = service.listApps('project-1', query);
		await expect(listing).rejects.toThrow(NotFoundError);
		await expect(listing).rejects.toThrow('Project not found');
		expect(appRepository.projectExists).toHaveBeenCalledExactlyOnceWith('project-1');
		expect(appRepository.list).not.toHaveBeenCalled();
	});

	it('updates an app and maps the returned row to the response', async () => {
		const { service, appRepository, hosts } = createService();
		const appId = '11111111-1111-4111-8111-111111111111';
		const dto = UpdateAppDto.parse({
			name: 'Updated app',
			namespace: 'updated-app',
		});
		const app = appMock({
			auth: null,
			id: appId,
			projectId: 'project-1',
			...(dto as Partial<App>),
			draftVersionId: '22222222-2222-4222-8222-222222222222',
			publishedVersionId: '33333333-3333-4333-8333-333333333333',
			createdAt: new Date('2026-10-13T00:00:00.000Z'),
			updatedAt: new Date('2026-10-14T00:00:00.000Z'),
		});
		appRepository.updateApp.mockResolvedValue(app);
		hosts.origin.mockReturnValue('https://updated-app.apps.example.com');

		const response = await service.updateApp('project-1', appId, dto);

		expect(appRepository.updateApp).toHaveBeenCalledExactlyOnceWith('project-1', appId, dto, txCtx);
		expect(hosts.origin).toHaveBeenCalledWith('updated-app');
		expect(response).toEqual({
			id: appId,
			projectId: 'project-1',
			name: 'Updated app',
			namespace: 'updated-app',
			auth: { provider: 'n8n' },
			draftVersionId: '22222222-2222-4222-8222-222222222222',
			publishedVersionId: '33333333-3333-4333-8333-333333333333',
			createdAt: '2026-10-13T00:00:00.000Z',
			publishedUrl: 'https://updated-app.apps.example.com',
			updatedAt: '2026-10-14T00:00:00.000Z',
		});
	});

	it.each([
		{ deploymentType: 'default', host: 'n8n.example.net', url: 'https://todos.apps.example.com' },
		{
			deploymentType: 'cloud',
			host: 'test.app.n8n.cloud',
			url: 'https://todos--test.apps.example.com',
		},
	])('returns the app URL of a namespace on a $deploymentType host', ({ url, ...config }) => {
		const { service } = createService(config);

		expect(service.appUrl('todos')).toBe(url);
	});

	it('returns no app URL for a namespace without a valid host', () => {
		const { service } = createService({ deploymentType: 'cloud', host: 'foo-bar1.app.n8n.cloud' });

		expect(service.appUrl('a'.repeat(54))).toBeNull();
	});

	it.each([
		{ deploymentType: 'cloud', host: 'test.app.n8n.cloud', maxLength: 48 },
		{ deploymentType: 'cloud', host: 'foo-bar1.app.n8n.cloud', maxLength: 44 },
		{ deploymentType: 'default', host: 'test.app.n8n.cloud', maxLength: 54 },
	])('accepts namespaces at the limit for $deploymentType host $host', async (config) => {
		const { service, appRepository } = createService(config);
		const appId = '11111111-1111-4111-8111-111111111111';
		const namespace = 'a'.repeat(config.maxLength);
		const dto = CreateAppDto.parse({ name: 'App', namespace });
		const app = appMock({
			auth: null,
			id: appId,
			...dto,
			publishedVersionId: null,
			createdAt: new Date('2026-10-13T00:00:00.000Z'),
			updatedAt: new Date('2026-10-13T00:00:00.000Z'),
		});
		appRepository.projectExists.mockResolvedValue(true);
		appRepository.createApp.mockResolvedValue(app);
		appRepository.updateApp.mockResolvedValue(app);

		await expect(service.createApp('project-1', dto)).resolves.toMatchObject({ namespace });
		await expect(service.updateApp('project-1', appId, { namespace })).resolves.toMatchObject({
			namespace,
		});
		expect(appRepository.createApp).toHaveBeenCalledExactlyOnceWith('project-1', dto);
		expect(appRepository.updateApp).toHaveBeenCalledExactlyOnceWith(
			'project-1',
			appId,
			{ namespace },
			txCtx,
		);
	});

	it.each([
		{ host: 'test.app.n8n.cloud', namespace: 'a'.repeat(49) },
		{ host: 'foo-bar1.app.n8n.cloud', namespace: 'a'.repeat(45) },
	])(
		'rejects namespace "$namespace" before writing for Cloud host $host',
		async ({ host, namespace }) => {
			const { service, appRepository } = createService({ deploymentType: 'cloud', host });
			const appId = '11111111-1111-4111-8111-111111111111';
			const dto = CreateAppDto.parse({ name: 'App', namespace });
			appRepository.projectExists.mockResolvedValue(true);
			const message =
				'This namespace produces an invalid app URL for this instance. Choose another namespace.';

			await expect(service.createApp('project-1', dto)).rejects.toThrow(message);
			await expect(
				service.updateApp('project-1', appId, { namespace: dto.namespace }),
			).rejects.toThrow(message);
			expect(appRepository.createApp).not.toHaveBeenCalled();
			expect(appRepository.updateApp).not.toHaveBeenCalled();
		},
	);

	it('updates other fields without validating the existing namespace', async () => {
		const { service, appRepository, hosts } = createService({
			deploymentType: 'cloud',
			host: 'test.app.n8n.cloud',
		});
		const appId = '11111111-1111-4111-8111-111111111111';
		appRepository.updateApp.mockResolvedValue(
			appMock({
				auth: null,
				id: appId,
				name: 'Updated app',
				namespace: 'a'.repeat(63),
				publishedVersionId: null,
				createdAt: new Date('2026-10-13T00:00:00.000Z'),
				updatedAt: new Date('2026-10-13T00:00:00.000Z'),
			}),
		);

		await expect(
			service.updateApp('project-1', appId, { name: 'Updated app' }),
		).resolves.toMatchObject({
			name: 'Updated app',
			publishedUrl: null,
		});
		expect(appRepository.updateApp).toHaveBeenCalledExactlyOnceWith(
			'project-1',
			appId,
			{ name: 'Updated app' },
			txCtx,
		);
		expect(hosts.origin).not.toHaveBeenCalled();
	});

	it('revokes the grants of the old namespace in the update transaction', async () => {
		const { service, appRepository, grants } = createService();
		const appId = '11111111-1111-4111-8111-111111111111';
		const before = appMock({ id: appId, namespace: 'old-app' });
		appRepository.findInProject.mockResolvedValue(before);
		appRepository.updateApp.mockResolvedValue(
			appMock({
				id: appId,
				namespace: 'new-app',
				publishedVersionId: null,
				createdAt: new Date('2026-10-13T00:00:00.000Z'),
				updatedAt: new Date('2026-10-13T00:00:00.000Z'),
			}),
		);

		await service.updateApp('project-1', appId, { namespace: 'new-app' });

		expect(appRepository.findInProject).toHaveBeenCalledExactlyOnceWith('project-1', appId, txCtx);
		expect(grants.revokeApps).toHaveBeenCalledExactlyOnceWith([before], txCtx);
	});

	it.each([
		{ case: 'the namespace stays the same', dto: { namespace: 'same-app' } },
		{ case: 'only the name changes', dto: { name: 'Renamed' } },
	])('keeps the grants when $case', async ({ dto }) => {
		const { service, appRepository, grants } = createService();
		const appId = '11111111-1111-4111-8111-111111111111';
		const row = appMock({
			id: appId,
			namespace: 'same-app',
			publishedVersionId: null,
			createdAt: new Date('2026-10-13T00:00:00.000Z'),
			updatedAt: new Date('2026-10-13T00:00:00.000Z'),
		});
		appRepository.findInProject.mockResolvedValue(row);
		appRepository.updateApp.mockResolvedValue(row);

		await service.updateApp('project-1', appId, dto);

		expect(grants.revokeApps).not.toHaveBeenCalled();
	});

	it('rejects empty metadata updates', async () => {
		const { service, appRepository } = createService();

		await expect(service.updateApp('project-1', 'app-1', {})).rejects.toThrow(BadRequestError);
		expect(appRepository.updateApp).not.toHaveBeenCalled();
	});

	it('returns not found when an app is not in the requested project', async () => {
		const { service, appRepository } = createService();
		const appId = '11111111-1111-4111-8111-111111111111';
		appRepository.findInProject.mockResolvedValue(null);

		await expect(service.getApp('project-1', appId)).rejects.toThrow(NotFoundError);
		expect(appRepository.findInProject).toHaveBeenCalledWith('project-1', appId);
	});

	it.each(['getApp', 'updateApp', 'deleteApp'] as const)(
		'returns not found for a malformed app ID in %s',
		async (method) => {
			const { service, appRepository, workspaces } = createService();

			await expect(service[method]('project-1', 'app-1', { name: 'Updated app' })).rejects.toThrow(
				NotFoundError,
			);
			expect(appRepository.findInProject).not.toHaveBeenCalled();
			expect(appRepository.updateApp).not.toHaveBeenCalled();
			expect(appRepository.deleteInProject).not.toHaveBeenCalled();
			expect(workspaces.delete).not.toHaveBeenCalled();
		},
	);

	it.each([1, 0])('handles app deletion when %i rows match', async (affected) => {
		const { service, appRepository, appVersions, locks, workspaces, grants } = createService();
		const appId = '11111111-1111-4111-8111-111111111111';
		const ctx = mock<OperationContext>();
		const app = appMock({ id: appId });
		appRepository.findInProject.mockResolvedValue(app);
		appRepository.deleteInProject.mockResolvedValue(affected === 1);
		locks.withLockContext.mockImplementation(async (_key, fn) => {
			expect(appVersions.hasRunningBuild).not.toHaveBeenCalled();
			const result = await fn(ctx);
			expect(appVersions.hasRunningBuild).toHaveBeenCalledExactlyOnceWith(appId, ctx);
			expect(workspaces.delete).not.toHaveBeenCalled();
			return result;
		});

		const deletion = service.deleteApp('project-1', appId);
		if (affected) {
			await expect(deletion).resolves.toBeUndefined();
			expect(workspaces.delete).toHaveBeenCalledExactlyOnceWith('project-1', appId);
			expect(grants.revokeApps).toHaveBeenCalledExactlyOnceWith([app], ctx);
		} else {
			await expect(deletion).rejects.toThrow(NotFoundError);
			expect(workspaces.delete).not.toHaveBeenCalled();
			expect(grants.revokeApps).not.toHaveBeenCalled();
		}
		expect(appRepository.findInProject).toHaveBeenCalledWith('project-1', appId, ctx);
		expect(appRepository.deleteInProject).toHaveBeenCalledWith('project-1', appId, ctx);
		expect(locks.withLockContext).toHaveBeenCalledWith(DbLock.APPS_STORAGE, expect.any(Function), {
			subKey: appStorageLockSubKey(appId),
		});
	});

	it('returns not found before checking builds when the app is not in the project', async () => {
		const { service, appRepository, appVersions, workspaces } = createService();
		const appId = '11111111-1111-4111-8111-111111111111';
		appRepository.findInProject.mockResolvedValue(null);
		appVersions.hasRunningBuild.mockResolvedValue(true);

		await expect(service.deleteApp('project-1', appId)).rejects.toThrow(NotFoundError);
		expect(appVersions.hasRunningBuild).not.toHaveBeenCalled();
		expect(appRepository.deleteInProject).not.toHaveBeenCalled();
		expect(workspaces.delete).not.toHaveBeenCalled();
	});

	it('blocks deletion during a running build and allows it after the build finishes', async () => {
		const { service, appRepository, appVersions, locks, workspaces } = createService();
		const appId = '11111111-1111-4111-8111-111111111111';
		const ctx = mock<OperationContext>();
		locks.withLockContext.mockImplementation(async (_key, fn) => await fn(ctx));
		appRepository.findInProject.mockResolvedValue(appMock({ id: appId }));
		appRepository.deleteInProject.mockResolvedValue(true);
		appVersions.hasRunningBuild.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

		const deletion = service.deleteApp('project-1', appId);
		await expect(deletion).rejects.toThrow(ConflictError);
		await expect(deletion).rejects.toThrow(
			'The app has a running build. Wait for the build to finish before deleting it.',
		);
		expect(appVersions.hasRunningBuild).toHaveBeenCalledExactlyOnceWith(appId, ctx);
		expect(appRepository.deleteInProject).not.toHaveBeenCalled();
		expect(workspaces.delete).not.toHaveBeenCalled();

		await expect(service.deleteApp('project-1', appId)).resolves.toBeUndefined();
		expect(appRepository.deleteInProject).toHaveBeenCalledExactlyOnceWith('project-1', appId, ctx);
		expect(workspaces.delete).toHaveBeenCalledExactlyOnceWith('project-1', appId);
	});

	it('completes app deletion when sandbox teardown fails', async () => {
		const { service, appRepository, workspaces, logger } = createService();
		const appId = '11111111-1111-4111-8111-111111111111';
		const error = new Error('Provider unavailable.');
		appRepository.findInProject.mockResolvedValue(appMock({ id: appId }));
		appRepository.deleteInProject.mockResolvedValue(true);
		workspaces.delete.mockRejectedValue(error);

		await expect(service.deleteApp('project-1', appId)).resolves.toBeUndefined();
		expect(logger.warn).toHaveBeenCalledWith('Could not delete app sandbox.', { appId, error });
	});

	describe('telemetry events', () => {
		const appId = '11111111-1111-4111-8111-111111111111';
		const actor = { userId: 'user-1', threadId: 'thread-1' };
		const appRow = (fields: Partial<App>) =>
			appMock({
				id: appId,
				publishedVersionId: null,
				createdAt: new Date('2026-10-13T00:00:00.000Z'),
				updatedAt: new Date('2026-10-13T00:00:00.000Z'),
				auth: null,
				...fields,
			});

		it('emits app-created with the actor', async () => {
			const { service, appRepository, events } = createService();
			const dto = CreateAppDto.parse({ name: 'App', namespace: 'app' });
			appRepository.projectExists.mockResolvedValue(true);
			appRepository.createApp.mockResolvedValue(appRow({ projectId: 'project-1', ...dto }));

			await service.createApp('project-1', dto, { actor });

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('app-created', {
				...actor,
				appId,
				projectId: 'project-1',
			});
		});

		it('emits no app-created when the project is missing', async () => {
			const { service, appRepository, events } = createService();
			appRepository.projectExists.mockResolvedValue(false);

			await expect(
				service.createApp('project-1', CreateAppDto.parse({ name: 'App', namespace: 'app' })),
			).rejects.toThrow(NotFoundError);
			expect(events.emit).not.toHaveBeenCalled();
		});

		it('emits nothing when an app is updated', async () => {
			const { service, appRepository, events } = createService();
			appRepository.updateApp.mockResolvedValue(appRow({}));

			await service.updateApp('project-1', appId, { name: 'Renamed' });

			expect(appRepository.findInProject).not.toHaveBeenCalled();
			expect(events.emit).not.toHaveBeenCalled();
		});

		it.each([
			{ publishedVersionId: '33333333-3333-4333-8333-333333333333', wasPublished: true },
			{ publishedVersionId: null, wasPublished: false },
		])(
			'emits app-deleted with wasPublished $wasPublished',
			async ({ publishedVersionId, wasPublished }) => {
				const { service, appRepository, events } = createService();
				appRepository.findInProject.mockResolvedValue(appMock({ id: appId, publishedVersionId }));
				appRepository.deleteInProject.mockResolvedValue(true);

				await service.deleteApp('project-1', appId, { userId: 'user-1' });

				expect(events.emit).toHaveBeenCalledExactlyOnceWith('app-deleted', {
					userId: 'user-1',
					appId,
					wasPublished,
				});
			},
		);

		it('emits no app-deleted when nothing was deleted', async () => {
			const { service, appRepository, events } = createService();
			appRepository.findInProject.mockResolvedValue(appMock({ id: appId }));
			appRepository.deleteInProject.mockResolvedValue(false);

			await expect(service.deleteApp('project-1', appId)).rejects.toThrow(NotFoundError);
			expect(events.emit).not.toHaveBeenCalled();
		});
	});

	describe('sign-in setting', () => {
		const appId = '11111111-1111-4111-8111-111111111111';
		const providerId = '22222222-2222-4222-8222-222222222222';
		const provider = {
			id: providerId,
			name: 'Google',
			type: 'oidc',
			config: { issuer: 'https://accounts.example.com', clientId: 'client' },
		} as AppIdentityProvider;
		const input = {
			provider: 'identityProvider' as const,
			identityProviderId: providerId,
			allowedEmailDomains: ['example.com'],
		};
		// A plain object: `mock()` does not keep arrays such as `allowedEmailDomains`.
		const row = (fields: Pick<App, 'identityProvider' | 'auth'>) =>
			({
				id: appId,
				...fields,
				publishedVersionId: null,
				createdAt: new Date(),
				updatedAt: new Date(),
			}) as App;
		const n8nRow = row({ identityProvider: null, auth: null });

		it('forgets cached sign-ins only when the sign-in setting changes', async () => {
			const { service, appRepository, identityProviders, auth } = createService();
			identityProviders.findById.mockResolvedValue(provider);
			appRepository.updateApp.mockResolvedValue(n8nRow);

			await service.updateApp('project-1', appId, { name: 'Sales' });
			expect(auth.forgetApp).not.toHaveBeenCalled();

			await service.updateApp('project-1', appId, UpdateAppDto.parse({ auth: input }));
			expect(auth.forgetApp).toHaveBeenCalledExactlyOnceWith(appId);
		});

		it('stores the provider and the access policy, and names the provider in the response', async () => {
			const { service, appRepository, identityProviders } = createService();
			identityProviders.findById.mockResolvedValue(provider);
			const auth = { allowedEmailDomains: ['example.com'], previewWithN8n: true };
			appRepository.updateApp.mockResolvedValue(row({ identityProvider: provider, auth }));

			const response = await service.updateApp(
				'project-1',
				appId,
				UpdateAppDto.parse({ auth: input }),
			);

			expect(appRepository.updateApp).toHaveBeenCalledWith(
				'project-1',
				appId,
				{ identityProviderId: providerId, auth },
				txCtx,
			);
			expect(response.auth).toEqual({
				provider: 'identityProvider',
				identityProvider: { id: providerId, name: 'Google', type: 'oidc' },
				...auth,
			});
		});

		it('refuses a provider that does not exist', async () => {
			const { service, appRepository, identityProviders } = createService();
			identityProviders.findById.mockResolvedValue(null);

			await expect(
				service.updateApp('project-1', appId, UpdateAppDto.parse({ auth: input })),
			).rejects.toThrow(BadRequestError);
			expect(appRepository.updateApp).not.toHaveBeenCalled();
		});

		it('clears the provider when visitors sign in with n8n', async () => {
			const { service, appRepository } = createService();
			appRepository.updateApp.mockResolvedValue(n8nRow);

			const response = await service.updateApp('project-1', appId, {
				auth: { provider: 'n8n' },
			});

			expect(appRepository.updateApp).toHaveBeenCalledWith(
				'project-1',
				appId,
				{ identityProviderId: null, auth: null },
				txCtx,
			);
			expect(response.auth).toEqual({ provider: 'n8n' });
		});
	});
});

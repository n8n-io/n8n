import { ModuleRegistry } from '@n8n/backend-common';
import {
	type AppVersion,
	AppsService,
	AppBuildService,
	AppVersionService,
	AppBindingsService,
	AppPublicationService,
	AppChangeService,
	AppHostService,
} from '@n8n/backend-module-apps';
import { InstanceWriteAccessService, UrlService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { appActions } from '..';
import { Catalog } from '../../../catalog';
import type { Call } from '../../../operation';

import { userHasScopes } from '@/permissions.ee/check-access';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));

describe('App actions', () => {
	const call: Call = {
		user: Object.assign(new User(), { id: 'caller' }),
		ctx: {},
		scopes: [],
		editorScopes: ['app:list', 'app:read', 'app:create', 'app:update', 'app:delete'],
		signal: new AbortController().signal,
	};
	const registry = mockInstance(ModuleRegistry);
	const access = mockInstance(InstanceWriteAccessService);
	const apps = mockInstance(AppsService);
	const builds = mockInstance(AppBuildService);
	const versions = mockInstance(AppVersionService);
	const bindings = mockInstance(AppBindingsService);
	const publication = mockInstance(AppPublicationService);
	const changes = mockInstance(AppChangeService);
	const hosts = mockInstance(AppHostService);
	const urls = mockInstance(UrlService);
	const target = { projectId: 'team', appId: '0199d0e6-3509-75a5-841e-a2f8d1116541' };

	const catalog = new Catalog(appActions());
	async function invoke(name: string, input: unknown, tool = 'read_operation', caller = call) {
		return await catalog.execute(caller, tool, { name, input });
	}

	beforeEach(() => {
		vi.clearAllMocks();
		registry.isActive.mockImplementation((name) => name === 'apps');
		access.isReadOnly.mockReturnValue(false);
		vi.mocked(userHasScopes).mockResolvedValue(true);
	});

	const version = { ...target, versionId: '0199d0e6-3509-75a5-841e-a2f8d1116542' };
	const record = {
		id: target.appId,
		projectId: 'team',
		name: 'Sales',
		namespace: 'sales',
		draftVersionId: version.versionId,
		publishedVersionId: null,
		publishedUrl: null,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	};

	it('does not expose app operations when the module is inactive', async () => {
		registry.isActive.mockReturnValue(false);
		expect(catalog.tools(call).map(({ name }) => name)).toEqual(['discover_operations']);
		await expect(invoke('list_apps', {})).rejects.toThrow('Operation not available');
	});

	it('blocks retry on a read-only instance but allows build status checks', async () => {
		access.isReadOnly.mockReturnValue(true);
		builds.status.mockResolvedValue({
			versionId: version.versionId,
			status: 'failed',
			attempts: 2,
			statusUpdatedAt: null,
		});
		await expect(invoke('retry_app_build', version, 'write_operation')).rejects.toThrow(
			'read-only',
		);
		expect(builds.startBuild).not.toHaveBeenCalled();
		await expect(invoke('get_app_build', version)).resolves.toMatchObject({
			status: 'failed',
			attempts: 2,
		});
	});

	it('lists only apps visible to the caller and returns the next offset', async () => {
		const item = { ...record, internal: 'private' };
		apps.listAppsForUser.mockResolvedValue({ data: [item], count: 2 });
		await expect(invoke('list_apps', { limit: 1 })).resolves.toEqual({
			data: [record],
			count: 2,
			nextOffset: 1,
		});
		expect(apps.listAppsForUser).toHaveBeenCalledWith(call.user, {
			skip: 0,
			take: 1,
			sortBy: 'updatedAt:desc',
		});
	});

	it('starts a new draft from the Vue scaffold and keeps the build configuration', async () => {
		const input = {
			...target,
			baseVersionId: null,
			files: [{ path: 'src/App.vue', content: '<template>Sales</template>' }],
		};
		changes.commit.mockResolvedValue({
			versionId: version.versionId,
			status: 'succeeded',
			attempts: 1,
			statusUpdatedAt: null,
		});
		await expect(
			invoke(
				'create_app_version',
				{ ...input, files: [{ path: 'package.json', content: '{}' }] },
				'write_operation',
			),
		).rejects.toThrow('Invalid input');
		await expect(invoke('create_app_version', input, 'write_operation')).resolves.toMatchObject({
			status: 'succeeded',
		});
		const files = changes.commit.mock.calls[0][3];
		expect(files.get('src/App.vue')?.toString()).toBe('<template>Sales</template>');
		expect(files.get('package.json')?.toString()).toContain('vite build');
	});

	it('saves source on the selected version and returns only build metadata', async () => {
		versions.readSource.mockResolvedValue(new Map([['index.html', Buffer.from('keep')]]));
		changes.commit.mockResolvedValue({
			versionId: 'next',
			status: 'failed',
			attempts: 1,
			statusUpdatedAt: null,
			diagnostics: { stage: 'build', message: 'details', log: 'output' },
		});
		await expect(
			invoke(
				'create_app_version',
				{
					...target,
					baseVersionId: version.versionId,
					files: [{ path: 'src/App.vue', content: 'change' }],
				},
				'write_operation',
			),
		).resolves.toEqual({
			versionId: 'next',
			status: 'failed',
			attempts: 1,
			statusUpdatedAt: null,
			stage: 'build',
		});
		expect(changes.commit).toHaveBeenCalledWith(
			'team',
			target.appId,
			version.versionId,
			new Map([
				['index.html', Buffer.from('keep')],
				['src/App.vue', Buffer.from('change')],
			]),
			null,
			undefined,
			{ userId: 'caller' },
		);
	});

	it('checks access to the bound resource and leaves the workflow schema out of the result', async () => {
		const workflow = { kind: 'workflow' as const, key: 'orders', workflowId: 'orders' };
		const input = { ...target, baseVersionId: null, bindings: [workflow] };
		bindings.setBindings.mockResolvedValue({
			versionId: version.versionId,
			bindings: [
				{
					...workflow,
					name: 'Orders',
					published: true,
					input: {},
					output: { default: 'sample' },
				},
			],
			warnings: [],
		});
		await expect(invoke('set_app_bindings', input, 'write_operation')).rejects.toThrow(
			'Binding not available',
		);
		await expect(
			invoke('set_app_bindings', input, 'write_operation', {
				...call,
				scopes: ['workflow:execute'],
			}),
		).resolves.toEqual({
			versionId: version.versionId,
			bindings: [{ ...workflow, name: 'Orders', published: true }],
			warnings: [],
		});
		expect(bindings.setBindings).toHaveBeenCalledExactlyOnceWith(
			call.user,
			'team',
			target.appId,
			null,
			[workflow],
		);
	});

	it('requires each table operation when restoring an earlier binding', async () => {
		versions.getVersion.mockResolvedValue(
			mock<AppVersion>({
				bindings: [
					{
						kind: 'dataTable',
						key: 'sales',
						dataTableId: 'table',
						permissions: ['read', 'insert'],
					},
				],
			}),
		);
		const input = { ...version, baseVersionId: null };
		await expect(
			invoke('restore_app_version', input, 'write_operation', {
				...call,
				scopes: ['dataTableRow:read'],
			}),
		).rejects.toThrow('Binding not available');
		bindings.restoreVersion.mockResolvedValue(
			mock<AppVersion>({
				id: 'new',
				appId: target.appId,
				label: null,
				description: null,
				buildStatus: 'queued',
				bundleArtifactId: null,
				createdAt: new Date(record.createdAt),
				updatedAt: new Date(record.updatedAt),
			}),
		);
		await expect(
			invoke('restore_app_version', input, 'write_operation', {
				...call,
				scopes: ['dataTableRow:read', 'dataTableRow:create'],
			}),
		).resolves.toEqual({
			id: 'new',
			appId: target.appId,
			label: null,
			description: null,
			buildStatus: 'queued',
			hasBundle: false,
			createdAt: record.createdAt,
			updatedAt: record.updatedAt,
		});
		expect(bindings.restoreVersion).toHaveBeenCalledExactlyOnceWith(
			call.user,
			'team',
			target.appId,
			version.versionId,
			null,
		);
	});

	it('offers an editor link for a built preview, including on read-only instances', async () => {
		access.isReadOnly.mockReturnValue(true);
		apps.getApp.mockResolvedValue(record);
		hosts.previewOrigin.mockReturnValue('https://sales--preview.apps.example.com');
		urls.getInstanceBaseUrl.mockReturnValue('https://editor.example.com/n8n/?mode=private');
		versions.getVersion
			.mockResolvedValueOnce(mock<AppVersion>({ buildStatus: 'succeeded', bundleArtifactId: null }))
			.mockResolvedValueOnce(mock<AppVersion>({ buildStatus: 'succeeded', bundleArtifactId: 1 }));
		await expect(invoke('preview_app', version)).rejects.toThrow('Preview not available');
		await expect(invoke('preview_app', version)).resolves.toEqual({
			versionId: version.versionId,
			editorUrl: `https://editor.example.com/n8n/projects/team/apps/${target.appId}`,
		});
	});

	it('publishes only the app by default', async () => {
		apps.getApp.mockResolvedValue({ ...record, publishedVersionId: version.versionId });
		await expect(
			invoke('publish_app', { ...version, label: 'Release' }, 'write_operation'),
		).resolves.toMatchObject({ publishedVersionId: version.versionId });
		expect(bindings.publishResources).not.toHaveBeenCalled();
	});

	it('checks all resource grants before publishing resources and then the app', async () => {
		const input = { ...version, label: 'Release', publishResources: true };
		versions.getVersion.mockResolvedValue(
			mock<AppVersion>({
				bindings: [
					{ kind: 'workflow', key: 'orders', workflowId: 'orders' },
					{ kind: 'agent', key: 'assistant', agentId: 'assistant', permissions: ['chat'] },
				],
			}),
		);
		apps.getApp.mockResolvedValue({ ...record, publishedVersionId: version.versionId });
		await expect(
			invoke('publish_app', input, 'write_operation', { ...call, scopes: ['workflow:activate'] }),
		).rejects.toThrow('Cannot publish bound resources');
		await expect(
			invoke('publish_app', input, 'write_operation', {
				...call,
				scopes: ['workflow:activate', 'agent:publish'],
			}),
		).resolves.toMatchObject({ publishedVersionId: version.versionId });
		expect(publication.assertCanPublish).toHaveBeenCalledBefore(bindings.publishResources);
		expect(bindings.publishResources).toHaveBeenCalledExactlyOnceWith(
			call.user,
			'team',
			target.appId,
			version.versionId,
		);
		expect(bindings.publishResources).toHaveBeenCalledBefore(publication.publish);
		expect(publication.publish).toHaveBeenCalledExactlyOnceWith(
			'team',
			target.appId,
			version.versionId,
			{ label: 'Release' },
			{ userId: 'caller' },
		);
	});

	it('deletes only in a project where the caller can delete apps', async () => {
		vi.mocked(userHasScopes).mockImplementation(
			async (user, scopes, globalOnly, { projectId }) =>
				user.id === 'caller' &&
				scopes.includes('app:delete') &&
				!globalOnly &&
				projectId === 'team',
		);
		await expect(
			invoke('delete_app', { ...target, projectId: 'other' }, 'destructive_operation'),
		).rejects.toThrow('App not available');
		await expect(invoke('delete_app', target, 'destructive_operation')).resolves.toEqual({
			deleted: true,
		});
		expect(apps.deleteApp).toHaveBeenCalledExactlyOnceWith('team', target.appId, {
			userId: 'caller',
		});
	});
});

import type { McpObservability } from '@n8n/backend-services/observability';
import type { EventService, ProjectScopeService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type {
	McpServerRecord,
	McpServerRepository,
} from '../database/repositories/mcp-server.repository';
import type { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerDraftChangedError } from '../errors/mcp-server-draft-changed.error';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServerUrlReservedError } from '../errors/mcp-server-url-reserved.error';
import { McpServerUrlTakenError } from '../errors/mcp-server-url-taken.error';
import type { McpServerFilePort } from '../ports/file.port';
import type { RefreshTokenPort } from '../ports/refresh-token.port';
import type { McpServerDraftsService } from '../services/mcp-server-drafts.service';
import type { McpServerProtectedResource } from '../services/mcp-server-protected-resource.service';
import type { McpServerPublishService } from '../services/mcp-server-publish.service';
import type { McpServerToolsService } from '../services/mcp-server-tools.service';
import { McpServersService } from '../services/mcp-servers.service';

const PROJECT_ID = 'project-1';
const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';
const ACTOR = { userId: 'user-1', source: 'ui' as const };
const NOW = new Date('2026-12-04T12:00:00.000Z');
const VERSION_ID = '0190a8d6-4a2e-7000-8000-0000000000f1';

function serverRow(overrides: Partial<McpServerRecord> = {}): McpServerRecord {
	return mock<McpServerRecord>({
		id: SERVER_ID,
		versionId: VERSION_ID,
		draftVersionId: VERSION_ID,
		projectId: PROJECT_ID,
		name: 'Sales tools',
		slug: 'sales-tools',
		publishedSlug: 'sales-tools',
		pointer: 'draft',
		description: 'Old description',
		createdById: 'user-1',
		createdAt: new Date('2026-12-04T11:00:00.000Z'),
		updatedAt: NOW,
		deletedAt: null,
		...overrides,
	});
}

function setup() {
	const servers = mock<McpServerRepository>();
	const tools = mock<McpServerToolRepository>();
	const connections = mock<McpServerConnectionRepository>();
	const projectScopeService = mock<ProjectScopeService>();
	const events = mock<EventService>();
	const resources = mock<McpServerProtectedResource>();
	const refreshTokens = mock<RefreshTokenPort>();
	const drafts = mock<McpServerDraftsService>();
	const publishing = mock<McpServerPublishService>();
	const files = mock<McpServerFilePort>();
	const toolsService = mock<McpServerToolsService>();
	files.countByServers.mockResolvedValue(new Map());

	servers.findInProject.mockResolvedValue(serverRow());
	// Each save writes the changes to a new draft.
	drafts.save.mockImplementation(async (_projectId, _serverId, { changes = {} }, apply) => ({
		server: serverRow(changes),
		previous: serverRow(),
		result: apply
			? await apply({
					serverId: SERVER_ID,
					versionId: 'new-draft',
					slug: serverRow(changes).slug,
					previous: serverRow(),
					ctx: {},
				})
			: undefined,
	}));
	resources.serverUrl.mockImplementation(({ slug }) => `https://n8n.test/mcp-servers/${slug}`);
	resources.previewUrl.mockImplementation(
		({ slug }) => `https://n8n.test/mcp-servers/${slug}/preview`,
	);
	resources.urlsOf.mockImplementation(async ({ slug, publishedSlug }) => [
		...(publishedSlug === null ? [] : [`https://n8n.test/mcp-servers/${publishedSlug}`]),
		`https://n8n.test/mcp-servers/${slug}/preview`,
	]);
	servers.withProjects.mockImplementation(async (rows) =>
		rows.map((server) => ({ server, project: { name: 'Marketing', type: 'team' as const } })),
	);
	connections.listByServer.mockResolvedValue([]);

	const service = new McpServersService(
		servers,
		tools,
		connections,
		projectScopeService,
		events,
		resources,
		refreshTokens,
		drafts,
		publishing,
		files,
		toolsService,
		mock<McpObservability>(),
	);
	return {
		service,
		servers,
		tools,
		connections,
		events,
		refreshTokens,
		drafts,
		files,
		publishing,
		projectScopeService,
		toolsService,
	};
}

it('keeps the production URL on the published slug while the Test URL follows the draft', async () => {
	const { service, servers, publishing } = setup();
	servers.findInProject.mockResolvedValue(serverRow({ slug: 'new-tools' }));
	publishing.changeset.mockResolvedValue({
		draftVersionId: VERSION_ID,
		publishedVersionNumber: 1,
		name: { published: 'Sales tools', draft: 'Sales tools' },
		slug: { published: 'sales-tools', draft: 'new-tools' },
		description: { published: '', draft: '' },
		capabilities: [],
		blockers: [],
	});

	await expect(service.getWithChangeset(PROJECT_ID, SERVER_ID)).resolves.toMatchObject({
		serverUrl: 'https://n8n.test/mcp-servers/sales-tools',
		previewUrl: 'https://n8n.test/mcp-servers/new-tools/preview',
		changeset: { draftVersionId: VERSION_ID, blockers: [] },
	});
});

it('returns the new draft when a save separates the server and changeset reads', async () => {
	const { service, servers, publishing } = setup();
	servers.findInProject
		.mockResolvedValueOnce(serverRow())
		.mockResolvedValue(serverRow({ draftVersionId: 'new-draft', slug: 'new-tools' }));
	publishing.changeset.mockResolvedValue(mock({ draftVersionId: 'new-draft' }));

	await expect(service.getWithChangeset(PROJECT_ID, SERVER_ID)).resolves.toMatchObject({
		draftVersionId: 'new-draft',
		previewUrl: 'https://n8n.test/mcp-servers/new-tools/preview',
		changeset: { draftVersionId: 'new-draft' },
	});
});

it('refuses to show a review for a different draft', async () => {
	const { service, publishing } = setup();
	publishing.changeset.mockResolvedValue(mock({ draftVersionId: 'later-draft' }));

	await expect(service.getWithChangeset(PROJECT_ID, SERVER_ID)).rejects.toThrow(
		McpServerDraftChangedError,
	);
});

describe('McpServersService telemetry', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: NOW });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('emits mcp-server-updated when name and/or description changes without a slug change', async () => {
		const { service, events } = setup();

		await service.update(
			PROJECT_ID,
			SERVER_ID,
			{ name: 'Renamed', description: 'New desc' },
			ACTOR,
		);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-updated', {
			...ACTOR,
			serverId: SERVER_ID,
			fields: ['name', 'description'],
		});
	});

	it('emits only mcp-server-updated when one save changes URL and name, because the URL waits for the publish', async () => {
		const { service, events } = setup();

		await service.update(
			PROJECT_ID,
			SERVER_ID,
			{ name: 'Revenue tools', slug: 'revenue-tools' },
			ACTOR,
		);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-updated', {
			...ACTOR,
			serverId: SERVER_ID,
			fields: ['name'],
		});
	});

	it('ends only test connections and emits no event when the draft slug changes', async () => {
		const { service, events, connections, refreshTokens } = setup();

		await service.update(PROJECT_ID, SERVER_ID, { slug: 'new-slug' }, ACTOR);

		expect(events.emit).not.toHaveBeenCalled();
		expect(connections.deleteForServer).toHaveBeenCalledExactlyOnceWith(SERVER_ID, {}, 'preview');
		expect(refreshTokens.deleteForResource).not.toHaveBeenCalledWith(
			'https://n8n.test/mcp-servers/sales-tools',
			expect.anything(),
		);
	});

	it('ends the tokens of the old and the new Test URL in the save when the draft slug changes', async () => {
		const { service, refreshTokens } = setup();

		await service.update(PROJECT_ID, SERVER_ID, { slug: 'new-slug' }, ACTOR);

		expect(refreshTokens.deleteForResource.mock.calls).toEqual([
			['https://n8n.test/mcp-servers/sales-tools/preview', {}],
			['https://n8n.test/mcp-servers/new-slug/preview', {}],
		]);
	});

	it('keeps connections and tokens when the draft slug stays', async () => {
		const { service, connections, refreshTokens } = setup();

		await service.update(PROJECT_ID, SERVER_ID, { name: 'Renamed' }, ACTOR);

		expect(connections.deleteForServer).not.toHaveBeenCalled();
		expect(refreshTokens.deleteForResource).not.toHaveBeenCalled();
	});

	it('emits mcp-server-deleted with serverAgeSeconds and toolCount', async () => {
		const { service, servers, tools, events } = setup();
		servers.findInProject.mockResolvedValue(
			serverRow({ createdAt: new Date('2026-12-04T11:30:00.000Z') }),
		);
		servers.softDelete.mockResolvedValue(true);
		tools.countByVersions.mockResolvedValue(new Map([[VERSION_ID, 5]]));

		await service.delete(PROJECT_ID, SERVER_ID, ACTOR);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-deleted', {
			...ACTOR,
			serverId: SERVER_ID,
			projectId: PROJECT_ID,
			serverAgeSeconds: 1800,
			toolCount: 5,
		});
	});

	it('deletes the files of the server after the soft delete, because no cascade runs', async () => {
		const { service, servers, tools, files } = setup();
		servers.findInProject.mockResolvedValue(serverRow());
		servers.softDelete.mockResolvedValue(true);
		tools.countByVersions.mockResolvedValue(new Map());

		await service.delete(PROJECT_ID, SERVER_ID, ACTOR);

		expect(files.deleteAll).toHaveBeenCalledExactlyOnceWith({
			projectId: PROJECT_ID,
			serverId: SERVER_ID,
		});
		expect(servers.softDelete.mock.invocationCallOrder[0]).toBeLessThan(
			files.deleteAll.mock.invocationCallOrder[0],
		);
	});

	it('keeps the files when another request deleted the server between the lookup and the soft delete', async () => {
		const { service, servers, files } = setup();
		servers.findInProject.mockResolvedValue(serverRow());
		servers.softDelete.mockResolvedValue(false);

		await expect(service.delete(PROJECT_ID, SERVER_ID, ACTOR)).rejects.toThrow();

		expect(files.deleteAll).not.toHaveBeenCalled();
	});

	it('emits only mcp-server-created on successful create (no failure event)', async () => {
		const { service, servers, drafts, events } = setup();
		servers.projectExists.mockResolvedValue(true);
		drafts.create.mockResolvedValue(serverRow());

		await service.create(
			PROJECT_ID,
			{ name: 'Sales tools', slug: 'sales-tools', description: 'Old description' },
			ACTOR,
		);

		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-created', {
			...ACTOR,
			serverId: SERVER_ID,
			projectId: PROJECT_ID,
		});
	});

	describe('builder action failure events', () => {
		it('emits create_server failure without serverId and rethrows the exact error', async () => {
			const { service, servers, drafts, events } = setup();
			const urlTaken = new McpServerUrlTakenError();
			servers.projectExists.mockResolvedValue(true);
			drafts.create.mockRejectedValue(urlTaken);
			const assistantActor = { userId: 'user-1', source: 'assistant' as const, threadId: 't-1' };

			await expect(
				service.create(
					PROJECT_ID,
					{ name: 'Sales', slug: 'sales-tools', description: '' },
					assistantActor,
				),
			).rejects.toBe(urlTaken);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...assistantActor,
				action: 'create_server',
				errorReason: 'conflict',
				errorName: 'McpServerUrlTakenError',
			});
		});

		it('emits create_server not_found when the project does not exist', async () => {
			const { service, servers, events } = setup();
			servers.projectExists.mockResolvedValue(false);

			await expect(
				service.create(PROJECT_ID, { name: 'Sales', slug: 'sales-tools', description: '' }, ACTOR),
			).rejects.toBeInstanceOf(NotFoundError);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...ACTOR,
				action: 'create_server',
				errorReason: 'not_found',
				errorName: 'NotFoundError',
			});
		});

		it('emits update_server failure with serverId when DTO has no slug change', async () => {
			const { service, events } = setup();

			await expect(service.update(PROJECT_ID, SERVER_ID, {}, ACTOR)).rejects.toBeInstanceOf(
				BadRequestError,
			);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...ACTOR,
				action: 'update_server',
				errorReason: 'validation',
				errorName: 'BadRequestError',
				serverId: SERVER_ID,
			});
		});

		it('emits change_url failure with serverId when DTO includes a slug change', async () => {
			const { service, drafts, events } = setup();
			const reserved = new McpServerUrlReservedError();
			drafts.save.mockRejectedValue(reserved);
			const mcpActor = { userId: 'user-2', source: 'mcp' as const };

			await expect(
				service.update(PROJECT_ID, SERVER_ID, { name: 'Renamed', slug: 'reserved-slug' }, mcpActor),
			).rejects.toBe(reserved);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...mcpActor,
				action: 'change_url',
				errorReason: 'conflict',
				errorName: 'McpServerUrlReservedError',
				serverId: SERVER_ID,
			});
		});

		it('emits delete_server failure with serverId and rethrows the exact error', async () => {
			const { service, servers, refreshTokens, events } = setup();
			const dbError = new Error('connection lost: secret');
			servers.findInProject.mockResolvedValue(serverRow());
			refreshTokens.deleteForResource.mockRejectedValue(dbError);

			await expect(service.delete(PROJECT_ID, SERVER_ID, ACTOR)).rejects.toBe(dbError);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...ACTOR,
				action: 'delete_server',
				errorReason: 'unexpected',
				errorName: 'Error',
				serverId: SERVER_ID,
			});
		});

		it('emits delete_server not_found when server does not exist', async () => {
			const { service, servers, events } = setup();
			servers.findInProject.mockResolvedValue(null);

			await expect(service.delete(PROJECT_ID, SERVER_ID, ACTOR)).rejects.toBeInstanceOf(
				McpServerNotFoundError,
			);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...ACTOR,
				action: 'delete_server',
				errorReason: 'not_found',
				errorName: 'McpServerNotFoundError',
				serverId: SERVER_ID,
			});
		});

		it('sends no failure event when create saved the server and the response read throws', async () => {
			const { service, servers, drafts, events } = setup();
			const readError = new Error('read failed');
			servers.projectExists.mockResolvedValue(true);
			drafts.create.mockResolvedValue(serverRow());
			servers.withProjects.mockRejectedValue(readError);

			await expect(
				service.create(PROJECT_ID, { name: 'Sales', slug: 'sales-tools', description: '' }, ACTOR),
			).rejects.toBe(readError);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-created', {
				...ACTOR,
				serverId: SERVER_ID,
				projectId: PROJECT_ID,
			});
		});

		it('emits delete_server failure and keeps the server when the tool count throws', async () => {
			const { service, servers, tools, refreshTokens, events } = setup();
			servers.findInProject.mockResolvedValue(serverRow());
			tools.countByVersions.mockRejectedValue(new Error('read failed'));

			await expect(service.delete(PROJECT_ID, SERVER_ID, ACTOR)).rejects.toThrow('read failed');

			expect(servers.softDelete).not.toHaveBeenCalled();
			expect(refreshTokens.deleteForResource).not.toHaveBeenCalled();
			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...ACTOR,
				action: 'delete_server',
				errorReason: 'unexpected',
				errorName: 'Error',
				serverId: SERVER_ID,
			});
		});

		it('emits delete_server failure without serverId when the id is not a valid id', async () => {
			const { service, events } = setup();

			await expect(service.delete(PROJECT_ID, 'not a valid id', ACTOR)).rejects.toBeInstanceOf(
				McpServerNotFoundError,
			);

			expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-builder-action-failed', {
				...ACTOR,
				action: 'delete_server',
				errorReason: 'not_found',
				errorName: 'McpServerNotFoundError',
			});
		});
	});
});

describe('listUsing', () => {
	const user = mock<User>();
	const salesTools = { id: 'server-a', name: 'Sales tools', projectId: 'project-1' };
	const support = { id: 'server-b', name: 'Support', projectId: 'project-2' };

	it('names the servers that the user can read, and counts the others when the user can delete the resource', async () => {
		const { service, servers, projectScopeService, toolsService } = setup();
		servers.listUsing.mockResolvedValue([serverRow(salesTools), serverRow(support)]);
		projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
		toolsService.canDeleteTarget.mockResolvedValue(true);

		await expect(service.listUsing(user, 'workflow', 'wf-1')).resolves.toEqual({
			servers: [salesTools],
			hiddenCount: 1,
		});
		expect(servers.listUsing).toHaveBeenCalledWith('workflow', 'wf-1');
		expect(projectScopeService.getProjectIds).toHaveBeenCalledWith(user, ['mcpServer:read']);
		expect(toolsService.canDeleteTarget).toHaveBeenCalledWith(user, 'workflow', 'wf-1');
	});

	it('does not count the other servers when the user cannot archive or delete the resource', async () => {
		const { service, servers, projectScopeService, toolsService } = setup();
		servers.listUsing.mockResolvedValue([serverRow(salesTools), serverRow(support)]);
		projectScopeService.getProjectIds.mockResolvedValue(['project-1']);
		toolsService.canDeleteTarget.mockResolvedValue(false);

		await expect(service.listUsing(user, 'skill', 'skill-1')).resolves.toEqual({
			servers: [salesTools],
			hiddenCount: 0,
		});
	});

	it('names every server for a global scope, without a check of the resource', async () => {
		const { service, servers, projectScopeService, toolsService } = setup();
		servers.listUsing.mockResolvedValue([serverRow(salesTools), serverRow(support)]);
		projectScopeService.getProjectIds.mockResolvedValue(null);

		await expect(service.listUsing(user, 'agent', 'agent-1')).resolves.toEqual({
			servers: [salesTools, support],
			hiddenCount: 0,
		});
		expect(toolsService.canDeleteTarget).not.toHaveBeenCalled();
	});

	it('returns no servers, and reads no scopes, when no server uses the resource', async () => {
		const { service, servers, projectScopeService } = setup();
		servers.listUsing.mockResolvedValue([]);

		await expect(service.listUsing(user, 'workflow', 'wf-1')).resolves.toEqual({
			servers: [],
			hiddenCount: 0,
		});
		expect(projectScopeService.getProjectIds).not.toHaveBeenCalled();
	});
});

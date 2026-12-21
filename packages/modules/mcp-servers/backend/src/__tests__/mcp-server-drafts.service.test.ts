import type { McpServerApp } from '@n8n/api-types';
import type { TransactionRunner } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { McpServerVersion } from '../database/entities/mcp-server-version.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import type { McpServerVersionRepository } from '../database/repositories/mcp-server-version.repository';
import type {
	McpServerRecord,
	McpServerRepository,
} from '../database/repositories/mcp-server.repository';
import { McpServerDraftsService } from '../services/mcp-server-drafts.service';

const app: McpServerApp = {
	id: 'app',
	name: 'Sales',
	html: '<p>Sales</p>',
	entryToolIds: ['sales'],
	appOnlyToolIds: [],
	sharedToolIds: [],
	samples: { sales: { total: 42 } },
};

function setup() {
	const servers = mock<McpServerRepository>();
	const versions = mock<McpServerVersionRepository>();
	const tools = mock<McpServerToolRepository>();
	const tx: TransactionRunner = { run: async (ctx, fn) => await fn(ctx) };
	const drafts = new McpServerDraftsService(servers, versions, tools, tx);
	servers.lockInProject.mockResolvedValue(mock<McpServer>({ draftVersionId: 'draft' }));
	const draft = mock<McpServerRecord>({
		id: 'server',
		versionId: 'draft',
		draftVersionId: 'draft',
		versionNumber: 1,
		hasPendingChanges: true,
	});
	servers.findInProject.mockResolvedValue({ ...draft, apps: [app] });
	servers.moveDraft.mockResolvedValue(true);
	versions.insert.mockResolvedValue(mock<McpServerVersion>({ id: 'new' }));
	return { drafts, draft, servers, versions };
}

describe('McpServerDraftsService', () => {
	it.each([
		{ action: 'tool edit', changes: undefined, expected: [app] },
		{ action: 'server edit', changes: { name: 'Store' }, expected: [app] },
		{ action: 'app removal', changes: { apps: [] }, expected: [] },
	])('writes the apps of the next version on $action', async ({ changes, expected }) => {
		const { drafts, versions } = setup();

		await drafts.save('project', 'server', { userId: 'user', changes });

		expect(versions.insert).toHaveBeenCalledWith(expect.objectContaining({ apps: expected }), {});
	});

	it('uses the live apps on revert, not the apps of the current draft', async () => {
		const { drafts, draft, versions, servers } = setup();
		const live = { ...app, html: '<p>Live</p>' };
		servers.findPublishedInProject.mockResolvedValue({ ...draft, versionId: 'live', apps: [live] });

		await drafts.save('project', 'server', { userId: 'user', revert: true });

		expect(versions.insert).toHaveBeenCalledWith(expect.objectContaining({ apps: [live] }), {});
	});

	it('restores a version from before the server had apps', async () => {
		const { drafts, versions } = setup();
		versions.findInServer.mockResolvedValue(mock<McpServerVersion>({ id: 'old', apps: null }));

		await drafts.save('project', 'server', { userId: 'user', restoreVersionId: 'old' });

		expect(versions.insert).toHaveBeenCalledWith(
			expect.objectContaining({ serverId: 'server', apps: null }),
			{},
		);
	});

	it('keeps the apps when it republishes an unchanged version', async () => {
		const { drafts, versions } = setup();

		await drafts.publish('project', 'server', {
			userId: 'user',
			seenDraftVersionId: 'draft',
			label: { labelName: 'Next', labelDescription: null },
			prepare: async () => [],
		});

		expect(versions.insert).toHaveBeenCalledWith(expect.objectContaining({ apps: [app] }), {});
	});
});

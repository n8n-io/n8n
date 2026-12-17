import {
	CUSTOM_MCP_SERVERS_FLAG,
	CUSTOM_MCP_SERVERS_FLAG_VARIANT,
	type McpServerChangeset,
} from '@n8n/api-types';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerTool,
	findMcpServer,
	findMcpServerPublishEvents,
} from '@n8n/backend-module-mcp-servers/testing';
import { EventService, PostHogClient } from '@n8n/backend-services';
import {
	createActiveWorkflow,
	createTeamProject,
	createWorkflow,
	linkUserToProject,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import type { AssignableProjectRole } from '@n8n/permissions';
import { Container } from '@n8n/di';
import type { INode } from 'n8n-workflow';
import { v7 as uuidv7 } from 'uuid';

import { createCustomRoleWithScopeSlugs } from '../shared/db/roles';
import { createMember, createOwner } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';

const testServer = utils.setupTestServer({
	endpointGroups: ['mcp-servers'],
	modules: ['inbound-auth-core', 'oauth-jwe', 'oauth-server', 'mcp-servers'],
});

let owner: User;
let project: Project;
let ownerAgent: SuperAgentTest;

const serversPath = () => `/projects/${project.id}/mcp-servers`;
const resourceMetadataPath = (slug: string) =>
	`/.well-known/oauth-protected-resource/mcp-servers/${slug}`;

type ServerBody = {
	id: string;
	slug: string;
	publishedSlug: string | null;
	draftVersionId: string;
	publishState: {
		status: 'unpublished' | 'published';
		hasPendingChanges: boolean;
		publishedVersionNumber: number | null;
		draftVersionId: string;
	};
};

async function createServer(slug = 'sales-tools') {
	const response = await ownerAgent
		.post(serversPath())
		.send({ name: 'Sales tools', slug })
		.expect(200);
	return response.body.data as ServerBody;
}

const TRIGGER: INode = {
	id: 'trigger',
	name: 'Start',
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	typeVersion: 1.1,
	position: [0, 0],
	parameters: { inputSource: 'passthrough' },
};

async function addWorkflowTool(
	serverId: string,
	toolName: string,
	{ published = true, position = 0 }: { published?: boolean; position?: number } = {},
) {
	const attributes = { name: `Workflow of ${toolName}`, nodes: [TRIGGER], connections: {} };
	const workflow = published
		? await createActiveWorkflow(attributes, project)
		: await createWorkflow(attributes, project);
	const tool = await createMcpServerTool({
		id: uuidv7(),
		serverId,
		kind: 'workflow',
		targetId: workflow.id,
		toolName,
		description: `Description of ${toolName}`,
		position,
	});
	return { tool, workflow };
}

async function publish(serverId: string, draftVersionId: string, agent = ownerAgent) {
	return await agent
		.post(`${serversPath()}/${serverId}/publish`)
		.send({ draftVersionId, versionName: 'Add tools', description: 'Added: run_report' });
}

async function changeset(serverId: string) {
	const response = await ownerAgent.get(`${serversPath()}/${serverId}/changeset`).expect(200);
	return response.body.data as McpServerChangeset;
}

async function getServer(serverId: string) {
	const response = await ownerAgent.get(`${serversPath()}/${serverId}`).expect(200);
	return response.body.data as ServerBody;
}

beforeAll(async () => {
	owner = await createOwner();
	project = await createTeamProject('Marketing', owner);
	ownerAgent = testServer.authAgentFor(owner);
});

beforeEach(async () => {
	await clearMcpServerTables();
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) =>
			flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
	);
});

describe('Draft of a custom MCP server', () => {
	it('starts a new server as a draft that was never published', async () => {
		const created = await createServer();

		expect(created.publishState).toEqual({
			status: 'unpublished',
			hasPendingChanges: true,
			publishedVersionNumber: null,
			draftVersionId: created.draftVersionId,
		});
		expect(created.publishedSlug).toBeNull();
		await testServer.restlessAgent.get(resourceMetadataPath('sales-tools')).expect(404);
	});

	it('keeps the published version when a save changes the draft', async () => {
		const created = await createServer();
		await ownerAgent
			.post(`${serversPath()}/${created.id}/publish`)
			.send({ draftVersionId: created.draftVersionId, versionName: 'First version' })
			.expect(200);

		await ownerAgent
			.patch(`${serversPath()}/${created.id}`)
			.send({ name: 'Revenue tools', slug: 'revenue-tools' })
			.expect(200);

		const server = await getServer(created.id);
		expect(server.publishState).toMatchObject({
			status: 'published',
			hasPendingChanges: true,
			publishedVersionNumber: 1,
		});
		expect(server).toMatchObject({ slug: 'revenue-tools', publishedSlug: 'sales-tools' });
		// A new URL waits for the publish.
		await testServer.restlessAgent.get(resourceMetadataPath('sales-tools')).expect(200);
		await testServer.restlessAgent.get(resourceMetadataPath('revenue-tools')).expect(404);
	});
});

describe('Publish of a custom MCP server', () => {
	it('publishes the draft as the next number, with the label, the event, and the dependency versions', async () => {
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const created = await createServer();
		const { workflow } = await addWorkflowTool(created.id, 'run_report');

		const first = await publish(created.id, created.draftVersionId);
		expect(first.statusCode).toBe(200);
		expect(first.body.data.publishState).toEqual({
			status: 'published',
			hasPendingChanges: false,
			publishedVersionNumber: 1,
			draftVersionId: created.draftVersionId,
		});
		await testServer.restlessAgent.get(resourceMetadataPath('sales-tools')).expect(200);
		expect(emit).toHaveBeenCalledWith('mcp-server-published', {
			userId: owner.id,
			source: 'ui',
			serverId: created.id,
			projectId: project.id,
			versionNumber: 1,
			capabilityCount: 1,
			changedCapabilityCount: 1,
			firstPublish: true,
		});
		const [event] = await findMcpServerPublishEvents(created.id);
		expect(event).toMatchObject({
			event: 'published',
			userId: owner.id,
			dependencies: [{ kind: 'workflow', id: workflow.id, versionId: workflow.activeVersionId }],
		});

		const saved = await ownerAgent
			.patch(`${serversPath()}/${created.id}`)
			.send({ description: 'For the sales team.' })
			.expect(200);
		const second = await publish(created.id, saved.body.data.draftVersionId);
		expect(second.body.data.publishState.publishedVersionNumber).toBe(2);
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-published',
			expect.objectContaining({ versionNumber: 2, changedCapabilityCount: 0, firstPublish: false }),
		);
	});

	it('refuses a publish of a draft that moved, and answers with the new changeset', async () => {
		const created = await createServer();
		const saved = await ownerAgent
			.patch(`${serversPath()}/${created.id}`)
			.send({ name: 'Revenue tools' })
			.expect(200);

		const stale = await publish(created.id, created.draftVersionId);

		expect(stale.statusCode).toBe(409);
		expect(stale.body.meta.changeset).toMatchObject({
			draftVersionId: saved.body.data.draftVersionId,
			name: { published: null, draft: 'Revenue tools' },
		});
		expect((await getServer(created.id)).publishState.status).toBe('unpublished');
	});

	it('refuses a publish while a workflow of a tool is not published, and answers with the blockers', async () => {
		const created = await createServer();
		const { tool, workflow } = await addWorkflowTool(created.id, 'run_report', {
			published: false,
		});

		const blocked = await publish(created.id, created.draftVersionId);

		const blocker = {
			toolKey: tool.key,
			toolName: 'run_report',
			kind: 'workflow',
			targetId: workflow.id,
			targetName: 'Workflow of run_report',
			reason: 'not_published',
			brokenReason: 'not_published',
		};
		expect(blocked.statusCode).toBe(422);
		expect(blocked.body.meta.blockers).toEqual([blocker]);
		expect((await changeset(created.id)).blockers).toEqual([blocker]);
		expect((await getServer(created.id)).publishState.status).toBe('unpublished');
	});
});

describe('Unpublish of a custom MCP server', () => {
	it('keeps the draft and reserves the last public URL when the draft has a new slug', async () => {
		const created = await createServer();
		const path = `${serversPath()}/${created.id}`;
		await publish(created.id, created.draftVersionId);
		const edit = await ownerAgent.patch(path).send({ slug: 'new-slug' }).expect(200);
		const offline = await ownerAgent.post(`${path}/unpublish`).expect(200);
		expect(offline.body.data.draftVersionId).toBe(edit.body.data.draftVersionId);
		await ownerAgent.post(serversPath()).send({ name: 'Other', slug: created.slug }).expect(409);
		const share = await testServer.authlessAgent
			.get(`/mcp-servers/share/${created.slug}/public`)
			.expect(404);
		expect(share.body.meta).toEqual({ reason: 'unpublished' });
	});

	it('takes the server offline once and can republish without an edit', async () => {
		const created = await createServer();
		const path = `${serversPath()}/${created.id}/unpublish`;
		await ownerAgent.post(path).expect(400);
		await publish(created.id, created.draftVersionId);
		const emit = vi.spyOn(Container.get(EventService), 'emit');

		const offline = await ownerAgent.post(path).expect(200);
		expect(offline.body.data).toMatchObject({
			publishedSlug: null,
			publishState: { status: 'unpublished', publishedVersionNumber: null },
		});
		await testServer.restlessAgent.get(resourceMetadataPath(created.slug)).expect(404);
		await ownerAgent.post(path).expect(400);
		expect(await findMcpServerPublishEvents(created.id)).toMatchObject([
			{ event: 'published' },
			{ event: 'unpublished', versionId: created.draftVersionId, userId: owner.id },
		]);
		expect(emit).toHaveBeenCalledWith('mcp-server-unpublished', {
			serverId: created.id,
			projectId: project.id,
			userId: owner.id,
			source: 'ui',
			versionNumber: 1,
		});

		const again = await publish(created.id, offline.body.data.draftVersionId);
		expect(again.body.data.publishState.publishedVersionNumber).toBe(2);
		expect(emit).toHaveBeenCalledWith(
			'mcp-server-published',
			expect.objectContaining({ versionNumber: 2, firstPublish: false }),
		);
	});
});

describe('Revert of a custom MCP server', () => {
	it('copies the published fields and tools to a clean draft without moving the live version', async () => {
		const created = await createServer();
		const path = `${serversPath()}/${created.id}`;
		await ownerAgent.post(`${path}/revert`).expect(400);
		const { tool } = await addWorkflowTool(created.id, 'run_report');
		await publish(created.id, created.draftVersionId);
		await ownerAgent
			.patch(path)
			.send({ name: 'New name', slug: 'new-slug', description: 'Changed' })
			.expect(200);
		await ownerAgent.delete(`${path}/tools/${tool.key}`).expect(200);
		const edited = await getServer(created.id);
		await ownerAgent
			.post(`${path}/revert`)
			.query({ draftVersionId: created.draftVersionId })
			.expect(409);

		const reverted = await ownerAgent
			.post(`${path}/revert`)
			.query({ draftVersionId: edited.draftVersionId })
			.expect(200);
		const draftId = reverted.body.data.draftVersionId;
		expect(draftId).not.toBe(edited.draftVersionId);
		expect(draftId).not.toBe(created.draftVersionId);
		expect(await findMcpServer(created.id)).toMatchObject({
			publishedVersionId: created.draftVersionId,
			draftVersionId: draftId,
			versionNumber: null,
		});
		expect(reverted.body.data).toMatchObject({
			name: 'Sales tools',
			slug: 'sales-tools',
			description: '',
			publishState: { hasPendingChanges: false, publishedVersionNumber: 1 },
		});
		const detail = await ownerAgent.get(path).expect(200);
		expect(detail.body.data.tools).toMatchObject([
			{ id: tool.key, toolName: 'run_report', unpublishedChange: null },
		]);
		expect((await changeset(created.id)).capabilities).toEqual([]);
		await ownerAgent.post(`${path}/revert`).expect(400);
		expect((await publish(created.id, draftId)).statusCode).toBe(400);
		const list = await ownerAgent.get(serversPath()).expect(200);
		expect(list.body.data).toMatchObject([{ publishState: { hasPendingChanges: false } }]);
		await ownerAgent
			.patch(`${path}/tools/${tool.key}`)
			.send({ toolName: 'new_report' })
			.expect(200);
		expect((await getServer(created.id)).publishState.hasPendingChanges).toBe(true);
	});
});

describe('Changeset of a custom MCP server', () => {
	it('lists every capability as added before the first publish', async () => {
		const created = await createServer();
		const { tool } = await addWorkflowTool(created.id, 'run_report');

		expect(await changeset(created.id)).toEqual({
			draftVersionId: created.draftVersionId,
			publishedVersionNumber: null,
			name: { published: null, draft: 'Sales tools' },
			slug: { published: null, draft: 'sales-tools' },
			description: { published: null, draft: '' },
			capabilities: [
				{
					key: tool.key,
					kind: 'workflow',
					name: 'run_report',
					previousName: null,
					change: 'added',
				},
			],
			blockers: [],
		});
	});

	it('tells added, changed, and removed capabilities apart by their stable key', async () => {
		const created = await createServer();
		const { tool: kept } = await addWorkflowTool(created.id, 'run_report', { position: 0 });
		const { tool: renamed } = await addWorkflowTool(created.id, 'send_invoice', { position: 1 });
		const { tool: removed } = await addWorkflowTool(created.id, 'old_tool', { position: 2 });
		await publish(created.id, created.draftVersionId).then((r) => expect(r.statusCode).toBe(200));

		await ownerAgent
			.patch(`${serversPath()}/${created.id}/tools/${renamed.key}`)
			.send({ toolName: 'create_invoice' })
			.expect(200);
		await ownerAgent.delete(`${serversPath()}/${created.id}/tools/${removed.key}`).expect(200);
		const { tool: added } = await addWorkflowTool(created.id, 'post_to_slack', { position: 3 });
		await ownerAgent
			.patch(`${serversPath()}/${created.id}`)
			.send({ slug: 'revenue-tools' })
			.expect(200);

		const result = await changeset(created.id);
		expect(result).toMatchObject({
			publishedVersionNumber: 1,
			name: { published: 'Sales tools', draft: 'Sales tools' },
			slug: { published: 'sales-tools', draft: 'revenue-tools' },
		});
		expect(result.capabilities).toEqual([
			{
				key: renamed.key,
				kind: 'workflow',
				name: 'create_invoice',
				previousName: 'send_invoice',
				change: 'changed',
			},
			{
				key: added.key,
				kind: 'workflow',
				name: 'post_to_slack',
				previousName: null,
				change: 'added',
			},
			{
				key: removed.key,
				kind: 'workflow',
				name: 'old_tool',
				previousName: 'old_tool',
				change: 'removed',
			},
		]);

		const detail = await ownerAgent.get(`${serversPath()}/${created.id}`).expect(200);
		const changes = Object.fromEntries(
			detail.body.data.tools.map((t: { id: string; unpublishedChange: string | null }) => [
				t.id,
				t.unpublishedChange,
			]),
		);
		expect(changes).toEqual({ [kept.key]: null, [renamed.key]: 'changed', [added.key]: 'added' });
	});
});

describe('Version history of a custom MCP server', () => {
	it('restores an older version and its tools into a new draft without changing the live version', async () => {
		const created = await createServer();
		const path = `${serversPath()}/${created.id}`;
		const { tool } = await addWorkflowTool(created.id, 'run_report');
		await ownerAgent.delete(`${path}/tools/${tool.key}`).expect(200);
		const saved = await ownerAgent.patch(path).send({ name: 'Live', slug: 'live' }).expect(200);
		const draftVersionId = saved.body.data.draftVersionId as string;
		expect((await publish(created.id, draftVersionId)).statusCode).toBe(200);

		const restorePath = `${path}/versions/${created.draftVersionId}/restore`;
		const restored = await ownerAgent.post(restorePath).send({ draftVersionId }).expect(200);
		expect(restored.body.data.draftVersionId).not.toBe(created.draftVersionId);
		expect(restored.body.data).toMatchObject({
			name: 'Sales tools',
			slug: 'sales-tools',
			publishedSlug: 'live',
			publishState: { publishedVersionNumber: 1, hasPendingChanges: true },
		});
		expect((await changeset(created.id)).capabilities).toMatchObject([
			{ key: tool.key, name: 'run_report', change: 'added' },
		]);
		await ownerAgent.post(restorePath).send({ draftVersionId }).expect(409);
		const history = await ownerAgent.get(`${path}/versions`).expect(200);
		expect(history.body.data.total).toBe(4);
		expect(history.body.data.items[0].number).toBeNull();
		expect(history.body.data.items[1]).toMatchObject({ id: draftVersionId, isPublished: true });
	});

	it('changes only the label of a saved version', async () => {
		const created = await createServer();
		const path = `${serversPath()}/${created.id}/versions`;
		await ownerAgent
			.patch(`${path}/${created.draftVersionId}`)
			.send({ versionName: '  First draft ', description: 'Initial tools' })
			.expect(200);

		const history = await ownerAgent.get(path).expect(200);
		expect(history.body.data.items).toMatchObject([
			{
				id: created.draftVersionId,
				labelName: 'First draft',
				labelDescription: 'Initial tools',
				isDraft: true,
				isPublished: false,
			},
		]);
		expect(await getServer(created.id)).toMatchObject({ name: 'Sales tools', description: '' });
	});

	it('pages through versions and publish events in groups of 50, newest first', async () => {
		const created = await createServer();
		const path = `${serversPath()}/${created.id}`;
		let draftVersionId = created.draftVersionId;
		for (let i = 1; i <= 51; i++) {
			if (i > 1) {
				const saved = await ownerAgent
					.patch(path)
					.send({ description: `Release ${i}` })
					.expect(200);
				draftVersionId = saved.body.data.draftVersionId;
			}
			expect((await publish(created.id, draftVersionId)).statusCode).toBe(200);
		}

		for (const route of ['versions', 'publish-events']) {
			const first = await ownerAgent.get(`${path}/${route}`).expect(200);
			expect(first.body.data.total).toBe(51);
			expect(first.body.data.items).toHaveLength(50);
			expect(first.body.data.items[0].number).toBe(51);
			expect(first.body.data.items[49].number).toBe(2);
			const last = await ownerAgent.get(`${path}/${route}`).query({ offset: 50 }).expect(200);
			expect(last.body.data.items).toHaveLength(1);
			expect(last.body.data.items[0].number).toBe(1);
		}
	});

	it('keeps the history in its project and each version in its server', async () => {
		const created = await createServer();
		const other = await createServer('other');
		const otherProject = await createTeamProject('Other', owner);
		const wrongProject = `/projects/${otherProject.id}/mcp-servers/${created.id}`;
		await ownerAgent.get(`${wrongProject}/versions`).expect(404);
		await ownerAgent.get(`${wrongProject}/publish-events`).expect(404);
		for (const path of [
			`${wrongProject}/versions/${created.draftVersionId}`,
			`${serversPath()}/${created.id}/versions/${other.draftVersionId}`,
		]) {
			await ownerAgent.patch(path).send({ versionName: 'Changed' }).expect(404);
			await ownerAgent
				.post(`${path}/restore`)
				.send({ draftVersionId: created.draftVersionId })
				.expect(404);
		}
	});

	it('shows the saved versions and publish events with the author of each action', async () => {
		const created = await createServer();
		const path = `${serversPath()}/${created.id}`;
		const editor = await createMember();
		await linkUserToProject(editor, project, 'project:editor');
		const result = await publish(
			created.id,
			created.draftVersionId,
			testServer.authAgentFor(editor),
		);
		expect(result.statusCode).toBe(200);
		const saved = await ownerAgent.patch(path).send({ name: 'New draft' }).expect(200);

		const history = await ownerAgent.get(`${path}/versions`).expect(200);
		const { firstName, lastName } = owner.toIUser();
		expect(history.body.data.items).toMatchObject([
			{ id: saved.body.data.draftVersionId, isDraft: true, isPublished: false },
			{
				id: created.draftVersionId,
				isDraft: false,
				isPublished: true,
				labelName: 'Add tools',
				labelDescription: 'Added: run_report',
				author: `${firstName} ${lastName}`,
				createdAt: expect.any(String),
			},
		]);
		const timeline = await ownerAgent.get(`${path}/publish-events`).expect(200);
		expect(timeline.body.data.items).toEqual([
			{
				id: expect.any(Number),
				versionId: created.draftVersionId,
				event: 'published',
				// eslint-disable-next-line id-denylist -- The API uses this field for the version number.
				number: 1,
				labelName: 'Add tools',
				author: `${editor.firstName} ${editor.lastName}`,
				createdAt: expect.any(String),
			},
		]);
	});
});

describe('Publish routes while custom MCP servers are off', () => {
	it('answers 404 on the changeset and the publish when the flag is off', async () => {
		const created = await createServer();
		vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockResolvedValue(undefined);

		const path = `${serversPath()}/${created.id}`;
		const version = `${path}/versions/${created.draftVersionId}`;
		await ownerAgent.get(`${path}/versions`).expect(404);
		await ownerAgent.get(`${path}/publish-events`).expect(404);
		await ownerAgent.patch(version).send({ versionName: 'Changed' }).expect(404);
		await ownerAgent
			.post(`${version}/restore`)
			.send({ draftVersionId: created.draftVersionId })
			.expect(404);
		await ownerAgent.get(`${path}/changeset`).expect(404);
		expect((await publish(created.id, created.draftVersionId)).statusCode).toBe(404);
		await ownerAgent.post(`${serversPath()}/${created.id}/revert`).expect(404);
		await ownerAgent.post(`${serversPath()}/${created.id}/unpublish`).expect(404);
	});
});

describe('Publish scope of custom MCP servers', () => {
	async function agentWithRole(role: AssignableProjectRole) {
		const user = await createMember();
		await linkUserToProject(user, project, role);
		return testServer.authAgentFor(user);
	}

	it.each([
		['project:editor', 200],
		['project:admin', 200],
		['project:viewer', 403],
	] as const)('answers %s with %i on publish', async (role, status) => {
		const created = await createServer();
		const agent = await agentWithRole(role);

		expect((await publish(created.id, created.draftVersionId, agent)).statusCode).toBe(status);
	});

	it.each([
		['project:editor', 200],
		['project:admin', 200],
		['project:viewer', 403],
	] as const)('answers %s with %i on revert and unpublish', async (role, status) => {
		const created = await createServer();
		const agent = await agentWithRole(role);
		const path = `${serversPath()}/${created.id}`;
		await publish(created.id, created.draftVersionId);
		await ownerAgent.patch(path).send({ name: 'Changed' }).expect(200);
		await agent.post(`${path}/revert`).expect(status);
		await agent.post(`${path}/unpublish`).expect(status);
	});

	it.each([
		['project:viewer', 403],
		['project:editor', 200],
		['project:admin', 200],
	] as const)('lets %s read history and answers %i on name and restore', async (role, status) => {
		const created = await createServer();
		const path = `${serversPath()}/${created.id}`;
		const saved = await ownerAgent.patch(path).send({ name: 'New draft' }).expect(200);
		const agent = await agentWithRole(role);
		const version = `${path}/versions/${created.draftVersionId}`;
		await agent.get(`${path}/versions`).expect(200);
		await agent.get(`${path}/publish-events`).expect(200);
		await agent.patch(version).send({ versionName: 'First draft' }).expect(status);
		await agent
			.post(`${version}/restore`)
			.send({ draftVersionId: saved.body.data.draftVersionId })
			.expect(status);
	});

	it('checks agent permissions only when a restore adds an agent to the draft', async () => {
		const created = await createServer();
		const path = `${serversPath()}/${created.id}`;
		const restorePath = `${path}/versions/${created.draftVersionId}/restore`;
		const tool = await createMcpServerTool({
			serverId: created.id,
			kind: 'agent',
			targetId: 'agent-1',
			toolName: 'write_copy',
		});
		const role = await createCustomRoleWithScopeSlugs(['mcpServer:read', 'mcpServer:update']);
		const editor = await agentWithRole(role.slug as AssignableProjectRole);

		const saved = await ownerAgent.patch(path).send({ name: 'New draft' }).expect(200);
		await editor
			.post(restorePath)
			.send({ draftVersionId: saved.body.data.draftVersionId })
			.expect(200);

		await ownerAgent.delete(`${path}/tools/${tool.key}`).expect(200);
		const { draftVersionId } = await getServer(created.id);
		await editor.post(restorePath).send({ draftVersionId }).expect(403);
		expect((await getServer(created.id)).draftVersionId).toBe(draftVersionId);
		await ownerAgent.post(restorePath).send({ draftVersionId }).expect(200);
	});

	it('checks agent permissions when a revert adds an agent to the draft', async () => {
		// The fixture publishes the version, so the agent tool below is in the published version.
		const serverId = uuidv7();
		await createMcpServer({
			id: serverId,
			projectId: project.id,
			name: 'Sales tools',
			slug: 'sales-tools',
			description: '',
		});
		const path = `${serversPath()}/${serverId}`;
		const tool = await createMcpServerTool({
			serverId,
			kind: 'agent',
			targetId: 'agent-1',
			toolName: 'write_copy',
		});
		const role = await createCustomRoleWithScopeSlugs([
			'mcpServer:read',
			'mcpServer:update',
			'mcpServer:publish',
		]);
		const publisher = await agentWithRole(role.slug as AssignableProjectRole);

		await ownerAgent.delete(`${path}/tools/${tool.key}`).expect(200);
		const { draftVersionId } = await getServer(serverId);
		await publisher.post(`${path}/revert`).query({ draftVersionId }).expect(403);
		expect((await getServer(serverId)).draftVersionId).toBe(draftVersionId);
		await ownerAgent.post(`${path}/revert`).query({ draftVersionId }).expect(200);
	});

	it('lets a viewer read the changeset', async () => {
		const created = await createServer();
		const agent = await agentWithRole('project:viewer');

		await agent.get(`${serversPath()}/${created.id}/changeset`).expect(200);
	});

	it('refuses a publish for a custom role that can edit the server but not publish it', async () => {
		const created = await createServer();
		const role = await createCustomRoleWithScopeSlugs(['mcpServer:read', 'mcpServer:update']);
		const agent = await agentWithRole(role.slug as AssignableProjectRole);

		await agent.patch(`${serversPath()}/${created.id}`).send({ name: 'Revenue tools' }).expect(200);
		const refused = await publish(created.id, (await getServer(created.id)).draftVersionId, agent);
		expect(refused.statusCode).toBe(403);
		await agent.post(`${serversPath()}/${created.id}/revert`).expect(403);
		await agent.post(`${serversPath()}/${created.id}/unpublish`).expect(403);
	});
});

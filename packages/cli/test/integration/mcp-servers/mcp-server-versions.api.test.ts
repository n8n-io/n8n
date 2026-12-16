import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import {
	clearMcpServerTables,
	createMcpServer,
	createMcpServerTool,
	findMcpServer,
	findMcpServerPublishEvents,
	findMcpServerTools,
	findMcpServerVersions,
	moveMcpServerSlugReservation,
	publishMcpServerVersion,
} from '@n8n/backend-module-mcp-servers/testing';
import { PostHogClient } from '@n8n/backend-services';
import { createTeamProject } from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { v7 as uuidv7 } from 'uuid';

import { createOwner } from '../shared/db/users';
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

async function createServer() {
	const response = await ownerAgent
		.post(serversPath())
		.send({ name: 'Sales tools', slug: 'sales-tools' })
		.expect(200);
	return response.body.data as { id: string; draftVersionId: string };
}

async function addTool(serverId: string, toolName: string, position: number) {
	return await createMcpServerTool({
		id: uuidv7(),
		serverId,
		kind: 'workflow',
		targetId: 'workflow-1',
		toolName,
		description: `Description of ${toolName}`,
		draftSource: 'defaults',
		toolData: null,
		position,
	});
}

async function serverOrFail(serverId: string) {
	const server = await findMcpServer(serverId);
	if (!server) throw new Error(`MCP server ${serverId} not found`);
	return server;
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

describe('Custom MCP server versions', () => {
	it('serves the first version when a server is created, without a number or a publish event', async () => {
		const created = await createServer();

		const server = await serverOrFail(created.id);
		expect(server.draftVersionId).toBe(created.draftVersionId);
		expect(server.publishedVersionId).toBe(created.draftVersionId);
		expect((await findMcpServerVersions(created.id)).map((v) => v.number)).toEqual([null]);
		expect(await findMcpServerPublishEvents(created.id)).toEqual([]);
	});

	it('writes a new version on each save, moves both pointers, and copies the tools with their keys', async () => {
		const created = await createServer();
		const tool = await addTool(created.id, 'run_report', 0);

		const response = await ownerAgent
			.patch(`${serversPath()}/${created.id}`)
			.send({ name: 'Revenue tools', draftVersionId: created.draftVersionId })
			.expect(200);

		const newDraftId = response.body.data.draftVersionId as string;
		expect(newDraftId).not.toBe(created.draftVersionId);
		const server = await serverOrFail(created.id);
		expect(server).toMatchObject({
			draftVersionId: newDraftId,
			publishedVersionId: newDraftId,
			name: 'Revenue tools',
		});
		const versions = await findMcpServerVersions(created.id);
		expect(versions.map((v) => [v.number, v.name])).toEqual([
			[null, 'Sales tools'],
			[null, 'Revenue tools'],
		]);
		expect(await findMcpServerPublishEvents(created.id)).toEqual([]);

		const [copy] = await findMcpServerTools(created.id);
		expect(copy).toMatchObject({ versionId: newDraftId, key: tool.key, toolName: 'run_report' });
		expect(copy.id).not.toBe(tool.id);
	});

	it('writes no version for a save that sends only the current values', async () => {
		const created = await createServer();
		await ownerAgent
			.patch(`${serversPath()}/${created.id}`)
			.send({ name: 'Revenue tools', description: 'For the revenue team.' })
			.expect(200);

		for (const change of [
			{ name: 'Revenue tools' },
			{ description: 'For the revenue team.' },
			{ name: 'Revenue tools', description: 'For the revenue team.', slug: 'sales-tools' },
		]) {
			await ownerAgent.patch(`${serversPath()}/${created.id}`).send(change).expect(200);
		}

		expect(await findMcpServerVersions(created.id)).toHaveLength(2);
	});

	it('answers with the stable key as the tool ID, and removes a tool by that key', async () => {
		const created = await createServer();
		const kept = await addTool(created.id, 'run_report', 0);
		const removed = await addTool(created.id, 'send_invoice', 1);
		await ownerAgent
			.patch(`${serversPath()}/${created.id}`)
			.send({ name: 'Revenue tools' })
			.expect(200);

		await ownerAgent.delete(`${serversPath()}/${created.id}/tools/${removed.key}`).expect(200);

		const tools = await findMcpServerTools(created.id);
		expect(tools.map((t) => t.key)).toEqual([kept.key]);
		const detail = await ownerAgent.get(`${serversPath()}/${created.id}`).expect(200);
		expect(detail.body.data.tools.map((t: { id: string }) => t.id)).toEqual([kept.key]);
	});

	it('sends the new draft version ID after each write, so a client can chain its own saves', async () => {
		const created = await createServer();
		const first = await addTool(created.id, 'run_report', 0);
		const second = await addTool(created.id, 'send_invoice', 1);
		const etag = (response: { headers: Record<string, string> }) =>
			JSON.parse(response.headers.etag) as string;

		const renamedFirst = await ownerAgent
			.patch(`${serversPath()}/${created.id}/tools/${first.key}`)
			.send({ description: 'Runs the report.', draftVersionId: created.draftVersionId })
			.expect(200);
		const afterFirst = etag(renamedFirst);
		expect(afterFirst).not.toBe(created.draftVersionId);

		const renamedSecond = await ownerAgent
			.patch(`${serversPath()}/${created.id}/tools/${second.key}`)
			.send({ description: 'Sends the invoice.', draftVersionId: afterFirst })
			.expect(200);
		const removed = await ownerAgent
			.delete(`${serversPath()}/${created.id}/tools/${first.key}`)
			.query({ draftVersionId: etag(renamedSecond) })
			.expect(200);
		const renamedServer = await ownerAgent
			.patch(`${serversPath()}/${created.id}`)
			.send({ name: 'Revenue tools', draftVersionId: etag(removed) })
			.expect(200);

		expect(etag(renamedServer)).toBe(renamedServer.body.data.draftVersionId);
		expect((await serverOrFail(created.id)).draftVersionId).toBe(etag(renamedServer));
	});

	it('answers 409 to a save with only the current values and an old draft version ID', async () => {
		const created = await createServer();
		await ownerAgent
			.patch(`${serversPath()}/${created.id}`)
			.send({ name: 'Revenue tools', draftVersionId: created.draftVersionId })
			.expect(200);

		await ownerAgent
			.patch(`${serversPath()}/${created.id}`)
			.send({ name: 'Revenue tools', draftVersionId: created.draftVersionId })
			.expect(409);
	});

	it('keeps the number of a version that is published again', async () => {
		const created = await createServer();

		await publishMcpServerVersion(created.id, created.draftVersionId);
		await publishMcpServerVersion(created.id, created.draftVersionId);

		expect((await findMcpServerVersions(created.id)).map((v) => v.number)).toEqual([1]);
	});

	it('answers 409 to a save with an old draft version ID, and changes nothing', async () => {
		const created = await createServer();
		const tool = await addTool(created.id, 'run_report', 0);
		await ownerAgent
			.patch(`${serversPath()}/${created.id}`)
			.send({ name: 'Revenue tools', draftVersionId: created.draftVersionId })
			.expect(200);

		await ownerAgent
			.patch(`${serversPath()}/${created.id}`)
			.send({ name: 'Old page', draftVersionId: created.draftVersionId })
			.expect(409);
		await ownerAgent
			.delete(`${serversPath()}/${created.id}/tools/${tool.key}`)
			.query({ draftVersionId: created.draftVersionId })
			.expect(409);

		expect((await serverOrFail(created.id)).name).toBe('Revenue tools');
		expect(await findMcpServerVersions(created.id)).toHaveLength(2);
		expect(await findMcpServerTools(created.id)).toHaveLength(1);
	});
});

describe('Custom MCP server URL', () => {
	it('finds a server by the slug of its published version only', async () => {
		await createMcpServer({
			projectId: project.id,
			createdById: owner.id,
			name: 'Published',
			slug: 'published-tools',
		});
		await createMcpServer({
			projectId: project.id,
			createdById: owner.id,
			name: 'Never published',
			slug: 'draft-tools',
			published: false,
		});

		await testServer.restlessAgent.get(resourceMetadataPath('published-tools')).expect(200);
		await testServer.restlessAgent.get(resourceMetadataPath('draft-tools')).expect(404);
	});

	it('refuses a slug that another server uses, also when the asking server reserved it', async () => {
		const asking = await createMcpServer({
			projectId: project.id,
			createdById: owner.id,
			name: 'Asking',
			slug: 'asking-tools',
		});
		await createMcpServer({
			projectId: project.id,
			createdById: owner.id,
			name: 'CRM',
			slug: 'crm',
		});
		await moveMcpServerSlugReservation('crm', asking.id);

		const response = await ownerAgent
			.patch(`${serversPath()}/${asking.id}`)
			.send({ slug: 'crm' })
			.expect(409);

		expect(response.body.message).toBe('Another MCP server uses this URL. Choose another URL.');
		expect((await serverOrFail(asking.id)).slug).toBe('asking-tools');
	});
});

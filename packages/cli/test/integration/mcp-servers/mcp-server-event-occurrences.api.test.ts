import { CUSTOM_MCP_SERVERS_FLAG, CUSTOM_MCP_SERVERS_FLAG_VARIANT } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import {
	clearMcpServerTables,
	createMcpServer,
	softDeleteMcpServer,
} from '@n8n/backend-module-mcp-servers/testing';
import { PostHogClient } from '@n8n/backend-services';
import { createTeamProject, linkUserToProject } from '@n8n/backend-test-utils';
import type { Project } from '@n8n/db';
import { Container } from '@n8n/di';
import type { McpEventsProvider, Workflow } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { createMember, createOwner } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';

const testServer = utils.setupTestServer({
	endpointGroups: ['mcp-servers'],
	modules: ['mcp-servers'],
});

let owner: SuperAgentTest;
let project: Project;
let server: Awaited<ReturnType<typeof createMcpServer>>;

const serverPath = (id = server.id) => `/projects/${project.id}/mcp-servers/${id}`;
const logPath = (id = server.id) => `${serverPath(id)}/event-occurrences`;

beforeAll(async () => {
	const user = await createOwner();
	owner = testServer.authAgentFor(user);
	project = await createTeamProject('Support', user);
});

beforeEach(async () => {
	await clearMcpServerTables();
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) =>
			flag === CUSTOM_MCP_SERVERS_FLAG ? CUSTOM_MCP_SERVERS_FLAG_VARIANT : undefined,
	);
	server = await createMcpServer({ projectId: project.id, name: 'Support', slug: 'support' });
});

describe('GET /projects/:projectId/mcp-servers/:serverId/event-occurrences', () => {
	it('returns only the event metadata for this server, newest first', async () => {
		const draft = await owner
			.patch(serverPath())
			.send({
				draftVersionId: server.draftVersionId,
				events: [{ name: 'ticket.created', description: 'New ticket', filters: [] }],
			})
			.expect(200);
		await owner
			.post(`${serverPath()}/publish`)
			.send({
				draftVersionId: draft.body.data.draftVersionId,
				versionName: 'Ticket events',
			})
			.expect(200);
		const provider = Container.get(ModuleRegistry).context.get('mcp-servers')
			?.mcpEventsProvider as McpEventsProvider;
		const workflow = mock<Workflow>({ id: 'workflow-1' });
		const input = { serverId: server.id, eventName: 'ticket.created', data: { ticket: 'A' } };
		const send = async (executionId: string) =>
			await provider.send(workflow, input, { projectId: project.id, executionId });
		// Concurrent workflow runs must not conflict like concurrent draft edits.
		const sent = await Promise.all([send('1'), send('2'), send('3')]);

		const response = await owner.get(logPath()).expect(200);
		const metadata = {
			name: 'ticket.created',
			workflowId: 'workflow-1',
			createdAt: expect.any(String),
		};
		expect(response.body.data).toEqual(
			sent
				.map(({ eventId }, i) => ({ ...metadata, eventId, executionId: String(i + 1) }))
				.sort((a, b) => Number(b.eventId) - Number(a.eventId)),
		);
		const other = await createMcpServer({ projectId: project.id, name: 'Orders', slug: 'orders' });
		const empty = await owner.get(logPath(other.id)).expect(200);
		expect(empty.body.data).toEqual([]);
	});

	it.each([
		['project:admin', 200],
		['project:editor', 200],
		['project:viewer', 200],
		['project:chatUser', 403],
	] as const)('answers %s with %i', async (role, status) => {
		const user = await createMember();
		await linkUserToProject(user, project, role);
		await testServer.authAgentFor(user).get(logPath()).expect(status);
	});

	it('denies access to users outside the project', async () => {
		const outsider = await createMember();
		await testServer.authAgentFor(outsider).get(logPath()).expect(403);
	});

	it('returns 404 for another project, an invalid ID, or a deleted server', async () => {
		const other = await createTeamProject();
		const elsewhere = await createMcpServer({ projectId: other.id, name: 'Sales', slug: 'sales' });
		await owner.get(logPath(elsewhere.id)).expect(404);
		await owner.get(logPath('invalid')).expect(404);
		await softDeleteMcpServer({ id: server.id });
		await owner.get(logPath()).expect(404);
	});

	it('returns 404 when the feature flag is off', async () => {
		vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockResolvedValue(undefined);
		await owner.get(logPath()).expect(404);
	});
});

import type { WorkflowProjectService } from '@n8n/backend-services';
import type { DbLockService, Project, Transaction } from '@n8n/db';
import type { IDataObject, Workflow } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { McpServerEventRepository } from '../database/repositories/mcp-server-event.repository';
import type {
	McpServerRecord,
	McpServerRepository,
} from '../database/repositories/mcp-server.repository';
import type { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import { McpServerEventsProvider } from '../services/mcp-server-events-provider.service';

const serverId = '0190a8d6-4a2e-7000-8000-000000000001';
const event = {
	id: 'type-1',
	name: 'order.created',
	description: 'New order',
	filters: ['region'],
};
const published = mock<McpServerRecord>({ id: serverId, name: 'Orders', events: [event] });
const workflow = mock<Workflow>({ id: 'workflow-1' });
const input = { serverId, eventName: 'order.created', data: { region: 'EU' } };

function setup() {
	const gate = mock<CustomMcpServersGate>();
	gate.isEnabled.mockResolvedValue(true);
	const servers = mock<McpServerRepository>();
	servers.findPublishedInProject.mockResolvedValue(published);
	const events = mock<McpServerEventRepository>();
	events.append.mockResolvedValue(42);
	const projects = mock<WorkflowProjectService>();
	projects.getWorkflowProjectCached.mockResolvedValue(mock<Project>({ id: 'project-1' }));
	const locks = mock<DbLockService>();
	const ctx = { trx: mock<Transaction>() };
	locks.withLockContext.mockImplementation(async (_, fn) => await fn(ctx));
	const provider = new McpServerEventsProvider(gate, servers, events, projects, locks);
	return { provider, gate, servers, events, ctx };
}

describe('McpServerEventsProvider', () => {
	it('lists only the published names of servers with published events in the workflow project', async () => {
		const { provider, servers } = setup();
		servers.listInProjects.mockResolvedValue([
			published,
			mock<McpServerRecord>({ id: 'other', events: [] }),
		]);

		expect(await provider.listServers(workflow)).toEqual([{ id: serverId, name: 'Orders' }]);
		expect(servers.listInProjects).toHaveBeenCalledWith(['project-1'], 'published');
	});

	it('returns the published events of the execution project with their filter fields', async () => {
		const { provider, servers } = setup();
		expect(await provider.listEventTypes(workflow, serverId, 'project-2')).toEqual([
			{ name: 'order.created', description: 'New order Filter fields: region.' },
		]);
		expect(servers.findPublishedInProject).toHaveBeenCalledWith('project-2', serverId);
	});

	it('reads the published event and appends it in the same transaction', async () => {
		const { provider, servers, events, ctx } = setup();
		const sent = await provider.send(workflow, input, { executionId: 'execution-1' });

		expect(sent).toEqual({ eventId: '42', eventName: 'order.created', serverId });
		expect(servers.findPublishedInProject).toHaveBeenCalledWith('project-1', serverId, ctx);
		expect(events.append).toHaveBeenCalledWith(
			{
				serverId,
				eventTypeId: 'type-1',
				name: 'order.created',
				data: { region: 'EU' },
				workflowId: 'workflow-1',
				executionId: 'execution-1',
			},
			ctx,
		);
	});

	it('sends the event and warns about each filter field that the payload does not satisfy', async () => {
		const { provider, servers, events } = setup();
		const filters = [
			'region',
			{ name: 'priority', type: 'number' as const, allowedValues: [1, 2] },
			{ name: 'urgent', type: 'boolean' as const },
			{ name: 'tier', type: 'string' as const, allowedValues: ['gold'] },
		];
		servers.findPublishedInProject.mockResolvedValue(
			mock<McpServerRecord>({ id: serverId, events: [{ ...event, filters }] }),
		);
		const data = { priority: 3, urgent: 'yes', tier: 'gold' };

		const sent = await provider.send(workflow, { ...input, data }, {});

		expect(sent.warnings).toEqual([
			'The payload has no "region" field.',
			'"priority" must be one of: 1, 2.',
			'"urgent" must be a boolean.',
		]);
		expect(events.append).toHaveBeenCalledOnce();
	});

	it('hides both pickers and rejects sends while the feature is off', async () => {
		const { provider, gate, events } = setup();
		gate.isEnabled.mockResolvedValue(false);
		expect(await provider.listServers(workflow)).toEqual([]);
		expect(await provider.listEventTypes(workflow, serverId)).toEqual([]);
		await expect(provider.send(workflow, input, {})).rejects.toThrow('turned off');
		expect(events.append).not.toHaveBeenCalled();
	});

	it('rejects an invalid server ID in both the picker and the sender', async () => {
		const { provider, events } = setup();
		expect(await provider.listEventTypes(workflow, 'invalid')).toEqual([]);
		await expect(provider.send(workflow, { ...input, serverId: 'invalid' }, {})).rejects.toThrow(
			'valid MCP server ID',
		);
		expect(events.append).not.toHaveBeenCalled();
	});

	it('does not send to an unpublished server', async () => {
		const { provider, servers, events } = setup();
		servers.findPublishedInProject.mockResolvedValue(null);
		expect(await provider.listEventTypes(workflow, serverId)).toEqual([]);
		await expect(provider.send(workflow, input, {})).rejects.toThrow('No published MCP server');
		expect(events.append).not.toHaveBeenCalled();
	});

	it('does not send when the server is outside the execution project', async () => {
		const { provider, servers, events, ctx } = setup();
		servers.findPublishedInProject.mockResolvedValue(null);
		await expect(provider.send(workflow, input, { projectId: 'project-2' })).rejects.toThrow(
			'No published MCP server',
		);
		expect(servers.findPublishedInProject).toHaveBeenCalledWith('project-2', serverId, ctx);
		expect(events.append).not.toHaveBeenCalled();
	});

	it('does not send an event that the published version no longer defines', async () => {
		const { provider, events } = setup();
		await expect(
			provider.send(workflow, { ...input, eventName: 'order.deleted' }, {}),
		).rejects.toThrow('does not publish');
		expect(events.append).not.toHaveBeenCalled();
	});

	it('accepts 64 KiB and records null IDs when a tool runs without a saved workflow', async () => {
		const { provider, events } = setup();
		const data = { x: 'é'.repeat(32764) };
		await provider.send(
			mock<Workflow>({ id: '__EMPTY__' }),
			{ ...input, data },
			{ projectId: 'project-2' },
		);
		expect(events.append.mock.calls[0][0]).toMatchObject({
			data,
			workflowId: null,
			executionId: null,
		});
	});

	it('rejects a JSON object one byte over 64 KiB', async () => {
		const { provider, events } = setup();
		const data = { x: 'é'.repeat(32764) + 'a' };
		await expect(provider.send(workflow, { ...input, data }, {})).rejects.toThrow('64 KiB');
		expect(events.append).not.toHaveBeenCalled();
	});

	it('leaves out a field with no value, as JSON does, and warns when it is a filter field', async () => {
		const { provider, events } = setup();
		const data = { id: 1, region: undefined };

		const sent = await provider.send(workflow, { ...input, data }, {});

		expect(events.append.mock.calls[0][0].data).toEqual({ id: 1 });
		expect(sent.warnings).toEqual(['The payload has no "region" field.']);
	});

	it.each<unknown>([null, [], 'value'])('rejects %j as a non-JSON object', async (data) => {
		const { provider, events } = setup();
		await expect(
			provider.send(workflow, { ...input, data: data as IDataObject }, {}),
		).rejects.toThrow('JSON object');
		expect(events.append).not.toHaveBeenCalled();
	});
});

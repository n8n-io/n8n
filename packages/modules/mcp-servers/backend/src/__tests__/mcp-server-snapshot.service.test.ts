import type { EventService, TelemetryProxy } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServerBlockRepository } from '../database/repositories/mcp-server-block.repository';
import type { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import type { McpServerRepository } from '../database/repositories/mcp-server.repository';
import type { CustomMcpServersGate } from '../services/custom-mcp-servers-gate';
import { McpServerSnapshotService } from '../services/mcp-server-snapshot.service';
import { McpServerSnapshotTask } from '../services/mcp-server-snapshot.task';
import type { McpServerToolsService } from '../services/mcp-server-tools.service';

describe('McpServerSnapshotService', () => {
	function setup() {
		const gate = mock<CustomMcpServersGate>();
		const servers = mock<McpServerRepository>();
		const tools = mock<McpServerToolRepository>();
		const connections = mock<McpServerConnectionRepository>();
		const blocks = mock<McpServerBlockRepository>();
		const toolsService = mock<McpServerToolsService>();
		const service = new McpServerSnapshotService(
			gate,
			servers,
			tools,
			connections,
			blocks,
			toolsService,
		);
		return { service, gate, servers, tools, connections, blocks, toolsService };
	}

	it('returns zero counts without querying child tables when there are no active servers', async () => {
		const { service, gate, servers, tools, connections, blocks, toolsService } = setup();
		gate.isEnabled.mockResolvedValue(true);
		servers.listActiveForSnapshot.mockResolvedValue([]);

		const snapshot = await service.collect();

		expect(snapshot).toEqual({
			enabled: true,
			serverCount: 0,
			projectCount: 0,
			serversWithoutTools: 0,
			toolCountByKind: { workflow: 0, node: 0, agent: 0, skill: 0, collection: 0 },
			brokenToolCountByReason: {},
			activeConnectionCount: 0,
			blockedPersonCount: 0,
		});
		expect(tools.listByActiveServers).not.toHaveBeenCalled();
		expect(connections.countActiveConnections).not.toHaveBeenCalled();
		expect(blocks.countBlockedPeople).not.toHaveBeenCalled();
		expect(toolsService.countBrokenToolsByReason).not.toHaveBeenCalled();
	});

	it('aggregates server, project, tool kind, broken reason, connection, and block counts', async () => {
		const { service, gate, servers, tools, connections, blocks, toolsService } = setup();
		gate.isEnabled.mockResolvedValue(true);
		servers.listActiveForSnapshot.mockResolvedValue([
			{ id: 's1', projectId: 'p1', versionId: 'v-s1' },
			{ id: 's2', projectId: 'p1', versionId: 'v-s2' },
			{ id: 's3', projectId: 'p2', versionId: 'v-s3' },
		]);
		servers.countServersWithoutTools.mockResolvedValue(1);
		tools.listByActiveServers.mockResolvedValue([
			mock<McpServerTool>({ id: 't1', serverId: 's1', kind: 'workflow' }),
			mock<McpServerTool>({ id: 't2', serverId: 's1', kind: 'agent' }),
			mock<McpServerTool>({ id: 't3', serverId: 's2', kind: 'workflow' }),
			mock<McpServerTool>({ id: 't4', serverId: 's2', kind: 'skill' }),
			mock<McpServerTool>({ id: 't5', serverId: 's2', kind: 'collection' }),
		]);
		connections.countActiveConnections.mockResolvedValue(7);
		blocks.countBlockedPeople.mockResolvedValue(2);
		toolsService.countBrokenToolsByReason.mockResolvedValue({ deleted: 1, not_published: 2 });

		const snapshot = await service.collect();

		expect(snapshot).toEqual({
			enabled: true,
			serverCount: 3,
			projectCount: 2,
			serversWithoutTools: 1,
			toolCountByKind: { workflow: 2, node: 0, agent: 1, skill: 1, collection: 1 },
			brokenToolCountByReason: { deleted: 1, not_published: 2 },
			activeConnectionCount: 7,
			blockedPersonCount: 2,
		});
	});
});

describe('McpServerSnapshotTask', () => {
	it('runs daily on cluster target and skips collection when telemetry is disabled', async () => {
		const snapshotService = mock<McpServerSnapshotService>();
		const telemetry = mock<TelemetryProxy>();
		const events = mock<EventService>();
		const task = new McpServerSnapshotTask(snapshotService, telemetry, events);

		expect(task.name).toBe('mcp-server-snapshot');
		expect(task.schedule).toEqual({ kind: 'interval', intervalSeconds: 86_400 });
		expect(task.target).toEqual({
			scope: 'cluster',
			scheduler: { retryOnFailure: false, missedAfterSeconds: 3600, catchUp: true },
		});

		telemetry.isEnabled.mockReturnValue(false);
		await task.run(new AbortController().signal);
		expect(snapshotService.collect).not.toHaveBeenCalled();
		expect(events.emit).not.toHaveBeenCalled();

		telemetry.isEnabled.mockReturnValue(true);
		const payload = {
			enabled: true,
			serverCount: 1,
			projectCount: 1,
			serversWithoutTools: 0,
			toolCountByKind: { workflow: 1, node: 0, agent: 0, skill: 0, collection: 0 },
			brokenToolCountByReason: {},
			activeConnectionCount: 1,
			blockedPersonCount: 0,
		};
		snapshotService.collect.mockResolvedValue(payload);

		await task.run(new AbortController().signal);
		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-server-snapshot', payload);
	});
});

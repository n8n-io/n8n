import type { McpServerToolKind } from '@n8n/api-types';
import { Service } from '@n8n/di';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import { McpServerBlockRepository } from '../database/repositories/mcp-server-block.repository';
import { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerRepository } from '../database/repositories/mcp-server.repository';
import type { McpServerEventMap } from '../utils/mcp-server-events';
import { CustomMcpServersGate } from './custom-mcp-servers-gate';
import { McpServerToolsService } from './mcp-server-tools.service';

export type McpServerSnapshotPayload = McpServerEventMap['mcp-server-snapshot'];

/**
 * Collects the daily instance-wide snapshot of custom MCP servers, tools, broken tools,
 * active connections, and blocked people. Uses repository methods only (no TypeORM here).
 */
@Service()
export class McpServerSnapshotService {
	constructor(
		private readonly gate: CustomMcpServersGate,
		private readonly servers: McpServerRepository,
		private readonly tools: McpServerToolRepository,
		private readonly connections: McpServerConnectionRepository,
		private readonly blocks: McpServerBlockRepository,
		private readonly toolsService: McpServerToolsService,
	) {}

	async collect(signal?: AbortSignal): Promise<McpServerSnapshotPayload> {
		const [enabled, activeServers] = await Promise.all([
			this.gate.isEnabled(),
			this.servers.listActiveForSnapshot(),
		]);

		const toolCountByKind: Record<McpServerToolKind, number> = {
			workflow: 0,
			node: 0,
			agent: 0,
			skill: 0,
			collection: 0,
		};

		if (activeServers.length === 0 || signal?.aborted) {
			return {
				enabled,
				serverCount: activeServers.length,
				projectCount: new Set(activeServers.map((server) => server.projectId)).size,
				serversWithoutTools: 0,
				toolCountByKind,
				brokenToolCountByReason: {},
				activeConnectionCount: 0,
				blockedPersonCount: 0,
			};
		}

		const [serversWithoutTools, allTools, activeConnectionCount, blockedPersonCount] =
			await Promise.all([
				this.servers.countServersWithoutTools(),
				this.tools.listByActiveServers(),
				this.connections.countActiveConnections(),
				this.blocks.countBlockedPeople(),
			]);

		const toolsByServer = new Map<string, McpServerTool[]>();
		for (const tool of allTools) {
			toolCountByKind[tool.kind] = (toolCountByKind[tool.kind] ?? 0) + 1;
			const list = toolsByServer.get(tool.serverId);
			if (list) list.push(tool);
			else toolsByServer.set(tool.serverId, [tool]);
		}

		const brokenToolCountByReason = await this.toolsService.countBrokenToolsByReason(
			activeServers,
			toolsByServer,
			signal,
		);

		return {
			enabled,
			serverCount: activeServers.length,
			projectCount: new Set(activeServers.map((server) => server.projectId)).size,
			serversWithoutTools,
			toolCountByKind,
			brokenToolCountByReason,
			activeConnectionCount,
			blockedPersonCount,
		};
	}
}

import {
	mcpRegistryDiscoveryRequestSchema,
	type McpRegistryDiscoveryResponse,
	type McpRegistryRefreshResponse,
	type McpRegistryServerResponse,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import { Get, GlobalScope, Post, RestController } from '@n8n/decorators';
import { BadRequestError, ServiceUnavailableError } from '@n8n/errors';
import type { Response } from 'express';

import { SystemTaskRunner } from '@/scheduling/system-tasks/system-task-runner';
import { GatewayActionsFlagGate } from '@/services/gateway-actions-flag-gate';

import { McpConnectionDiscoveryService } from './mcp-connection-discovery.service';
import { MCP_REGISTRY_REFRESH_TASK_NAME } from './mcp-registry-refresh.task';
import { toMcpRegistryServerResponse } from './mcp-registry-response';
import { McpRegistryService } from './registry/mcp-registry.service';

@RestController('/mcp-registry')
export class McpRegistryController {
	constructor(
		private readonly service: McpRegistryService,
		private readonly discoveryService: McpConnectionDiscoveryService,
		private readonly gatewayActions: GatewayActionsFlagGate,
		private readonly systemTaskRunner: SystemTaskRunner,
	) {}

	@Get('/servers')
	@GlobalScope('mcp:oauth')
	async listServers(req: AuthenticatedRequest): Promise<McpRegistryServerResponse[]> {
		const servers = await this.service.getDiscoverable({
			includeGatewayActions: await this.gatewayActions.isEnabled(req.user),
		});
		return servers.flatMap((server) => {
			const response = toMcpRegistryServerResponse(server);
			return response ? [response] : [];
		});
	}

	@Post('/discover')
	@GlobalScope('mcp:oauth')
	async discover(req: AuthenticatedRequest): Promise<McpRegistryDiscoveryResponse> {
		const payload = mcpRegistryDiscoveryRequestSchema.safeParse(req.body);
		if (!payload.success) throw new BadRequestError('Invalid MCP discovery request');
		return await this.discoveryService.discover(req.user, payload.data);
	}

	@Post('/refresh')
	@GlobalScope('mcp:manage')
	async refresh(_req: AuthenticatedRequest, res: Response): Promise<McpRegistryRefreshResponse> {
		const result = await this.systemTaskRunner.enqueueOneOff(MCP_REGISTRY_REFRESH_TASK_NAME);
		if (result === 'not_found' || result === 'unavailable') {
			throw new ServiceUnavailableError('MCP registry refresh is not available on this instance');
		}
		res.status(202);
		return { status: result };
	}
}

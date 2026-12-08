import type { McpServerToolResponse } from '@n8n/api-types';
import { mock } from 'vitest-mock-extended';

import type { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import type { ConnectorToolPort } from '../ports/connector-tool.port';
import { McpServerConnectorsService } from '../services/mcp-server-connectors.service';
import { connectorDisconnectedLog } from '../utils/mcp-server-connector-log';

const SERVER_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a01';
const SAVED_AT = '2026-12-08T10:00:00.000Z';

function connectorTool(id: string): McpServerToolResponse {
	return {
		id,
		kind: 'connector',
		toolName: 'notion',
		updatedAt: SAVED_AT,
	} as McpServerToolResponse;
}

function setup(
	lastCalls: Array<
		[string, { status: 'success' | 'error'; errorMessage: string | null; at: string }]
	>,
) {
	const toolCalls = mock<McpServerToolCallRepository>();
	toolCalls.lastCallsOfTools.mockResolvedValue(
		new Map(
			lastCalls.map(([id, { status, errorMessage, at }]) => [
				id,
				{ status, errorMessage, startedAt: new Date(at) },
			]),
		),
	);
	const service = new McpServerConnectorsService(
		mock<ConnectorToolPort>(),
		mock<McpServerToolRepository>(),
		toolCalls,
	);
	return { service, toolCalls };
}

describe('McpServerConnectorsService.withConnectionStatus', () => {
	const disconnected = connectorDisconnectedLog('notion', 'HTTP 401');

	it.each([
		[
			'a last call that could not connect after the save',
			'error',
			disconnected,
			'2026-12-08T11:00:00.000Z',
			true,
		],
		[
			'a failed connection before the last save',
			'error',
			disconnected,
			'2026-12-08T09:00:00.000Z',
			false,
		],
		['an error of the tool itself', 'error', 'Issue not found', '2026-12-08T11:00:00.000Z', false],
		['a successful last call', 'success', null, '2026-12-08T11:00:00.000Z', false],
	] as const)('flags %s: %s', async (_name, status, errorMessage, at, flagged) => {
		const { service } = setup([['tool-1', { status, errorMessage, at }]]);

		const [tool] = await service.withConnectionStatus(SERVER_ID, [connectorTool('tool-1')]);

		expect(tool.connectorDisconnectedAt).toBe(flagged ? at : undefined);
	});

	it('asks the call log only about connectors', async () => {
		const { service, toolCalls } = setup([]);
		const workflow = { id: 'tool-2', kind: 'workflow' } as McpServerToolResponse;

		await service.withConnectionStatus(SERVER_ID, [connectorTool('tool-1'), workflow]);
		expect(toolCalls.lastCallsOfTools).toHaveBeenCalledWith(SERVER_ID, ['tool-1']);

		toolCalls.lastCallsOfTools.mockClear();
		await expect(service.withConnectionStatus(SERVER_ID, [workflow])).resolves.toEqual([workflow]);
		expect(toolCalls.lastCallsOfTools).not.toHaveBeenCalled();
	});
});

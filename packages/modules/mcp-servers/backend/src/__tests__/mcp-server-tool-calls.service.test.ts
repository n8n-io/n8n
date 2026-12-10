import { ListMcpServerToolCallsDto } from '@n8n/api-types';
import { Person, ServiceAccount, type UserRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { McpServerToolCall } from '../database/entities/mcp-server-tool-call.entity';
import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServer } from '../database/entities/mcp-server.entity';
import type { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import type { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import type { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServerToolCallsService } from '../services/mcp-server-tool-calls.service';

const PROJECT_ID = 'project-1';
const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';
const USER_MAYA = '0190a8d6-4a2e-7000-8000-0000000000a1';
const USER_TOM = '0190a8d6-4a2e-7000-8000-0000000000a2';
const USER_BOT = '0190a8d6-4a2e-7000-8000-0000000000a3';

function person(id: string, firstName: string, lastName: string, email: string): Person {
	return Object.assign(new Person(), { id, firstName, lastName, email });
}

function makeCall(overrides: Partial<McpServerToolCall> = {}): McpServerToolCall {
	return Object.assign(
		{
			id: 1,
			serverId: SERVER_ID,
			toolId: '0190a8d6-4a2e-7000-8000-0000000000b1',
			toolName: 'get_pipeline',
			toolKind: 'workflow',
			targetId: 'wf-1',
			userId: USER_MAYA,
			oauthClientId: 'claude-code',
			clientName: 'Claude Code',
			status: 'success',
			durationMs: 240,
			executionId: 'exec-42',
			errorMessage: null,
			startedAt: new Date('2026-11-24T10:00:00.000Z'),
		},
		overrides,
	) as McpServerToolCall;
}

describe('McpServerToolCallsService', () => {
	const servers = mock<McpServerRepository>();
	const tools = mock<McpServerToolRepository>();
	const toolCalls = mock<McpServerToolCallRepository>();
	const connections = mock<McpServerConnectionRepository>();
	const users = mock<UserRepository>();
	const service = new McpServerToolCallsService(servers, tools, toolCalls, connections, users);

	beforeEach(() => {
		vi.clearAllMocks();
		servers.findInProject.mockResolvedValue({ id: SERVER_ID, projectId: PROJECT_ID } as McpServer);
		tools.listByServer.mockResolvedValue([
			{ toolName: 'create_deal' } as McpServerTool,
			{ toolName: 'get_pipeline' } as McpServerTool,
		]);
		toolCalls.listFilterOptions.mockResolvedValue({
			toolNames: ['get_pipeline', 'removed_tool'],
			userIds: [USER_TOM, USER_MAYA],
		});
		connections.listUserIdsByServer.mockResolvedValue([]);
		users.findManyByIds.mockResolvedValue([
			person(USER_MAYA, 'Maya', 'Fischer', 'maya@acme.com'),
			person(USER_TOM, 'Tom', 'Becker', 'tom@acme.com'),
			Object.assign(new ServiceAccount(), { id: USER_BOT }),
		]);
	});

	it('throws McpServerNotFoundError when serverId is not a UUID or does not belong to the project', async () => {
		await expect(
			service.list(PROJECT_ID, 'not-a-uuid', ListMcpServerToolCallsDto.parse({})),
		).rejects.toThrow(McpServerNotFoundError);
		expect(servers.findInProject).not.toHaveBeenCalled();

		servers.findInProject.mockResolvedValueOnce(null);
		await expect(
			service.list(PROJECT_ID, SERVER_ID, ListMcpServerToolCallsDto.parse({})),
		).rejects.toThrow(McpServerNotFoundError);
	});

	it('returns tool calls with resolved callers, sorted filter options, and null caller for deleted users', async () => {
		toolCalls.listByServer.mockResolvedValue({
			items: [
				makeCall({ id: 2, userId: USER_MAYA, status: 'success', executionId: 'exec-42' }),
				makeCall({
					id: 1,
					userId: null,
					toolId: null,
					toolName: 'removed_tool',
					status: 'error',
					executionId: null,
					errorMessage: 'The workflow of this tool no longer exists.',
				}),
			],
			total: 2,
		});

		const result = await service.list(
			PROJECT_ID,
			SERVER_ID,
			ListMcpServerToolCallsDto.parse({
				status: 'error',
				startedAfter: '2026-11-24T00:00:00.000Z',
				sortBy: 'durationMs',
				sortDirection: 'asc',
				limit: 10,
				offset: 5,
			}),
		);

		expect(toolCalls.listByServer).toHaveBeenCalledWith(SERVER_ID, {
			toolName: undefined,
			toolId: undefined,
			userId: undefined,
			status: 'error',
			startedAfter: new Date('2026-11-24T00:00:00.000Z'),
			startedBefore: undefined,
			sortBy: 'durationMs',
			sortDirection: 'asc',
			limit: 10,
			offset: 5,
		});

		expect(result.total).toBe(2);
		expect(result.items).toEqual([
			{
				id: 2,
				toolId: '0190a8d6-4a2e-7000-8000-0000000000b1',
				toolName: 'get_pipeline',
				toolKind: 'workflow',
				targetId: 'wf-1',
				caller: {
					userId: USER_MAYA,
					firstName: 'Maya',
					lastName: 'Fischer',
					email: 'maya@acme.com',
				},
				clientName: 'Claude Code',
				status: 'success',
				durationMs: 240,
				executionId: 'exec-42',
				errorMessage: null,
				startedAt: '2026-11-24T10:00:00.000Z',
			},
			{
				id: 1,
				toolId: null,
				toolName: 'removed_tool',
				toolKind: 'workflow',
				targetId: 'wf-1',
				caller: null,
				clientName: 'Claude Code',
				status: 'error',
				durationMs: 240,
				executionId: null,
				errorMessage: 'The workflow of this tool no longer exists.',
				startedAt: '2026-11-24T10:00:00.000Z',
			},
		]);

		// Merges current server tools and logged tools alphabetically, and sorts callers by name.
		expect(result.filters).toEqual({
			tools: ['create_deal', 'get_pipeline', 'removed_tool'],
			callers: [
				{ userId: USER_MAYA, firstName: 'Maya', lastName: 'Fischer', email: 'maya@acme.com' },
				{ userId: USER_TOM, firstName: 'Tom', lastName: 'Becker', email: 'tom@acme.com' },
			],
			connectors: [],
		});
	});

	it('offers each connector as a filter, and not as a tool name, and filters by its row', async () => {
		const connectorId = '0190a8d6-4a2e-7000-8000-0000000000c1';
		tools.listByServer.mockResolvedValue([
			{ toolName: 'get_pipeline', kind: 'workflow' } as McpServerTool,
			{
				id: connectorId,
				toolName: 'notion',
				kind: 'connector',
				toolData: {
					connector: {
						name: 'notion',
						url: 'https://mcp.notion.com/mcp',
						transport: 'streamableHttp',
						authentication: 'none',
						metadata: { title: 'Team wiki' },
						toolPermissions: { categories: { read: 'always_allow', write: 'blocked' } },
					},
				},
			} as unknown as McpServerTool,
		]);
		toolCalls.listByServer.mockResolvedValue({ items: [], total: 0 });
		toolCalls.listFilterOptions.mockResolvedValue({ toolNames: ['notion_search'], userIds: [] });
		connections.listUserIdsByServer.mockResolvedValue([]);

		const result = await service.list(
			PROJECT_ID,
			SERVER_ID,
			ListMcpServerToolCallsDto.parse({ connectorId }),
		);

		expect(toolCalls.listByServer).toHaveBeenCalledWith(
			SERVER_ID,
			expect.objectContaining({ toolId: connectorId }),
		);
		expect(result.filters.tools).toEqual(['get_pipeline', 'notion_search']);
		expect(result.filters.connectors).toEqual([
			{ id: connectorId, name: 'notion', title: 'Team wiki' },
		]);
	});

	it('offers a person who connected but has no call in the recent window as a caller', async () => {
		toolCalls.listByServer.mockResolvedValue({ items: [], total: 0 });
		toolCalls.listFilterOptions.mockResolvedValue({ toolNames: [], userIds: [USER_MAYA] });
		connections.listUserIdsByServer.mockResolvedValue([USER_TOM]);

		const result = await service.list(PROJECT_ID, SERVER_ID, ListMcpServerToolCallsDto.parse({}));

		expect(connections.listUserIdsByServer).toHaveBeenCalledWith(SERVER_ID);
		expect(result.filters.callers.map((caller) => caller.userId)).toEqual([USER_MAYA, USER_TOM]);
	});
});

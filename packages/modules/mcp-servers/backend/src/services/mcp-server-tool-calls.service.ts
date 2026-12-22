import {
	mcpServerPersonSchema,
	mcpServerSchema,
	type ListMcpServerToolCallsDto,
	type McpServerPerson,
	type McpServerToolCallResponse,
	type McpServerToolCallsResponse,
} from '@n8n/api-types';
import { isPerson, UserRepository } from '@n8n/db';
import { Service } from '@n8n/di';

import type { McpServerToolCall } from '../database/entities/mcp-server-tool-call.entity';
import { McpServerConnectionRepository } from '../database/repositories/mcp-server-connection.repository';
import { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';

// An id that is not a UUID cannot exist, and Postgres refuses it in a uuid column.
const isServerId = (id: string) => mcpServerSchema.shape.id.safeParse(id).success;
const isUserId = (id: string) => mcpServerPersonSchema.shape.userId.safeParse(id).success;

function personSortKey(person: McpServerPerson): string {
	return (
		[person.firstName, person.lastName].filter(Boolean).join(' ') ||
		person.email ||
		person.userId
	).toLowerCase();
}

function unknownPerson(userId: string): McpServerPerson {
	return { userId, firstName: null, lastName: null, email: null };
}

function toResponse(
	row: McpServerToolCall,
	people: Map<string, McpServerPerson>,
	toolKeys: Map<string, string>,
	versionNumbers: Map<string, number | null>,
): McpServerToolCallResponse {
	return {
		id: row.id,
		isPreview: row.isPreview,
		// A draft can get a number after a preview call.
		versionNumber:
			row.isPreview || row.versionId === null ? null : (versionNumbers.get(row.versionId) ?? null),
		// The tools API names a tool by its stable key. The log row holds the row id of the version.
		toolId: row.toolId === null ? null : (toolKeys.get(row.toolId) ?? null),
		toolName: row.toolName,
		toolKind: row.toolKind,
		targetId: row.targetId,
		caller: row.userId ? (people.get(row.userId) ?? unknownPerson(row.userId)) : null,
		clientName: row.clientName,
		status: row.status,
		durationMs: row.durationMs,
		executionId: row.executionId,
		errorMessage: row.errorMessage,
		appEvent: row.appEvent,
		startedAt: row.startedAt.toISOString(),
	};
}

/** Reads the tool call log of a custom MCP server with filtering, sorting, and pagination. */
@Service()
export class McpServerToolCallsService {
	constructor(
		private readonly servers: McpServerRepository,
		private readonly tools: McpServerToolRepository,
		private readonly toolCalls: McpServerToolCallRepository,
		private readonly connections: McpServerConnectionRepository,
		private readonly users: UserRepository,
	) {}

	async list(
		projectId: string,
		serverId: string,
		query: ListMcpServerToolCallsDto,
	): Promise<McpServerToolCallsResponse> {
		const server = isServerId(serverId)
			? await this.servers.findInProject(projectId, serverId)
			: null;
		if (!server) throw new McpServerNotFoundError();

		const [{ items, total }, filterOptions, currentTools, connectedUserIds] = await Promise.all([
			this.toolCalls.listByServer(server.id, {
				toolName: query.toolName,
				userId: query.userId,
				status: query.status,
				target: query.target,
				startedAfter: query.startedAfter ? new Date(query.startedAfter) : undefined,
				startedBefore: query.startedBefore ? new Date(query.startedBefore) : undefined,
				sortBy: query.sortBy,
				sortDirection: query.sortDirection,
				limit: query.limit,
				offset: query.offset,
			}),
			this.toolCalls.listFilterOptions(server.id),
			this.tools.listByVersion(server.versionId),
			this.connections.listUserIdsByServer(server.id),
		]);

		// Connection rows name every person who connected, also when their calls are older than
		// the window of recent calls that the filter options read.
		const pageUserIds = items.map((item) => item.userId).filter((id): id is string => id !== null);
		const allUserIds = [
			...new Set([...pageUserIds, ...filterOptions.userIds, ...connectedUserIds]),
		];
		const [people, toolKeys, versionNumbers] = await Promise.all([
			this.people(allUserIds),
			this.tools.keysByRowIds(
				items.map((item) => item.toolId).filter((id): id is string => id !== null),
			),
			this.toolCalls.versionNumbersById(
				server.id,
				items.flatMap(({ isPreview, versionId }) =>
					isPreview || versionId === null ? [] : [versionId],
				),
			),
		]);

		const toolNames = [
			...new Set([
				...filterOptions.toolNames,
				...items.map((item) => item.toolName),
				...currentTools.map((tool) => tool.toolName),
			]),
		].sort((a, b) => a.localeCompare(b));

		const callers = allUserIds
			.map((userId) => people.get(userId) ?? unknownPerson(userId))
			.sort((a, b) => personSortKey(a).localeCompare(personSortKey(b)));

		return {
			items: items.map((item) => toResponse(item, people, toolKeys, versionNumbers)),
			total,
			filters: { tools: toolNames, callers },
		};
	}

	private async people(userIds: string[]): Promise<Map<string, McpServerPerson>> {
		const ids = [...new Set(userIds)].filter(isUserId);
		if (ids.length === 0) return new Map();
		const users = (await this.users.findManyByIds(ids)).filter(isPerson);
		return new Map(
			users.map((user) => [
				user.id,
				{ userId: user.id, firstName: user.firstName, lastName: user.lastName, email: user.email },
			]),
		);
	}
}

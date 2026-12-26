// Fixtures for tests outside this package. They read, write, and clear the module tables here,
// so integration tests never import entities or repositories directly.
import type {
	McpServerToolCallStatus,
	McpServerToolDraftSource,
	McpServerToolKind,
	McpServerUrlTarget,
} from '@n8n/api-types';
import { Container } from '@n8n/di';

import { McpServerBlockRepository } from '../database/repositories/mcp-server-block.repository';
import {
	McpServerConnectionRepository,
	type McpServerConnectionFixtureKey,
} from '../database/repositories/mcp-server-connection.repository';
import { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { McpServerVersionRepository } from '../database/repositories/mcp-server-version.repository';
import { McpServerRequestMetricsService } from '../services/mcp-server-request-metrics.service';
import { McpServersSettingsService } from '../services/mcp-servers-settings.service';

export type McpServerFixture = {
	id?: string;
	projectId: string;
	name: string;
	slug: string;
	description?: string;
	createdById?: string | null;
	deletedAt?: Date | null;
	/** Defaults to `true`: the server gets published version 1, as after the migration. */
	published?: boolean;
};

export type McpServerToolFixture = {
	id?: string;
	serverId: string;
	kind?: McpServerToolKind;
	targetId?: string | null;
	toolName: string;
	description?: string;
	draftSource?: McpServerToolDraftSource;
	toolData?: Record<string, unknown> | null;
	position?: number;
};

export type McpServerConnectionFixture = {
	serverId: string;
	userId: string;
	oauthClientId: string;
	/** Defaults to `published`, the server URL. */
	target?: McpServerUrlTarget;
	clientName: string;
	firstUsedAt?: Date;
	lastUsedAt?: Date;
};

export type McpServerBlockFixture = {
	serverId: string;
	userId: string;
	blockedById?: string | null;
	blockedAt?: Date;
};

export type McpServerToolCallFixture = {
	serverId: string;
	versionId?: string | null;
	isPreview?: boolean;
	toolId?: string | null;
	toolName: string;
	toolKind?: McpServerToolKind;
	targetId?: string | null;
	userId?: string | null;
	oauthClientId?: string | null;
	clientName: string;
	status: McpServerToolCallStatus;
	durationMs: number;
	executionId?: string | null;
	errorMessage?: string | null;
	startedAt?: Date;
};

export type McpServerConnectionKey = McpServerConnectionFixtureKey;

/**
 * Inserts a server with its first version and reserves its slug. The version is published unless
 * `published` is `false`. Returns the server with the fields of its draft.
 */
export async function createMcpServer({ published = true, ...fixture }: McpServerFixture) {
	const servers = Container.get(McpServerRepository);
	const versions = Container.get(McpServerVersionRepository);
	// The pointers move only on a server that is not deleted, so the delete comes last.
	const row = await servers.insertFixture({ ...fixture, deletedAt: null });
	await servers.reserveSlug(row.id, fixture.slug);
	const version = await versions.insert({
		serverId: row.id,
		name: fixture.name,
		slug: fixture.slug,
		description: fixture.description ?? '',
		createdById: fixture.createdById ?? null,
	});
	await servers.moveDraft(row.id, null, version.id);
	if (published) {
		await versions.assignNextNumber(row.id, version.id);
		await servers.setPublished(row.id, version);
		await versions.insertPublishEvent({
			serverId: row.id,
			versionId: version.id,
			event: 'published',
			userId: fixture.createdById ?? null,
		});
	}
	if (fixture.deletedAt) await servers.markDeleted(row.id, fixture.deletedAt);
	return await findMcpServerOrFail(row.id);
}

/** Reads a server by ID with the fields of its draft, including soft-deleted servers. */
export async function findMcpServer(serverId: string) {
	return await Container.get(McpServerRepository).findRecordById(serverId);
}

async function findMcpServerOrFail(serverId: string) {
	const server = await findMcpServer(serverId);
	if (!server) throw new Error(`MCP server ${serverId} not found`);
	return server;
}

/** Soft-deletes a server by ID, or by a slug that it reserved. */
export async function softDeleteMcpServer(where: { id: string } | { slug: string }): Promise<void> {
	const servers = Container.get(McpServerRepository);
	const serverId = 'id' in where ? where.id : await servers.findIdByReservedSlug(where.slug);
	if (serverId) await servers.markDeleted(serverId);
}

/** Gives the reservation of `slug` to another server, also when a server uses the slug. */
export async function moveMcpServerSlugReservation(slug: string, serverId: string): Promise<void> {
	await Container.get(McpServerRepository).moveReservationFixture(slug, serverId);
}

/** The versions of a server, oldest first. */
export async function findMcpServerVersions(serverId: string) {
	return await Container.get(McpServerVersionRepository).listByServer(serverId);
}

/** Gives a version the next number of its server, as a publish does. */
export async function publishMcpServerVersion(serverId: string, versionId: string) {
	return await Container.get(McpServerVersionRepository).assignNextNumber(serverId, versionId);
}

/** The publish events of a server, oldest first. */
export async function findMcpServerPublishEvents(serverId: string) {
	return await Container.get(McpServerVersionRepository).listPublishEvents(serverId);
}

/** Inserts a tool row in the draft of its server and reads it back. Omitted optional columns keep their database defaults. */
export async function createMcpServerTool(fixture: McpServerToolFixture) {
	const server = await findMcpServerOrFail(fixture.serverId);
	return await Container.get(McpServerToolRepository).insertFixture({
		...fixture,
		versionId: server.draftVersionId,
	});
}

/** Lists the tools of the draft of a server in position order. */
export async function findMcpServerTools(serverId: string) {
	const server = await findMcpServerOrFail(serverId);
	return await Container.get(McpServerToolRepository).listByVersion(server.draftVersionId);
}

/** Inserts a connection row and reads it back. Omitted dates keep their database defaults. */
export async function createMcpServerConnection(fixture: McpServerConnectionFixture) {
	return await Container.get(McpServerConnectionRepository).insertFixture(fixture);
}

/** A connection key whose target defaults to the server URL. */
type McpServerConnectionLookup = Omit<McpServerConnectionKey, 'target'> &
	Partial<Pick<McpServerConnectionKey, 'target'>>;

/** Reads one connection row by server, user, OAuth client ID, and URL (the server URL by default). */
export async function findMcpServerConnection(key: McpServerConnectionLookup) {
	return await Container.get(McpServerConnectionRepository).findForClient({
		target: 'published',
		...key,
	});
}

/** Lists all connections of one server, or every connection across all servers. */
export async function findMcpServerConnections(serverId?: string) {
	const repo = Container.get(McpServerConnectionRepository);
	return serverId ? await repo.listByServer(serverId) : await repo.findAll();
}

/** Sets the `lastUsedAt` timestamp of one connection row. */
export async function updateMcpServerConnectionLastUsedAt(
	key: McpServerConnectionLookup,
	lastUsedAt: Date,
): Promise<void> {
	await Container.get(McpServerConnectionRepository).setLastUsedAt(
		{ target: 'published', ...key },
		lastUsedAt,
	);
}

/** Inserts a block row and reads it back. Omitted `blockedAt` keeps its database default. */
export async function createMcpServerBlock(fixture: McpServerBlockFixture) {
	return await Container.get(McpServerBlockRepository).insertFixture(fixture);
}

/** Lists all blocks of one server, or every block across all servers. */
export async function findMcpServerBlocks(serverId?: string) {
	const repo = Container.get(McpServerBlockRepository);
	return serverId ? await repo.listByServer(serverId) : await repo.findAll();
}

/** Inserts a tool call log row and reads it back. Omitted optional columns keep their defaults. */
export async function createMcpServerToolCall(fixture: McpServerToolCallFixture) {
	return await Container.get(McpServerToolCallRepository).insertFixture(fixture);
}

/** The repository of the tool call log, for tests that make its writes fail. */
export function mcpServerToolCallRepository(): McpServerToolCallRepository {
	return Container.get(McpServerToolCallRepository);
}

/** Lists all tool call log rows of one server, or every row across all servers. */
export async function findMcpServerToolCalls(serverId?: string) {
	return await Container.get(McpServerToolCallRepository).findAll(serverId);
}

/** Deletes every row from the MCP server tables. */
export async function clearMcpServerTables(): Promise<void> {
	await Container.get(McpServerToolCallRepository).deleteAll();
	await Container.get(McpServerConnectionRepository).deleteAll();
	await Container.get(McpServerBlockRepository).deleteAll();
	await Container.get(McpServerToolRepository).deleteAll();
	await Container.get(McpServerRepository).deleteAll();
}

/** Runs the startup step of the admin switch, as at a restart, and returns the resulting state. */
export async function initMcpServersSettings(): Promise<boolean> {
	const settings = Container.get(McpServersSettingsService);
	await settings.init();
	return settings.isEnabled();
}

/** The in-memory counter of the hourly request summary, so a test can watch what it records. */
export function mcpServerRequestMetrics() {
	return Container.get(McpServerRequestMetricsService);
}

/**
 * Runs `before` ahead of each tool lookup, so a test can pause a request before the tool runs.
 * Returns a function that restores the lookup.
 */
export function beforeMcpServerToolLookup(before: () => Promise<void>): () => void {
	const tools = Container.get(McpServerToolRepository);
	const findByName = tools.findByName.bind(tools);
	tools.findByName = async (...args) => {
		await before();
		return await findByName(...args);
	};
	return () => {
		tools.findByName = findByName;
	};
}

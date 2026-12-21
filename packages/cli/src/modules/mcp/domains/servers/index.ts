import {
	CreateMcpServerDto,
	MCP_SERVER_ACTION_SCOPES as scopes,
	McpServerHistoryQueryDto,
	mcpServerSlugFromName,
	McpServerSlugQueryDto,
	NameMcpServerVersionDto,
	PublishMcpServerDto,
	RestoreMcpServerVersionDto,
	UpdateMcpServerDto,
} from '@n8n/api-types';
import { z } from 'zod';

import { type Operation, OperationError } from '../../operation';
import { projectId, serverOperation, target } from './access';
import { toolActions } from './tools';

const list = serverOperation({
	name: 'list_custom_mcp_servers',
	description: 'List custom MCP servers in one project or all projects available to the user.',
	risk: 'read',
	scope: scopes.list,
	input: z.strictObject({ projectId: projectId.optional() }),
	run: async ({ servers, user }, { projectId }) =>
		projectId === undefined ? await servers.listForUser(user) : await servers.list(projectId, user),
});

const get = serverOperation({
	name: 'get_custom_mcp_server',
	description:
		'Review a custom MCP server draft, tools, connection URLs, changes and publish blockers. Get a fresh draftVersionId after each tool change.',
	risk: 'read',
	scope: scopes.read,
	input: z.strictObject(target),
	run: async ({ servers, tools, user }, { projectId, serverId }) => {
		const server = await servers.getWithChangeset(projectId, serverId);
		const [items, toolDraftsAvailable] = await Promise.all([
			tools.listTools(projectId, server.id),
			tools.draftsAvailable(user),
		]);
		return { ...server, tools: items, toolDraftsAvailable };
	},
});

const checkSlug = serverOperation({
	name: 'check_custom_mcp_server_slug',
	description: 'Check if the URL slug is available for a new custom MCP server.',
	risk: 'read',
	scope: scopes.create,
	input: McpServerSlugQueryDto.schema.extend({ projectId }).strict(),
	run: async ({ servers }, { slug }) => await servers.slugAvailability(slug),
});

const checkRename = serverOperation({
	name: 'check_custom_mcp_server_rename',
	description: 'Check if an existing custom MCP server can use a URL slug.',
	risk: 'read',
	scope: scopes.update,
	input: McpServerSlugQueryDto.schema.extend(target).strict(),
	run: async ({ servers }, { slug, ...server }) => await servers.slugAvailability(slug, server),
});

const create = serverOperation({
	name: 'create_custom_mcp_server',
	description: 'Create an unpublished custom MCP server. The name sets the default URL slug.',
	risk: 'write',
	scope: scopes.create,
	input: CreateMcpServerDto.schema.partial({ slug: true }).extend({ projectId }),
	run: async ({ servers, actor }, { projectId, name, slug, description }) => {
		const urlSlug = slug ?? mcpServerSlugFromName(name);
		if (!urlSlug) throw new OperationError('Provide a URL slug for this server name.');
		return await servers.create(projectId, { name, slug: urlSlug, description }, actor);
	},
});

const update = serverOperation({
	name: 'update_custom_mcp_server',
	description:
		'Change the draft name, instructions (description) or URL slug. A slug change resets preview connections immediately and production connections at publish.',
	risk: 'write',
	scope: scopes.update,
	input: UpdateMcpServerDto.schema.extend(target).required({ draftVersionId: true }),
	run: async ({ servers, actor }, { projectId, serverId, ...changes }) =>
		await servers.update(projectId, serverId, changes, actor),
});

const publish = serverOperation({
	name: 'publish_custom_mcp_server',
	description:
		'Publish the reviewed draft to the production URL. Use the draftVersionId from get_custom_mcp_server and confirm the changes with the user first.',
	risk: 'write',
	scope: scopes.publish,
	input: PublishMcpServerDto.schema.extend(target),
	run: async ({ servers, actor }, { projectId, serverId, ...version }) =>
		await servers.publish(projectId, serverId, version, actor),
});

const unpublish = serverOperation({
	name: 'unpublish_custom_mcp_server',
	description: 'Stop serving the production URL of a custom MCP server. Keep the draft.',
	risk: 'destructive',
	scope: scopes.unpublish,
	input: z.strictObject(target),
	run: async ({ servers, actor }, { projectId, serverId }) =>
		await servers.unpublish(projectId, serverId, actor),
});

const revert = serverOperation({
	name: 'revert_custom_mcp_server',
	description: 'Discard draft changes and restore the published version of this custom MCP server.',
	risk: 'destructive',
	scope: scopes.revert,
	input: RestoreMcpServerVersionDto.schema.extend(target),
	run: async ({ servers, user }, { projectId, serverId, draftVersionId }) =>
		await servers.revert(projectId, serverId, user, draftVersionId),
});

const page = McpServerHistoryQueryDto.schema.extend(target).strict();
const versions = serverOperation({
	name: 'list_custom_mcp_server_versions',
	description: 'List saved custom MCP server versions. Use a version ID to label or restore it.',
	risk: 'read',
	scope: scopes.versions,
	input: page,
	run: async ({ history }, { projectId, serverId, offset }) =>
		await history.versions(projectId, serverId, offset),
});

const events = serverOperation({
	name: 'list_custom_mcp_server_publish_events',
	description: 'List publish and unpublish events for a custom MCP server.',
	risk: 'read',
	scope: scopes.publishEvents,
	input: page,
	run: async ({ history }, { projectId, serverId, offset }) =>
		await history.publishEvents(projectId, serverId, offset),
});

const version = { ...target, versionId: z.guid() };
const label = serverOperation({
	name: 'name_custom_mcp_server_version',
	description: 'Set the name and optional description of a saved custom MCP server version.',
	risk: 'write',
	scope: scopes.nameVersion,
	input: NameMcpServerVersionDto.schema.extend(version),
	run: async ({ history }, { projectId, serverId, versionId, ...data }) => {
		await history.nameVersion(projectId, serverId, versionId, data);
		return { versionId, updated: true };
	},
});

const restore = serverOperation({
	name: 'restore_custom_mcp_server_version',
	description:
		'Replace the current draft with a saved custom MCP server version. This does not publish it.',
	risk: 'destructive',
	scope: scopes.restoreVersion,
	input: RestoreMcpServerVersionDto.schema.extend(version),
	run: async ({ servers, user }, { projectId, serverId, versionId, draftVersionId }) =>
		await servers.restoreVersion(projectId, serverId, versionId, draftVersionId, user),
});

const remove = serverOperation({
	name: 'delete_custom_mcp_server',
	description: 'Delete a custom MCP server, remove its files and end its connections.',
	risk: 'destructive',
	scope: scopes.delete,
	input: z.strictObject(target),
	run: async ({ servers, actor }, { projectId, serverId }) => {
		await servers.delete(projectId, serverId, actor);
		return { serverId, deleted: true };
	},
});

export function serverActions(): Operation[] {
	return [
		list,
		get,
		checkSlug,
		checkRename,
		create,
		update,
		publish,
		unpublish,
		revert,
		versions,
		events,
		label,
		restore,
		remove,
		...toolActions,
	];
}

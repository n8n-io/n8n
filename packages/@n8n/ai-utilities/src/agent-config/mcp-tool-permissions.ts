import { createHash } from 'node:crypto';

import type { McpToolCategory, McpToolPermission, McpToolPermissions } from '@n8n/api-types';

export interface McpToolAnnotations {
	readOnlyHint?: boolean;
	destructiveHint?: boolean;
	idempotentHint?: boolean;
	openWorldHint?: boolean;
}

export interface McpToolDescriptor {
	name: string;
	annotations?: McpToolAnnotations;
}

export interface CompiledMcpToolPermissions {
	toolFilter?: { mode: 'exclude'; tools: string[] };
	requireApproval?: boolean | string[];
}

const READ_SEGMENTS = new Set([
	'describe',
	'fetch',
	'find',
	'get',
	'inspect',
	'list',
	'lookup',
	'preview',
	'query',
	'read',
	'retrieve',
	'search',
]);

const WRITE_SEGMENTS = new Set([
	'add',
	'append',
	'archive',
	'cancel',
	'create',
	'delete',
	'disable',
	'edit',
	'enable',
	'execute',
	'import',
	'insert',
	'invite',
	'move',
	'publish',
	'remove',
	'rename',
	'restore',
	'revoke',
	'run',
	'send',
	'set',
	'submit',
	'trigger',
	'update',
	'upload',
	'write',
]);

function toolNameSegments(name: string): string[] {
	return name
		.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((segment) => segment.length > 0);
}

export function classifyMcpTool(tool: McpToolDescriptor): McpToolCategory {
	const segments = toolNameSegments(tool.name);
	const hasWriteName = segments.some((segment) => WRITE_SEGMENTS.has(segment));

	if (tool.annotations?.readOnlyHint === false || tool.annotations?.destructiveHint === true) {
		return 'write';
	}

	if (tool.annotations?.readOnlyHint === true) {
		return 'read';
	}

	if (hasWriteName) return 'write';

	return segments.some((segment) => READ_SEGMENTS.has(segment)) ? 'read' : 'write';
}

export interface McpToolPermissionOptions {
	/**
	 * Name of the MCP server the tools belong to. Per-tool keys are matched by raw tool name and
	 * by the server-prefixed model-facing name (`<server>_<tool>`), because the latter was handed
	 * out to builders as the tool name. When both keys exist the stricter permission wins.
	 */
	serverName?: string;
}

const MAX_TOOL_NAME_LENGTH = 64;

/** Same normalisation as the agents runtime applies to the model-facing MCP tool name. */
function sanitizeToolKey(name: string): string {
	let key = name.replace(/[^a-zA-Z0-9_-]+/g, '_');
	if (key.length > MAX_TOOL_NAME_LENGTH) {
		key = key.slice(0, MAX_TOOL_NAME_LENGTH).replace(/[_-]+$/, '');
	}
	return key;
}

const TOOL_NAME_HASH_LENGTH = 8;

/**
 * Model-facing name of a tool whose prefixed name collides with another tool's. Mirrors the
 * agents runtime, which appends a stable hash of the server and raw tool name. Only the first
 * attempt is covered; later attempts need a further collision of the suffixed name itself.
 */
function collisionSuffixedToolKey(toolName: string, serverName: string): string {
	const normalized = sanitizeToolKey(`${serverName}_${toolName}`);
	const suffix = createHash('sha256')
		.update(JSON.stringify([serverName, toolName]))
		.digest('hex')
		.slice(0, TOOL_NAME_HASH_LENGTH);
	const prefix = normalized
		.slice(0, MAX_TOOL_NAME_LENGTH - TOOL_NAME_HASH_LENGTH - 1)
		.replace(/[_-]+$/, '');
	return `${prefix}_${suffix}`;
}

/**
 * Every per-tool key that refers to this tool: the raw name and the model-facing names
 * (server-prefixed, sanitized, and the collision-suffixed form).
 */
function toolKeys(toolName: string, serverName: string | undefined): string[] {
	if (serverName === undefined) return [toolName];
	return [
		...new Set([
			toolName,
			`${serverName}_${toolName}`,
			sanitizeToolKey(`${serverName}_${toolName}`),
			collisionSuffixedToolKey(toolName, serverName),
		]),
	];
}

export function resolveMcpToolPermission(
	policy: McpToolPermissions,
	tool: McpToolDescriptor,
	options: McpToolPermissionOptions & {
		/** All raw names on this server. A raw name belongs only to its listed tool. */
		rawToolNames?: ReadonlySet<string>;
	} = {},
): McpToolPermission {
	const overrides = policy.tools;
	if (overrides) {
		const matched = toolKeys(tool.name, options.serverName)
			.filter((key) => key === tool.name || !options.rawToolNames?.has(key))
			.filter((key) => Object.hasOwn(overrides, key))
			.map((key) => overrides[key]);
		if (matched.length > 0) {
			return matched.reduce<McpToolPermission>(stricterMcpToolPermission, 'always_allow');
		}
	}

	return policy.categories[classifyMcpTool(tool)];
}

/**
 * Per-tool keys that match none of the server's tools (typo, renamed or removed tool). Such a key
 * has no effect, so the tool falls back to its category permission. Needs the server name to
 * recognise prefixed keys.
 */
export function findUnmatchedMcpToolKeys(
	policies: readonly McpToolPermissions[],
	tools: McpToolDescriptor[],
	options: McpToolPermissionOptions = {},
): string[] {
	const known = new Set(tools.flatMap((tool) => toolKeys(tool.name, options.serverName)));
	const unmatched = new Set<string>();
	for (const policy of policies) {
		for (const key of Object.keys(policy.tools ?? {})) {
			if (!known.has(key)) unmatched.add(key);
		}
	}
	return [...unmatched];
}

const PERMISSION_STRICTNESS: Record<McpToolPermission, number> = {
	always_allow: 0,
	require_approval: 1,
	blocked: 2,
};

/** Block is stricter than Ask first, and Ask first is stricter than Allow. */
export function stricterMcpToolPermission(
	a: McpToolPermission,
	b: McpToolPermission,
): McpToolPermission {
	return PERMISSION_STRICTNESS[a] >= PERMISSION_STRICTNESS[b] ? a : b;
}

export function compileMcpToolPermissions(
	policy: McpToolPermissions,
	tools: McpToolDescriptor[],
	options: McpToolPermissionOptions = {},
): CompiledMcpToolPermissions {
	return compileStricterMcpToolPermissions([policy], tools, options);
}

/**
 * Compiles the stricter value of several policies for each tool, for example
 * when an admin policy and a user policy both apply to one server.
 */
export function compileStricterMcpToolPermissions(
	policies: readonly McpToolPermissions[],
	tools: McpToolDescriptor[],
	options: McpToolPermissionOptions = {},
): CompiledMcpToolPermissions {
	const blockedTools: string[] = [];
	const approvalTools: string[] = [];
	const resolveOptions = { ...options, rawToolNames: new Set(tools.map((tool) => tool.name)) };
	for (const tool of tools) {
		const permission = policies
			.map((policy) => resolveMcpToolPermission(policy, tool, resolveOptions))
			.reduce<McpToolPermission>(stricterMcpToolPermission, 'always_allow');
		if (permission === 'blocked') {
			blockedTools.push(tool.name);
			continue;
		}

		if (permission === 'require_approval') approvalTools.push(tool.name);
	}

	return {
		toolFilter: { mode: 'exclude' as const, tools: blockedTools },
		requireApproval: approvalTools,
	};
}

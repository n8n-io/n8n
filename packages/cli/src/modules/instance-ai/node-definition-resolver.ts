/**
 * Node type definition resolver.
 *
 * Resolves TypeScript type definitions for nodes from dist/node-definitions/ directories.
 * Ported from ai-workflow-builder.ee/code-builder/tools/code-builder-get.tool.ts —
 * pure functions without LangChain dependencies.
 */

import {
	parseNodeId,
	toSnakeCase,
	isValidPathComponent,
	isValidVersionSegment,
	versionDirToNumber,
	listOperationOnlyValues,
	readDefaultOperation,
	defaultOperationNote,
} from '@n8n/ai-utilities/node-catalog';
import { safeJoinPath } from '@n8n/backend-common';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import type { Dirent } from 'node:fs';

function getNodesPaths(nodeDefinitionDirs: string[]): string[] {
	return nodeDefinitionDirs.map((dir) => safeJoinPath(dir, 'nodes'));
}

function findNodeDir(
	parsed: { packageName: string; nodeName: string },
	nodesPaths: string[],
): { nodesPath: string; nodeDir: string } | null {
	for (const nodesPath of nodesPaths) {
		try {
			const nodeDir = safeJoinPath(nodesPath, parsed.packageName, parsed.nodeName);
			if (existsSync(nodeDir)) return { nodesPath, nodeDir };
		} catch {
			continue;
		}
	}
	// Tool variant fallback: e.g. "httpRequestTool" -> "httpRequest"
	if (parsed.nodeName.endsWith('Tool')) {
		const baseName = parsed.nodeName.slice(0, -4);
		for (const nodesPath of nodesPaths) {
			try {
				const nodeDir = safeJoinPath(nodesPath, parsed.packageName, baseName);
				if (existsSync(nodeDir)) return { nodesPath, nodeDir };
			} catch {
				continue;
			}
		}
	}
	return null;
}

function getNodeVersions(nodeId: string, nodeDefinitionDirs: string[]): string[] {
	const parsed = parseNodeId(nodeId);
	if (!parsed) return [];

	const nodesPaths = getNodesPaths(nodeDefinitionDirs);
	const found = findNodeDir(parsed, nodesPaths);
	if (!found) return [];

	try {
		const entries = readdirSync(found.nodeDir, { withFileTypes: true });
		const versions: string[] = [];

		for (const entry of entries) {
			if (
				entry.isFile() &&
				entry.name.startsWith('v') &&
				entry.name.endsWith('.ts') &&
				entry.name !== 'index.ts' &&
				!entry.name.endsWith('.schema.js')
			) {
				versions.push(entry.name.replace('.ts', ''));
			} else if (entry.isDirectory() && /^v\d+$/.test(entry.name)) {
				versions.push(entry.name);
			}
		}

		// Sort by numeric version descending (v22 is 2.2, not 22, so it ranks below v3)
		versions.sort((a, b) => versionDirToNumber(b) - versionDirToNumber(a));

		return versions;
	} catch {
		return [];
	}
}

interface PathResolutionResult {
	filePath?: string;
	/** All mode variants, returned when a mode-split node is requested without a mode. */
	modeVariants?: Array<{ mode: string; filePath: string }>;
	/** A line to put before the file content, for example on a default operation. */
	note?: string;
	error?: string;
}

function tryResolveNodeFilePath(
	nodeId: string,
	version: string | undefined,
	nodeDefinitionDirs: string[],
	discriminators?: { resource?: string; operation?: string; mode?: string },
): PathResolutionResult {
	const parsed = parseNodeId(nodeId);
	if (!parsed) return { error: `Invalid node ID format: '${nodeId}'` };

	if (!isValidPathComponent(parsed.packageName) || !isValidPathComponent(parsed.nodeName)) {
		return { error: `Invalid node ID: '${nodeId}'` };
	}

	const nodesPaths = getNodesPaths(nodeDefinitionDirs);
	const found = findNodeDir(parsed, nodesPaths);
	if (!found) {
		return {
			error: `Node type '${nodeId}' not found. Use search-nodes to find the correct node ID.`,
		};
	}

	try {
		return resolveFilePath(nodeId, version, found.nodeDir, nodeDefinitionDirs, discriminators);
	} catch {
		return { error: 'Invalid path - path traversal detected' };
	}
}

function resolveResourceOperationFile(
	nodeId: string,
	nodeDir: string,
	targetVersion: string,
	resources: string[],
	discriminators?: { resource?: string; operation?: string },
): PathResolutionResult {
	if (!discriminators?.resource || !discriminators?.operation) {
		// Full resource-to-operations map so the retry succeeds in one shot.
		const index = resources
			.map((resource) => {
				try {
					const ops = readdirSync(
						safeJoinPath(nodeDir, targetVersion, `resource_${toSnakeCase(resource)}`),
					)
						.filter((f) => f.startsWith('operation_') && f.endsWith('.ts'))
						.map((f) => f.replace('operation_', '').replace('.ts', ''));
					return `${resource} (${ops.join(', ')})`;
				} catch {
					return resource;
				}
			})
			.join('; ');
		return {
			error: `Node '${nodeId}' requires resource and operation discriminators. Available resource (operations): ${index}.`,
		};
	}
	if (
		!isValidPathComponent(discriminators.resource) ||
		!isValidPathComponent(discriminators.operation)
	) {
		return { error: 'Invalid discriminator value' };
	}

	const resourceDir = safeJoinPath(
		nodeDir,
		targetVersion,
		`resource_${toSnakeCase(discriminators.resource)}`,
	);
	if (!existsSync(resourceDir)) {
		return {
			error: `Invalid resource '${discriminators.resource}' for node '${nodeId}'. Available: ${resources.join(', ')}`,
		};
	}

	const filePath = safeJoinPath(
		nodeDir,
		targetVersion,
		`resource_${toSnakeCase(discriminators.resource)}`,
		`operation_${toSnakeCase(discriminators.operation)}.ts`,
	);
	if (!existsSync(filePath)) {
		const ops = readdirSync(resourceDir)
			.filter((f) => f.startsWith('operation_') && f.endsWith('.ts'))
			.map((f) => f.replace('operation_', '').replace('.ts', ''));
		return {
			error: `Invalid operation '${discriminators.operation}' for resource '${discriminators.resource}'. Available: ${ops.join(', ')}`,
		};
	}
	return { filePath };
}

function resolveModeFile(
	nodeId: string,
	nodeDir: string,
	targetVersion: string,
	modes: string[],
	discriminators?: { mode?: string },
): PathResolutionResult {
	if (!discriminators?.mode) {
		// All variants instead of an error: mode-split nodes have few, small variants.
		const variants = [...modes]
			.sort()
			.map((mode) => ({
				mode,
				filePath: safeJoinPath(nodeDir, targetVersion, `mode_${toSnakeCase(mode)}.ts`),
			}))
			.filter((variant) => existsSync(variant.filePath));
		if (variants.length > 0) return { modeVariants: variants };
		return {
			error: `Node '${nodeId}' requires mode discriminator. Available modes: ${modes.join(', ')}.`,
		};
	}
	return resolveFlatDiscriminatorFile(
		nodeId,
		nodeDir,
		targetVersion,
		'mode',
		discriminators.mode,
		modes,
	);
}

/**
 * Resolve the operation file of a node without resources (`v<N>/operation_<name>.ts`).
 * A node with one operation needs no operation value.
 */
function resolveOperationOnlyFile(
	nodeId: string,
	nodeDir: string,
	targetVersion: string,
	operations: string[],
	discriminators?: { operation?: string },
): PathResolutionResult {
	if (!discriminators?.operation && operations.length > 1) {
		const defaultResult = resolveDefaultOperationFile(nodeId, nodeDir, targetVersion, operations);
		if (defaultResult) return defaultResult;
	}
	const operation =
		discriminators?.operation ?? (operations.length === 1 ? operations[0] : undefined);
	if (!operation) {
		return {
			error: `Node '${nodeId}' requires operation discriminator. Available operations: ${operations.join(', ')}.`,
		};
	}
	return resolveFlatDiscriminatorFile(
		nodeId,
		nodeDir,
		targetVersion,
		'operation',
		operation,
		operations,
	);
}

/**
 * The default operation file, with a note that names the other operations.
 * Undefined when the version index names no default operation.
 */
function resolveDefaultOperationFile(
	nodeId: string,
	nodeDir: string,
	targetVersion: string,
	operations: string[],
): PathResolutionResult | undefined {
	const defaultOperation = readDefaultOperation(safeJoinPath(nodeDir, targetVersion));
	if (!defaultOperation || !operations.includes(defaultOperation)) return undefined;
	const result = resolveFlatDiscriminatorFile(
		nodeId,
		nodeDir,
		targetVersion,
		'operation',
		defaultOperation,
		operations,
	);
	return result.filePath
		? { ...result, note: defaultOperationNote(defaultOperation, operations) }
		: result;
}

/** Resolve `v<N>/<kind>_<value>.ts` for a discriminator that has its files in the version directory. */
function resolveFlatDiscriminatorFile(
	nodeId: string,
	nodeDir: string,
	targetVersion: string,
	kind: 'mode' | 'operation',
	value: string,
	available: string[],
): PathResolutionResult {
	if (!isValidPathComponent(value)) {
		return { error: `Invalid ${kind} value` };
	}

	const filePath = safeJoinPath(nodeDir, targetVersion, `${kind}_${toSnakeCase(value)}.ts`);
	if (!existsSync(filePath)) {
		return {
			error: `Invalid ${kind} '${value}' for node '${nodeId}'. Available: ${available.join(', ')}`,
		};
	}
	return { filePath };
}

/** The values of the `<prefix><value>.ts` files, for example `raw` for `mode_raw.ts`. */
function flatDiscriminatorValues(entries: Dirent[], prefix: string): string[] {
	return entries
		.filter((e) => e.isFile() && e.name.startsWith(prefix) && e.name.endsWith('.ts'))
		.map((e) => e.name.slice(prefix.length, -'.ts'.length));
}

function resolveFilePath(
	nodeId: string,
	version: string | undefined,
	nodeDir: string,
	nodeDefinitionDirs: string[],
	discriminators?: { resource?: string; operation?: string; mode?: string },
): PathResolutionResult {
	let targetVersion = version;
	if (!targetVersion) {
		const versions = getNodeVersions(nodeId, nodeDefinitionDirs);
		if (versions.length === 0) return { error: `No versions found for node '${nodeId}'` };
		targetVersion = versions[0];
	}

	// Normalize version format: "3.1" → "v31", "31" → "v31", "v31" → "v31"
	if (!targetVersion.startsWith('v')) {
		targetVersion = `v${targetVersion.replace('.', '')}`;
	} else {
		targetVersion = `v${targetVersion.slice(1).replace('.', '')}`;
	}

	if (!isValidVersionSegment(targetVersion)) {
		return { error: `Version '${version}' not found for node '${nodeId}'` };
	}

	// Check split vs flat structure
	const versionDir = safeJoinPath(nodeDir, targetVersion);
	const isSplit = existsSync(versionDir) && statSync(versionDir).isDirectory();

	if (isSplit) {
		const entries = readdirSync(versionDir, { withFileTypes: true });
		const resources = entries
			.filter((e) => e.isDirectory() && e.name.startsWith('resource_'))
			.map((e) => e.name.replace('resource_', ''));
		const modes = flatDiscriminatorValues(entries, 'mode_');
		const operations = listOperationOnlyValues(versionDir);

		if (resources.length > 0) {
			return resolveResourceOperationFile(
				nodeId,
				nodeDir,
				targetVersion,
				resources,
				discriminators,
			);
		}
		if (modes.length > 0) {
			return resolveModeFile(nodeId, nodeDir, targetVersion, modes, discriminators);
		}
		if (operations.length > 0) {
			return resolveOperationOnlyFile(nodeId, nodeDir, targetVersion, operations, discriminators);
		}

		return { error: `Node '${nodeId}' has split structure but no recognized discriminators` };
	}

	// Flat file
	const filePath = safeJoinPath(nodeDir, `${targetVersion}.ts`);
	if (!existsSync(filePath)) {
		return { error: `Version '${version}' not found for node '${nodeId}'` };
	}
	return { filePath };
}

// ── Public API ───────────────────────────────────────────────────────────────

export interface NodeTypeDefinitionResult {
	content: string;
	version?: string;
	error?: string;
}

/**
 * The discriminators of a split node: resources with their operations, or the
 * operations of a node without resources.
 */
export type NodeDiscriminators =
	| { resources: Array<{ name: string; operations: string[] }> }
	| { operations: string[] };

/** The `resource_<name>/operation_<name>.ts` files of a version directory. */
function listResourceOperations(
	versionDir: string,
	entries: Dirent[],
): Array<{ name: string; operations: string[] }> {
	return entries
		.filter((e) => e.isDirectory() && e.name.startsWith('resource_'))
		.map((dir) => ({
			name: dir.name.replace('resource_', ''),
			operations: flatDiscriminatorValues(
				readdirSync(safeJoinPath(versionDir, dir.name), { withFileTypes: true }),
				'operation_',
			),
		}));
}

/** The latest split version directory of a node, or null for a flat node. */
function findLatestSplitVersionDir(nodeId: string, nodeDefinitionDirs: string[]): string | null {
	const parsed = parseNodeId(nodeId);
	if (!parsed) return null;
	if (!isValidPathComponent(parsed.packageName) || !isValidPathComponent(parsed.nodeName))
		return null;

	const found = findNodeDir(parsed, getNodesPaths(nodeDefinitionDirs));
	const versions = getNodeVersions(nodeId, nodeDefinitionDirs);
	if (!found || versions.length === 0) return null;

	const versionDir = safeJoinPath(found.nodeDir, versions[0]);
	return existsSync(versionDir) && statSync(versionDir).isDirectory() ? versionDir : null;
}

/**
 * List the resource/operation or operation discriminators of a node.
 * Returns null for flat (non-split) nodes and mode-split nodes.
 */
export function listNodeDiscriminators(
	nodeId: string,
	nodeDefinitionDirs: string[],
): NodeDiscriminators | null {
	const versionDir = findLatestSplitVersionDir(nodeId, nodeDefinitionDirs);
	if (!versionDir) return null;

	const entries = readdirSync(versionDir, { withFileTypes: true });
	const resources = listResourceOperations(versionDir, entries);
	if (resources.length > 0) return { resources };

	const operations = listOperationOnlyValues(versionDir);
	return operations.length > 0 ? { operations } : null;
}

/**
 * Resolve and read a TypeScript type definition for a node.
 */
export function resolveNodeTypeDefinition(
	nodeId: string,
	nodeDefinitionDirs: string[],
	options?: { version?: string; resource?: string; operation?: string; mode?: string },
): NodeTypeDefinitionResult {
	const nodesPaths = getNodesPaths(nodeDefinitionDirs);
	if (!nodesPaths.some((p) => existsSync(p))) {
		return {
			content: '',
			error: 'Node types directory not found. Types may not have been generated yet.',
		};
	}

	const discriminators = options
		? { resource: options.resource, operation: options.operation, mode: options.mode }
		: undefined;

	// Try exact node ID first
	let result = tryResolveNodeFilePath(nodeId, options?.version, nodeDefinitionDirs, discriminators);

	// Tool variant fallback: "googleCalendarTool" → "googleCalendar"
	if (result.error && nodeId.endsWith('Tool')) {
		const baseNodeId = nodeId.slice(0, -4);
		result = tryResolveNodeFilePath(
			baseNodeId,
			options?.version,
			nodeDefinitionDirs,
			discriminators,
		);
	}

	if (result.error || (!result.filePath && !result.modeVariants)) {
		return { content: '', error: result.error ?? `Node type '${nodeId}' not found.` };
	}

	try {
		if (result.modeVariants) {
			const sections = result.modeVariants.map(
				(variant) =>
					`// ── mode: ${variant.mode} ──
${readFileSync(variant.filePath, 'utf-8')}`,
			);
			const header = `// No mode discriminator was given — definitions for all ${String(result.modeVariants.length)} modes of '${nodeId}' follow (pass \`mode\` to fetch a single one).`;
			const actualVersion = result.modeVariants[0].filePath.match(/\/(v\d+)(?:\/|\.ts)/)?.[1];
			return { content: [header, ...sections].join('\n\n'), version: actualVersion };
		}
		const filePath = result.filePath!;
		const fileContent = readFileSync(filePath, 'utf-8');
		const content = result.note ? `${result.note}\n\n${fileContent}` : fileContent;
		const actualVersion = filePath.match(/\/(v\d+)(?:\/|\.ts)/)?.[1];
		return { content, version: actualVersion };
	} catch (error) {
		return {
			content: '',
			error: `Error reading node definition for '${nodeId}': ${error instanceof Error ? error.message : 'Unknown error'}`,
		};
	}
}

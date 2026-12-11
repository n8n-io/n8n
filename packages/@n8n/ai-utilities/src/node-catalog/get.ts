/**
 * Plain node-type-definition lookup helpers.
 *
 * Returns the full TypeScript type definition for a specific node from the
 * generated workflow-sdk types. No LangChain dependency — the LangChain
 * `tool()` wrapper lives in `@n8n/ai-workflow-builder` and re-uses
 * `getNodeTypes()` from this module.
 */

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Validate a path component to prevent path traversal attacks.
 * Rejects empty values, path separators, traversal sequences, and null bytes.
 */
export function isValidPathComponent(component: string): boolean {
	if (!component || component.trim() === '') {
		return false;
	}

	// Reject null bytes
	if (component.includes('\0')) {
		return false;
	}

	// Reject path separators
	if (component.includes('/') || component.includes('\\')) {
		return false;
	}

	// Reject parent directory traversal
	if (component === '..' || component.startsWith('..')) {
		return false;
	}

	return true;
}

/**
 * Validate a normalized version segment (`v1`, `v31`).
 * Generated definitions only ever use this shape, so anything else is rejected
 * before it reaches a path join.
 */
export function isValidVersionSegment(segment: string): boolean {
	return /^v\d+$/.test(segment);
}

/**
 * Validate that a resolved path is within the expected base directory.
 * Prevents path traversal even if components pass basic validation.
 */
export function validatePathWithinBase(filePath: string, baseDir: string): boolean {
	const resolvedPath = resolve(filePath);
	const resolvedBase = resolve(baseDir);
	const separator = process.platform === 'win32' ? '\\' : '/';

	// Path must start with base directory (with trailing separator to prevent prefix attacks)
	return resolvedPath.startsWith(resolvedBase + separator) || resolvedPath === resolvedBase;
}

/**
 * Get the paths to the generated nodes directories.
 * Searches the configured built-in definition directories.
 */
function getGeneratedNodesPaths(nodeDefinitionDirs?: string[]): string[] {
	if (nodeDefinitionDirs && nodeDefinitionDirs.length > 0) {
		return nodeDefinitionDirs.map((dir) => join(dir, 'nodes'));
	}

	return [];
}

/**
 * Find the first nodes path that contains the given node directory.
 * Returns { nodesPath, nodeDir } or null if not found in any dir.
 *
 * Tool variants (e.g. "slackHitlTool", "httpRequestTool") have no on-disk type files;
 * fall back to the base node by stripping the suffix. The regex tries "HitlTool" before
 * "Tool" so "slackHitlTool" resolves to "slack", not "slackHitl".
 */
function findNodeDir(
	parsed: { packageName: string; nodeName: string },
	nodesPaths: string[],
): { nodesPath: string; nodeDir: string } | null {
	const candidates = [parsed.nodeName];
	const baseName = parsed.nodeName.replace(/(?:HitlTool|Tool)$/, '');
	if (baseName !== parsed.nodeName) candidates.push(baseName);

	for (const candidate of candidates) {
		for (const nodesPath of nodesPaths) {
			const nodeDir = join(nodesPath, parsed.packageName, candidate);
			if (existsSync(nodeDir)) {
				return { nodesPath, nodeDir };
			}
		}
	}

	return null;
}

/**
 * Convert string to snake_case for file/folder naming
 * Examples: "runOnceForAllItems" -> "run_once_for_all_items"
 */
export function toSnakeCase(str: string): string {
	return str
		.replace(/([A-Z])/g, '_$1')
		.toLowerCase()
		.replace(/^_/, '')
		.replace(/[-\s]+/g, '_');
}

/**
 * Check if a node uses split version structure (v{N}/ directory vs v{N}.ts file)
 * Returns true if the version directory exists, regardless of whether a flat file also exists.
 * This ensures we prefer split structure (smaller, specific files) over flat files when both exist.
 */
function isSplitVersionStructure(nodeDir: string, versionStr: string): boolean {
	const versionDir = join(nodeDir, versionStr);
	// Return true if directory exists (prefer split structure over flat file)
	return existsSync(versionDir) && statSync(versionDir).isDirectory();
}

/** Discriminator values found in the files of a split version directory. */
interface AvailableDiscriminators {
	resources?: string[];
	modes?: string[];
	/** Operations of a node without resources (`operation_<name>.ts` in the version directory) */
	operations?: string[];
}

/** `mode_raw.ts` → `raw` for the prefix `mode_`; undefined for other files. */
function flatDiscriminatorValue(fileName: string, prefix: string): string | undefined {
	if (!fileName.startsWith(prefix) || !fileName.endsWith('.ts')) return undefined;
	return fileName.slice(prefix.length, -'.ts'.length);
}

/**
 * The first line that the SDK definition generator writes into each operation file:
 * `// <Node> v<N> — operation=<value>`, then `: <description>` when the operation has one.
 */
const OPERATION_HEADER_PATTERN = /^\/\/ .+ — operation=(\S+?)(?:: .*)?$/;

/** The header line of an operation file in the definition format before the compact one. */
const LEGACY_OPERATION_HEADER_PATTERN = /^ \* Discriminator: operation=(\S+)$/m;

/** The `operation` value in the header of a generated file, or undefined. */
function readOperationHeader(filePath: string): string | undefined {
	try {
		const content = readFileSync(filePath, 'utf-8');
		const [firstLine] = content.split('\n', 1);
		const match =
			OPERATION_HEADER_PATTERN.exec(firstLine) ?? LEGACY_OPERATION_HEADER_PATTERN.exec(content);
		return match?.[1];
	} catch {
		return undefined;
	}
}

/**
 * The operations of a node without resources, as parameter values (`sendAndWait`).
 * The file names hold the snake-case form (`operation_send_and_wait.ts`), which is
 * not a valid parameter value, so this reads the header of each file. A file
 * without the header gives its file-name value. The values are sorted.
 */
export function listOperationOnlyValues(versionDir: string): string[] {
	let fileNames: string[];
	try {
		fileNames = readdirSync(versionDir, { withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => entry.name);
	} catch {
		return [];
	}
	return fileNames
		.map((name) => {
			const fileValue = flatDiscriminatorValue(name, 'operation_');
			if (fileValue === undefined) return undefined;
			return readOperationHeader(join(versionDir, name)) ?? fileValue;
		})
		.filter((value): value is string => value !== undefined)
		.sort();
}

/** The header line that the SDK type generator writes into the version index file. */
const DEFAULT_OPERATION_HEADER_PATTERN = /^ \* Default operation: (\S+)$/m;

/**
 * The default `operation` of a node without resources, from the header of the
 * generated `index.ts` in the version directory. Undefined when it has none.
 */
function readDefaultOperation(versionDir: string): string | undefined {
	try {
		const content = readFileSync(join(versionDir, 'index.ts'), 'utf-8');
		return DEFAULT_OPERATION_HEADER_PATTERN.exec(content)?.[1];
	} catch {
		return undefined;
	}
}

/** The note on a default operation definition that names the other operations. */
function defaultOperationNote(defaultOperation: string, operations: string[]): string {
	const others = operations.filter((operation) => operation !== defaultOperation);
	return `// This is the \`${defaultOperation}\` operation. Other operations: ${others.join(', ')}. Pass \`operation\` to get one of them.`;
}

/**
 * Get available discriminators for a split version
 * Returns { resources, modes, operations } based on directory structure
 */
function getAvailableDiscriminators(nodeDir: string, versionStr: string): AvailableDiscriminators {
	const versionDir = join(nodeDir, versionStr);
	if (!existsSync(versionDir)) {
		return {};
	}

	try {
		const entries = readdirSync(versionDir, { withFileTypes: true });
		const resources = entries
			.filter((entry) => entry.isDirectory() && entry.name.startsWith('resource_'))
			.map((entry) => entry.name.replace('resource_', ''));
		const modes = entries
			.filter((entry) => entry.isFile())
			.map((entry) => flatDiscriminatorValue(entry.name, 'mode_'))
			.filter((value): value is string => value !== undefined);
		const operations = listOperationOnlyValues(versionDir);

		return {
			resources: resources.length > 0 ? resources : undefined,
			modes: modes.length > 0 ? modes : undefined,
			operations: operations.length > 0 ? operations : undefined,
		};
	} catch {
		return {};
	}
}

/**
 * Parse a node ID into package and node name components
 * Examples:
 *   "n8n-nodes-base.httpRequest" -> { package: "n8n-nodes-base", nodeName: "httpRequest" }
 *   "@n8n/n8n-nodes-langchain.agent" -> { package: "n8n-nodes-langchain", nodeName: "agent" }
 */
export function parseNodeId(nodeId: string): { packageName: string; nodeName: string } | null {
	// Handle @n8n/ prefixed packages (langchain)
	if (nodeId.startsWith('@n8n/')) {
		const withoutPrefix = nodeId.slice(5); // Remove "@n8n/"
		const dotIndex = withoutPrefix.indexOf('.');
		if (dotIndex === -1) {
			return null;
		}
		return {
			packageName: withoutPrefix.slice(0, dotIndex),
			nodeName: withoutPrefix.slice(dotIndex + 1),
		};
	}

	// Handle regular packages
	const dotIndex = nodeId.indexOf('.');
	if (dotIndex === -1) {
		return null;
	}
	return {
		packageName: nodeId.slice(0, dotIndex),
		nodeName: nodeId.slice(dotIndex + 1),
	};
}

/**
 * Turn a `v{digits}` directory name into a comparable numeric version.
 *
 * Version dirs drop the dot (2.2 -> v22, 3.1 -> v31, 3 -> v3), so a naive
 * `parseInt` reads v22 as 22 and ranks it above v3. A two-digit suffix is a
 * major.minor pair; anything else is the number as-is.
 *
 * The encoding stays ambiguous for a two-digit major (a future `v10` reads as
 * 1.0), but no node is anywhere near that, and this matches the `parseRequestedVersion`
 * convention used elsewhere. Fixing it properly means an unambiguous dir name at generation time.
 */
export function versionDirToNumber(versionDir: string): number {
	const digits = versionDir.slice(1);
	if (/^\d{2}$/.test(digits)) {
		return Number(`${digits[0]}.${digits[1]}`);
	}
	return Number.parseFloat(digits);
}

/**
 * Get available versions for a node
 * Returns array of version strings like ['v34', 'v2'] sorted by version descending
 */
function getNodeVersions(nodeId: string, nodeDefinitionDirs?: string[]): string[] {
	const parsed = parseNodeId(nodeId);
	if (!parsed) {
		return [];
	}

	const nodesPaths = getGeneratedNodesPaths(nodeDefinitionDirs);
	const found = findNodeDir(parsed, nodesPaths);

	if (!found) {
		return [];
	}

	const { nodeDir } = found;

	try {
		const entries = readdirSync(nodeDir, { withFileTypes: true });
		const versions: string[] = [];

		for (const entry of entries) {
			// Flat file: v1.ts, v2.ts, etc. (exclude schema files and index.ts)
			if (
				entry.isFile() &&
				entry.name.startsWith('v') &&
				entry.name.endsWith('.ts') &&
				entry.name !== 'index.ts' &&
				!entry.name.endsWith('.schema.js')
			) {
				versions.push(entry.name.replace('.ts', ''));
			}
			// Split directory: v1/, v2/, etc.
			else if (entry.isDirectory() && /^v\d+$/.test(entry.name)) {
				versions.push(entry.name);
			}
		}

		// Sort by numeric version descending
		versions.sort((a, b) => versionDirToNumber(b) - versionDirToNumber(a));

		return versions;
	} catch {
		return [];
	}
}

/** Result of path resolution - either a file path or an error */
interface PathResolutionResult {
	filePath?: string;
	error?: string;
	requiresDiscriminators?: boolean;
	availableDiscriminators?: AvailableDiscriminators;
	/** All mode variants, returned when a mode-split node is requested without a mode. */
	modeVariants?: Array<{ mode: string; filePath: string }>;
	/** A line to put before the file content, for example on a default operation. */
	note?: string;
}

/**
 * Resolve resource/operation path for split version structure
 */
function resolveResourceOperationPath(
	nodeDir: string,
	targetVersion: string,
	nodeId: string,
	available: AvailableDiscriminators,
	discriminators?: { resource?: string; operation?: string },
): PathResolutionResult {
	if (!discriminators?.resource || !discriminators?.operation) {
		// Full resource-to-operations map so the retry succeeds in one shot.
		const index = (available.resources ?? [])
			.map((resource) => {
				try {
					const ops = readdirSync(join(nodeDir, targetVersion, `resource_${toSnakeCase(resource)}`))
						.filter((f) => f.startsWith('operation_') && f.endsWith('.ts'))
						.map((f) => f.replace('operation_', '').replace('.ts', ''));
					return `${resource} (${ops.join(', ')})`;
				} catch {
					return resource;
				}
			})
			.join('; ');
		return {
			error: `Error: Node '${nodeId}' requires resource and operation discriminators. Available resource (operations): ${index}.`,
			requiresDiscriminators: true,
			availableDiscriminators: available,
		};
	}

	// Security: Validate discriminator values to prevent path traversal
	if (!isValidPathComponent(discriminators.resource)) {
		return {
			error: `Error: Invalid resource value '${discriminators.resource}' - contains invalid characters`,
		};
	}
	if (!isValidPathComponent(discriminators.operation)) {
		return {
			error: `Error: Invalid operation value '${discriminators.operation}' - contains invalid characters`,
		};
	}

	// Validate resource
	const resourcePath = `resource_${toSnakeCase(discriminators.resource)}`;
	const resourceDir = join(nodeDir, targetVersion, resourcePath);
	if (!existsSync(resourceDir)) {
		return {
			error: `Error: Invalid resource '${discriminators.resource}' for node '${nodeId}'. Available: ${available.resources?.join(', ')}`,
		};
	}

	// Validate operation
	const operationFile = `operation_${toSnakeCase(discriminators.operation)}.ts`;
	const filePath = join(resourceDir, operationFile);

	// Security: Final path validation - ensure we're still within nodeDir
	if (!validatePathWithinBase(filePath, nodeDir)) {
		return {
			error: 'Error: Invalid path - path traversal detected',
		};
	}

	if (!existsSync(filePath)) {
		try {
			const ops = readdirSync(resourceDir)
				.filter((f) => f.startsWith('operation_') && f.endsWith('.ts'))
				.map((f) => f.replace('operation_', '').replace('.ts', ''));
			return {
				error: `Error: Invalid operation '${discriminators.operation}' for resource '${discriminators.resource}'. Available: ${ops.join(', ')}`,
			};
		} catch {
			return {
				error: `Error: Could not read operations for resource '${discriminators.resource}'`,
			};
		}
	}

	return { filePath };
}

/**
 * Resolve mode path for split version structure
 */
function resolveModePath(
	nodeDir: string,
	targetVersion: string,
	nodeId: string,
	available: AvailableDiscriminators,
	mode?: string,
): PathResolutionResult {
	if (!mode) {
		// All variants instead of an error: mode-split nodes have few, small variants.
		const variants = (available.modes ?? [])
			.filter((m) => isValidPathComponent(m))
			.sort()
			.map((m) => ({
				mode: m,
				filePath: join(nodeDir, targetVersion, `mode_${toSnakeCase(m)}.ts`),
			}))
			.filter(
				(variant) =>
					validatePathWithinBase(variant.filePath, nodeDir) && existsSync(variant.filePath),
			);
		if (variants.length > 0) return { modeVariants: variants };
		return {
			error: `Error: Node '${nodeId}' requires mode discriminator. Available modes: ${available.modes?.join(', ')}.`,
			requiresDiscriminators: true,
			availableDiscriminators: available,
		};
	}

	return resolveFlatDiscriminatorFile(
		nodeDir,
		targetVersion,
		nodeId,
		'mode',
		mode,
		available.modes,
	);
}

/** The resolved operation file of a node without resources, or an error. */
export interface OperationOnlyResolution {
	filePath?: string;
	/** A line to put before the file content when the default operation was picked. */
	note?: string;
	error?: string;
}

/**
 * Resolve the operation file of a node without resources (`v<N>/operation_<name>.ts`).
 * Without an operation, this picks the default operation from the version index and
 * adds a note that names the others. A node with one operation needs no operation value.
 */
export function resolveOperationOnlyFile(
	nodeDir: string,
	targetVersion: string,
	nodeId: string,
	operations: string[],
	operation?: string,
): OperationOnlyResolution {
	if (!operation && operations.length > 1) {
		const defaultResult = resolveDefaultOperationPath(nodeDir, targetVersion, nodeId, operations);
		if (defaultResult) return defaultResult;
	}
	const value = operation ?? (operations.length === 1 ? operations[0] : undefined);
	if (!value) {
		return {
			error: `Error: Node '${nodeId}' requires operation discriminator. Available operations: ${operations.join(', ')}.`,
		};
	}
	return resolveFlatDiscriminatorFile(
		nodeDir,
		targetVersion,
		nodeId,
		'operation',
		value,
		operations,
	);
}

/**
 * The default operation file, with a note that names the other operations.
 * Undefined when the version index names no default operation.
 */
function resolveDefaultOperationPath(
	nodeDir: string,
	targetVersion: string,
	nodeId: string,
	operations: string[],
): OperationOnlyResolution | undefined {
	const defaultOperation = readDefaultOperation(join(nodeDir, targetVersion));
	if (!defaultOperation || !operations.includes(defaultOperation)) return undefined;
	const result = resolveFlatDiscriminatorFile(
		nodeDir,
		targetVersion,
		nodeId,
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
	nodeDir: string,
	targetVersion: string,
	nodeId: string,
	kind: 'mode' | 'operation',
	value: string,
	available: string[] | undefined,
): PathResolutionResult {
	// Security: Validate the value to prevent path traversal
	if (!isValidPathComponent(value)) {
		return {
			error: `Error: Invalid ${kind} value '${value}' - contains invalid characters`,
		};
	}

	const filePath = join(nodeDir, targetVersion, `${kind}_${toSnakeCase(value)}.ts`);

	// Security: Final path validation - ensure we're still within nodeDir
	if (!validatePathWithinBase(filePath, nodeDir)) {
		return {
			error: 'Error: Invalid path - path traversal detected',
		};
	}

	if (!existsSync(filePath)) {
		return {
			error: `Error: Invalid ${kind} '${value}' for node '${nodeId}'. Available: ${available?.join(', ')}`,
		};
	}

	return { filePath };
}

/**
 * Get the file path for a node ID, optionally for a specific version and discriminators.
 * If no version specified, returns the latest version. If the node uses split structure,
 * discriminators are required. Tool-variant fallback is handled in findNodeDir.
 */
function getNodeFilePath(
	nodeId: string,
	version: string | undefined,
	nodeDefinitionDirs: string[] | undefined,
	discriminators: { resource?: string; operation?: string; mode?: string } | undefined,
): PathResolutionResult {
	const parsed = parseNodeId(nodeId);
	if (!parsed) {
		return { error: `Invalid node ID format: '${nodeId}'` };
	}

	// Security: Validate parsed components to prevent path traversal
	if (!isValidPathComponent(parsed.packageName)) {
		return {
			error: `Error: Invalid package name in node ID '${nodeId}' - contains invalid characters`,
		};
	}
	if (!isValidPathComponent(parsed.nodeName)) {
		return {
			error: `Error: Invalid node name in node ID '${nodeId}' - contains invalid characters`,
		};
	}

	const nodesPaths = getGeneratedNodesPaths(nodeDefinitionDirs);
	const found = findNodeDir(parsed, nodesPaths);

	if (!found) {
		return {
			error: `Node type '${nodeId}' not found. Use search_node to find the correct node ID.`,
		};
	}

	const { nodesPath, nodeDir } = found;

	// Security: Final path validation - ensure we're still within nodesPath
	if (!validatePathWithinBase(nodeDir, nodesPath)) {
		return { error: 'Error: Invalid path - path traversal detected' };
	}

	let targetVersion = version;

	// If no version specified, find the latest version
	if (!targetVersion) {
		const versions = getNodeVersions(nodeId, nodeDefinitionDirs);
		if (versions.length === 0) {
			return { error: `No versions found for node '${nodeId}'` };
		}
		targetVersion = versions[0]; // Latest version (sorted descending)
	}

	// Convert version to file format:
	// - "3.1" -> "v31"
	// - "31" -> "v31"
	// - "v31" -> "v31"
	// - "v3.1" -> "v31"
	if (!targetVersion.startsWith('v')) {
		targetVersion = `v${targetVersion.replace('.', '')}`;
	} else {
		targetVersion = `v${targetVersion.slice(1).replace('.', '')}`;
	}

	if (!isValidVersionSegment(targetVersion)) {
		return { error: `Version '${version}' not found for node '${nodeId}'` };
	}

	// Check if this is a split version structure
	if (isSplitVersionStructure(nodeDir, targetVersion)) {
		const available = getAvailableDiscriminators(nodeDir, targetVersion);

		// Handle resource/operation pattern
		if (available.resources && available.resources.length > 0) {
			return resolveResourceOperationPath(
				nodeDir,
				targetVersion,
				nodeId,
				available,
				discriminators,
			);
		}

		// Handle mode pattern
		if (available.modes && available.modes.length > 0) {
			return resolveModePath(nodeDir, targetVersion, nodeId, available, discriminators?.mode);
		}

		// Handle operation pattern of nodes without resources
		if (available.operations && available.operations.length > 0) {
			return resolveOperationOnlyFile(
				nodeDir,
				targetVersion,
				nodeId,
				available.operations,
				discriminators?.operation,
			);
		}

		// Split structure exists but no recognized discriminator directories
		return {
			error: `Error: Node '${nodeId}' has split structure but no recognized discriminators found`,
		};
	}

	// Flat file structure
	const filePath = join(nodeDir, `${targetVersion}.ts`);

	if (!validatePathWithinBase(filePath, nodeDir)) {
		return { error: 'Error: Invalid path - path traversal detected' };
	}

	if (!existsSync(filePath)) {
		return { error: `Version '${version}' not found for node '${nodeId}'` };
	}

	return { filePath };
}

/**
 * Get the type definition for a single node ID, optionally for a specific version and discriminators
 */
export function getNodeTypeDefinition(
	nodeId: string,
	version?: string,
	nodeDefinitionDirs?: string[],
	discriminators?: { resource?: string; operation?: string; mode?: string },
): {
	nodeId: string;
	version?: string;
	content: string;
	availableVersions?: string[];
	error?: string;
} {
	// Check if any types directory exists
	const nodesPaths = getGeneratedNodesPaths(nodeDefinitionDirs);
	const anyDirExists = nodesPaths.some((p) => existsSync(p));
	if (!anyDirExists) {
		const errorMsg = nodeDefinitionDirs
			? 'Node types directory not found in any of the configured dirs. Types may not have been generated yet.'
			: 'Node types not found. The generated types directory does not exist. Ensure the application has started properly and types have been generated.';
		return {
			nodeId,
			content: '',
			error: errorMsg,
		};
	}

	const pathResult = getNodeFilePath(nodeId, version, nodeDefinitionDirs, discriminators);

	if (pathResult.error) {
		const availableVersions = getNodeVersions(nodeId, nodeDefinitionDirs);
		return {
			nodeId,
			version,
			content: '',
			availableVersions: availableVersions.length > 0 ? availableVersions : undefined,
			error: pathResult.error,
		};
	}

	if (pathResult.modeVariants) {
		try {
			const sections = pathResult.modeVariants.map(
				(variant) => `// ── mode: ${variant.mode} ──\n${readFileSync(variant.filePath, 'utf-8')}`,
			);
			const header = `// No mode discriminator was given — definitions for all ${String(pathResult.modeVariants.length)} modes of '${nodeId}' follow (pass \`mode\` to fetch a single one).`;
			const actualVersion = pathResult.modeVariants[0].filePath.match(/\/(v\d+)(?:\/|\.ts)/)?.[1];
			return { nodeId, version: actualVersion, content: [header, ...sections].join('\n\n') };
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : 'Unknown error';
			return {
				nodeId,
				content: '',
				error: `Error reading node definition for '${nodeId}': ${errorMessage}`,
			};
		}
	}

	if (!pathResult.filePath) {
		return {
			nodeId,
			content: '',
			error: `Node type '${nodeId}' not found. Use search_node to find the correct node ID.`,
		};
	}

	try {
		const fileContent = readFileSync(pathResult.filePath, 'utf-8');
		const content = pathResult.note ? `${pathResult.note}\n\n${fileContent}` : fileContent;

		// Extract version from file path - handles both flat (v1.ts) and split (v1/...) structures
		const actualVersion = pathResult.filePath.match(/\/(v\d+)(?:\/|\.ts)/)?.[1];

		return { nodeId, version: actualVersion, content };
	} catch (error) {
		const errorMessage = error instanceof Error ? error.message : 'Unknown error';
		return {
			nodeId,
			content: '',
			error: `Error reading node definition for '${nodeId}': ${errorMessage}`,
		};
	}
}

/** Node request can be a simple string or an object with optional version and discriminators */
export type NodeRequest =
	| string
	| {
			nodeId: string;
			version?: string;
			// Discriminator parameters for split type files
			resource?: string;
			operation?: string;
			mode?: string;
	  };

/**
 * Options for creating the node get tool
 */
export interface CodeBuilderGetToolOptions {
	/**
	 * Ordered list of directories to search for built-in node definitions.
	 */
	nodeDefinitionDirs?: string[];
}

/**
 * Look up TypeScript type definitions for one or more nodes.
 *
 * Accepts simple node id strings or objects carrying discriminators
 * (resource/operation/mode). Returns a single formatted string containing
 * the definitions for all successfully-resolved nodes, with any errors
 * appended in an "# Errors" section.
 */
export function getNodeTypes(
	nodeIds: NodeRequest[],
	options: CodeBuilderGetToolOptions = {},
): string {
	const { nodeDefinitionDirs } = options;
	const results: string[] = [];
	const errors: string[] = [];

	for (const nodeRequest of nodeIds) {
		const nodeId = typeof nodeRequest === 'string' ? nodeRequest : nodeRequest.nodeId;
		const version = typeof nodeRequest === 'string' ? undefined : nodeRequest.version;

		const discriminators =
			typeof nodeRequest === 'string'
				? undefined
				: {
						resource: nodeRequest.resource,
						operation: nodeRequest.operation,
						mode: nodeRequest.mode,
					};

		const result = getNodeTypeDefinition(nodeId, version, nodeDefinitionDirs, discriminators);
		if (result.error) {
			errors.push(result.error);
		} else {
			const versionLabel = result.version ? ` (${result.version})` : '';
			results.push(`## ${nodeId}${versionLabel}\n\n\`\`\`typescript\n${result.content}\n\`\`\``);
		}
	}

	let response = '';

	if (results.length > 0) {
		response += `# TypeScript Type Definitions\n\n${results.join('\n\n---\n\n')}`;
	}

	if (errors.length > 0) {
		response += `\n\n# Errors\n\n${errors.join('\n')}`;
	}

	return response;
}

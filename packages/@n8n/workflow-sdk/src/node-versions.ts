/**
 * Node type shorthands and default node versions.
 *
 * Builder code may write a short node type (`'httpRequest'`, `'langchain.agent'`)
 * and leave out the node version. The SDK expands the type and uses the default
 * version of the node: the version that a new node gets in the editor. A node
 * can have a later version that is opt-in, so this is not always the highest.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

import { getSchemaBaseDirs } from './validation/node-parameter-schema/schema-validator';

const BASE_PACKAGE = 'n8n-nodes-base';
const LANGCHAIN_PACKAGE = '@n8n/n8n-nodes-langchain';
const LANGCHAIN_ALIAS = 'langchain.';

/** Returns the default version of a node type, or undefined when the type is unknown. */
export type NodeVersionResolver = (nodeType: string) => number | undefined;

let customResolver: NodeVersionResolver | undefined;
const registeredVersions = new Map<string, number>();
const scannedVersions = new Map<string, number | undefined>();
let scannedDirsKey = '';

/**
 * Expand a short node type to its full id.
 * `'httpRequest'` becomes `'n8n-nodes-base.httpRequest'`.
 * `'langchain.agent'` becomes `'@n8n/n8n-nodes-langchain.agent'`.
 * A full id stays as it is.
 */
export function resolveNodeType(type: string): string {
	if (typeof type !== 'string' || type === '') return type;
	if (type.startsWith(LANGCHAIN_ALIAS)) {
		return `${LANGCHAIN_PACKAGE}.${type.slice(LANGCHAIN_ALIAS.length)}`;
	}
	return type.includes('.') ? type : `${BASE_PACKAGE}.${type}`;
}

/** Shorten a full node id to the shortest type that `resolveNodeType` expands back. */
export function shortenNodeType(type: string): string {
	if (type.startsWith(`${BASE_PACKAGE}.`)) {
		const name = type.slice(BASE_PACKAGE.length + 1);
		return name.includes('.') || name === '' ? type : name;
	}
	if (type.startsWith(`${LANGCHAIN_PACKAGE}.`)) {
		return `${LANGCHAIN_ALIAS}${type.slice(LANGCHAIN_PACKAGE.length + 1)}`;
	}
	return type;
}

/** Let the host answer "what is the default version of this node type". */
export function setNodeVersionResolver(resolver: NodeVersionResolver | undefined): void {
	customResolver = resolver;
}

/** Register default versions by full node id. Later calls add to earlier ones. */
export function registerNodeVersions(versions: Record<string, number>): void {
	for (const [type, version] of Object.entries(versions)) {
		if (typeof version === 'number' && Number.isFinite(version)) {
			registeredVersions.set(type, version);
		}
	}
}

/** Remove every registered version and resolver. For tests. */
export function resetNodeVersions(): void {
	customResolver = undefined;
	registeredVersions.clear();
	scannedVersions.clear();
	scannedDirsKey = '';
}

/**
 * Turn a `v{digits}` name from the generated node definitions into a version.
 * The names drop the dot, so two digits are a major.minor pair (`v22` is 2.2).
 */
function versionFromSegment(segment: string): number | undefined {
	const match = /^v(\d+)$/.exec(segment);
	if (!match) return undefined;
	const digits = match[1];
	return digits.length === 2 ? Number(`${digits[0]}.${digits[1]}`) : Number(digits);
}

/** Tool variants (`gmailTool`) have no versions of their own. They follow the base node. */
function toolBaseName(name: string): string {
	return name.replace(/(?:HitlTool|Tool)$/, '');
}

/** The header line that the definition generator writes into the `index.ts` of a node. */
const DEFAULT_VERSION_HEADER = /^ \* Default version: (\d+(?:\.\d+)?)$/m;

/** The default version in the header of the generated `index.ts` of a node, or undefined. */
function readDefaultVersion(nodeDir: string): number | undefined {
	try {
		const content = readFileSync(path.join(nodeDir, 'index.ts'), 'utf-8');
		const match = DEFAULT_VERSION_HEADER.exec(content);
		return match ? Number(match[1]) : undefined;
	} catch {
		return undefined;
	}
}

/** The highest version that has a `v*` file or directory in the definitions of a node. */
function readHighestVersion(nodeDir: string): number | undefined {
	let highest: number | undefined;
	for (const entry of readdirSync(nodeDir)) {
		const version = versionFromSegment(entry.replace(/\.ts$/, ''));
		if (version !== undefined && (highest === undefined || version > highest)) {
			highest = version;
		}
	}
	return highest;
}

/**
 * The default version of a node type from its generated definitions: the version
 * that the `index.ts` header names. Definitions without that line give the
 * highest version.
 */
function scanDefinitionDirs(nodeType: string): number | undefined {
	const dirs = getSchemaBaseDirs();
	const dirsKey = dirs.join('\n');
	if (dirsKey !== scannedDirsKey) {
		scannedVersions.clear();
		scannedDirsKey = dirsKey;
	}
	if (scannedVersions.has(nodeType)) return scannedVersions.get(nodeType);

	const [pkg, ...rest] = nodeType.replace(/^@n8n\//, '').split('.');
	const nodeName = rest.join('.');
	let found: number | undefined;
	if (pkg && nodeName && !/[\\/\0]/.test(pkg + nodeName) && !nodeName.startsWith('.')) {
		const baseName = toolBaseName(nodeName);
		const candidates = dirs.flatMap((dir) =>
			[...new Set([nodeName, baseName])].map((name) => path.join(dir, 'nodes', pkg, name)),
		);
		for (const nodeDir of candidates) {
			if (!existsSync(nodeDir)) continue;
			found = readDefaultVersion(nodeDir) ?? readHighestVersion(nodeDir);
			if (found !== undefined) break;
		}
	}
	scannedVersions.set(nodeType, found);
	return found;
}

/**
 * Default version of a node type: from the host resolver, then from the
 * registered versions, then from the generated node definitions on disk.
 * A tool variant without a version of its own gets the version of its base node.
 *
 * The function keeps its name for its callers. The result is the default
 * version, which can be lower than the highest version.
 */
export function resolveLatestNodeVersion(nodeType: string): number | undefined {
	const fullType = resolveNodeType(nodeType);
	return (
		customResolver?.(fullType) ??
		registeredVersions.get(fullType) ??
		scanDefinitionDirs(fullType) ??
		registeredVersions.get(toolBaseName(fullType))
	);
}

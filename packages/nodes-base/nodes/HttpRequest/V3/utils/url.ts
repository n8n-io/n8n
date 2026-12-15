import type { INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

export function combineBaseUrlAndPath(node: INode, baseUrl: unknown, path: unknown): string {
	if (typeof baseUrl !== 'string') {
		const actualType = baseUrl === null ? 'null' : typeof baseUrl;
		throw new NodeOperationError(node, `Base URL parameter must be a string, got ${actualType}`);
	}

	const trimmedBase = baseUrl.trim();
	if (!trimmedBase) {
		throw new NodeOperationError(node, 'Base URL parameter cannot be empty');
	}

	let base: URL;
	try {
		base = new URL(trimmedBase);
	} catch {
		throw new NodeOperationError(
			node,
			`Invalid Base URL: ${trimmedBase}. URL must start with "http" or "https".`,
		);
	}

	if (base.protocol !== 'http:' && base.protocol !== 'https:') {
		throw new NodeOperationError(
			node,
			`Invalid Base URL: ${trimmedBase}. URL must start with "http" or "https".`,
		);
	}

	const trimmedPath = path === undefined || path === null ? '' : String(path).trim();
	if (!trimmedPath) {
		return trimmedBase;
	}

	let resolved: URL;
	try {
		if (trimmedPath.startsWith('?') || trimmedPath.startsWith('#')) {
			resolved = new URL(trimmedPath, base);
		} else {
			const joinedPath = `${base.pathname.replace(/\/+$/, '')}/${trimmedPath.replace(/^[/\\]+/, '')}`;
			resolved = new URL(joinedPath, base);
		}

		if (base.search && !trimmedPath.startsWith('#')) {
			const merged = new URLSearchParams(base.search);
			for (const [key, value] of resolved.searchParams) {
				merged.append(key, value);
			}
			resolved.search = merged.toString();
		}
	} catch {
		throw new NodeOperationError(node, `Invalid Path: ${trimmedPath}`);
	}

	if (resolved.origin !== base.origin) {
		throw new NodeOperationError(node, 'Path cannot change the Base URL origin');
	}

	const basePrefix = base.pathname.replace(/\/+$/, '');
	if (
		basePrefix &&
		resolved.pathname !== basePrefix &&
		!resolved.pathname.startsWith(`${basePrefix}/`)
	) {
		throw new NodeOperationError(node, 'Path cannot escape the Base URL path prefix');
	}

	return resolved.href;
}

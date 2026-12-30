import type { INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

const PARENT_SEGMENT = /(^|[/\\])\.\.([/\\]|$)/;

function validatePathSegments(node: INode, rawPath: string): void {
	// Only inspect the path portion, leaving query and hash untouched.
	let current = rawPath.split(/[?#]/, 1)[0];

	for (let pass = 0; pass < 3; pass++) {
		// WHATWG URL parsing strips tab, LF, and CR anywhere in a URL.
		current = current.replace(/[\t\n\r]/g, '');

		if (PARENT_SEGMENT.test(current)) {
			throw new NodeOperationError(
				node,
				`Invalid Path: ${rawPath}. Path cannot contain ".." segments.`,
			);
		}

		let decoded: string;
		try {
			decoded = decodeURIComponent(current);
		} catch {
			if (pass === 0 || /%[0-9a-f]{2}/i.test(current)) {
				throw new NodeOperationError(
					node,
					`Invalid Path: ${rawPath}. Path contains invalid percent-encoding.`,
				);
			}
			return;
		}

		if (decoded === current) return;
		current = decoded;
	}

	if (PARENT_SEGMENT.test(current.replace(/[\t\n\r]/g, ''))) {
		throw new NodeOperationError(
			node,
			`Invalid Path: ${rawPath}. Path cannot contain ".." segments.`,
		);
	}
}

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
			`Invalid Base URL: ${trimmedBase}. Enter a valid http:// or https:// URL.`,
		);
	}

	if (base.protocol !== 'http:' && base.protocol !== 'https:') {
		throw new NodeOperationError(
			node,
			`Invalid Base URL: ${trimmedBase}. URL must start with "http://" or "https://".`,
		);
	}

	const trimmedPath = path === undefined || path === null ? '' : String(path).trim();
	if (!trimmedPath) {
		return trimmedBase;
	}

	validatePathSegments(node, trimmedPath);

	let resolved: URL;
	try {
		if (trimmedPath.startsWith('?') || trimmedPath.startsWith('#')) {
			resolved = new URL(trimmedPath, base);
		} else {
			const joinedPath = `${base.pathname.replace(/\/+$/, '')}/${trimmedPath.replace(/^[/\\]+/, '')}`;
			resolved = new URL(joinedPath, base);
		}

		if (base.search && !trimmedPath.startsWith('#')) {
			const pathQuery = resolved.search.slice(1);
			resolved.search = pathQuery ? `${base.search}&${pathQuery}` : base.search;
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
		throw new NodeOperationError(
			node,
			`Invalid Path: ${trimmedPath}. Path must stay under the configured Base URL.`,
		);
	}

	return resolved.href;
}

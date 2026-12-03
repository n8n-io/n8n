import type { RegistryEntry } from './merge';
import {
	manifestSchema,
	overlaySchema,
	registryIndexSchema,
	type RegistryIndex,
	type RegistryIndexEntry,
} from './schema';
import { validateManifest } from './validate';

export type FetchFn = (
	url: string,
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface FetchedRegistry {
	index: RegistryIndex;
	entries: RegistryEntry[];
	/** Entries that failed to load. Other entries still load. */
	errors: Array<{ slug: string; message: string }>;
}

export class RegistryFetchError extends Error {}

/** Resolves a path relative to a registry endpoint URL. */
export function resolveRegistryUrl(endpointUrl: string, path: string): string {
	const base = endpointUrl.endsWith('/') ? endpointUrl : `${endpointUrl}/`;
	return new URL(path, base).toString();
}

export async function sha256Hex(text: string): Promise<string> {
	const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function formatZodIssues(issues: Array<{ path: Array<string | number>; message: string }>): string {
	return issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ');
}

/** Parses and checks one registry file. Throws with a readable message when it is not valid. */
export function parseRegistryEntry(
	kind: RegistryIndexEntry['kind'],
	value: unknown,
): RegistryEntry {
	if (kind === 'overlay') {
		const result = overlaySchema.safeParse(value);
		if (!result.success) throw new RegistryFetchError(formatZodIssues(result.error.issues));
		return { kind, data: result.data };
	}
	const result = manifestSchema.safeParse(value);
	if (!result.success) throw new RegistryFetchError(formatZodIssues(result.error.issues));
	const issues = validateManifest(result.data);
	if (issues.length > 0) throw new RegistryFetchError(issues.join('; '));
	return { kind, data: result.data };
}

async function fetchText(fetchFn: FetchFn, url: string): Promise<string> {
	const response = await fetchFn(url);
	if (!response.ok) throw new RegistryFetchError(`GET ${url} returned ${response.status}`);
	return await response.text();
}

async function fetchEntry(
	endpointUrl: string,
	item: RegistryIndexEntry,
	fetchFn: FetchFn,
): Promise<RegistryEntry> {
	const text = await fetchText(fetchFn, resolveRegistryUrl(endpointUrl, item.path));
	if ((await sha256Hex(text)) !== item.sha256) {
		throw new RegistryFetchError('The file hash does not match the index');
	}
	const entry = parseRegistryEntry(item.kind, JSON.parse(text));
	if (entry.data.slug !== item.slug) {
		throw new RegistryFetchError(
			`The file has slug "${entry.data.slug}", the index has "${item.slug}"`,
		);
	}
	return entry;
}

/** Fetches the index and every entry of a registry endpoint. */
export async function fetchRegistry(
	endpointUrl: string,
	fetchFn: FetchFn = fetch,
): Promise<FetchedRegistry> {
	const indexText = await fetchText(fetchFn, resolveRegistryUrl(endpointUrl, 'index.json'));
	const parsed = registryIndexSchema.safeParse(JSON.parse(indexText));
	if (!parsed.success) {
		throw new RegistryFetchError(`Invalid index.json: ${formatZodIssues(parsed.error.issues)}`);
	}

	const entries: RegistryEntry[] = [];
	const errors: FetchedRegistry['errors'] = [];
	const results = await Promise.allSettled(
		parsed.data.integrations.map(async (item) => await fetchEntry(endpointUrl, item, fetchFn)),
	);
	results.forEach((result, i) => {
		if (result.status === 'fulfilled') entries.push(result.value);
		else {
			const reason: unknown = result.reason;
			errors.push({
				slug: parsed.data.integrations[i].slug,
				message: reason instanceof Error ? reason.message : String(reason),
			});
		}
	});

	return { index: parsed.data, entries, errors };
}

import { readFile } from 'node:fs/promises';
import { join, normalize } from 'node:path';

import {
	type FetchFn,
	fetchRegistry,
	type MergeResult,
	mergeRegistryLayers,
	parseRegistryEntry,
	type RegistryEntry,
	type ResolvedIntegration,
	resolveRegistryUrl,
} from '@n8n/connectors-manifest';
import { n8nRegistryDir } from '@n8n/connectors-registry';
import { isRecord } from '@n8n/utils/is-record';

import type { Config } from '../config';
import type { RegistryEndpoint, Store } from '../db/store';
import { errorMessage } from '../errors';

export const BUILT_IN_ENDPOINT_ID = 'n8n';
export const BUILT_IN_REGISTRY_PATH = '/registry/n8n';

/** Reads the built-in registry from disk, so the server does not call itself over HTTP. */
const readBuiltInFile =
	(baseUrl: string): FetchFn =>
	async (url) => {
		const relative = url.startsWith(baseUrl) ? url.slice(baseUrl.length) : '';
		const file = normalize(join(n8nRegistryDir, relative));
		if (!relative || !file.startsWith(n8nRegistryDir)) {
			return { ok: false, status: 404, text: async () => '' };
		}
		try {
			const text = await readFile(file, 'utf8');
			return { ok: true, status: 200, text: async () => text };
		} catch {
			return { ok: false, status: 404, text: async () => '' };
		}
	};

function storedEntryKind(value: unknown): 'manifest' | 'overlay' | undefined {
	if (!isRecord(value)) return undefined;
	return value.kind === 'manifest' || value.kind === 'overlay' ? value.kind : undefined;
}

/** Owns the registry endpoints and the merged catalog. */
export class RegistryService {
	private merged: MergeResult = { integrations: [], hidden: [], errors: [] };

	constructor(
		private readonly store: Store,
		private readonly config: Config,
	) {}

	get builtInUrl(): string {
		return `${this.config.publicUrl}${BUILT_IN_REGISTRY_PATH}`;
	}

	/** Creates the built-in endpoint, or updates its URL when the public URL changed. */
	ensureBuiltIn() {
		const existing = this.store.findEndpoint(BUILT_IN_ENDPOINT_ID);
		if (!existing) {
			this.store.createEndpoint({
				id: BUILT_IN_ENDPOINT_ID,
				name: 'n8n',
				url: this.builtInUrl,
				priority: 0,
				builtIn: true,
			});
		} else if (existing.url !== this.builtInUrl) {
			this.store.updateEndpoint(BUILT_IN_ENDPOINT_ID, { url: this.builtInUrl });
		}
	}

	async refreshEndpoint(endpoint: RegistryEndpoint) {
		try {
			const fetchFn = endpoint.builtIn ? readBuiltInFile(`${endpoint.url}/`) : fetch;
			const result = await fetchRegistry(endpoint.url, fetchFn);
			this.store.saveEndpointFetch(endpoint.id, {
				ok: true,
				entries: result.entries,
				entryErrors: result.errors,
			});
		} catch (error) {
			this.store.saveEndpointFetch(endpoint.id, { ok: false, error: errorMessage(error) });
		}
	}

	async refreshAll() {
		await Promise.all(this.store.listEndpoints().map(async (e) => await this.refreshEndpoint(e)));
		this.rebuild();
	}

	async refreshOne(id: string) {
		const endpoint = this.store.findEndpoint(id);
		if (endpoint) await this.refreshEndpoint(endpoint);
		this.rebuild();
	}

	/** Merges the stored entries of all enabled endpoints into the catalog. */
	rebuild() {
		const layers = this.store
			.listEndpoints()
			.filter((endpoint) => endpoint.enabled)
			.map((endpoint) => {
				const entries: RegistryEntry[] = [];
				for (const stored of endpoint.entries) {
					const kind = storedEntryKind(stored);
					if (!kind || !isRecord(stored)) continue;
					try {
						entries.push(parseRegistryEntry(kind, stored.data));
					} catch {
						// The entry was valid when fetched. Skip it if a schema change made it invalid.
					}
				}
				return {
					endpointId: endpoint.id,
					endpointName: endpoint.name,
					priority: endpoint.priority,
					entries,
				};
			});
		this.merged = mergeRegistryLayers(layers);
	}

	getCatalog(): MergeResult {
		return this.merged;
	}

	getIntegration(slug: string): ResolvedIntegration | undefined {
		return this.merged.integrations.find((i) => i.manifest.slug === slug);
	}

	/** Resolves the icon URL of an integration relative to the endpoint that provided it. */
	iconUrl(integration: ResolvedIntegration): string | null {
		const icon = integration.manifest.icon;
		if (!icon) return null;
		if (/^https?:\/\//.test(icon)) return icon;
		const endpoint = this.store.findEndpoint(integration.source.endpointId);
		if (!endpoint) return null;
		const base = endpoint.builtIn ? BUILT_IN_REGISTRY_PATH : endpoint.url;
		return endpoint.builtIn ? `${base}/${icon}` : resolveRegistryUrl(base, icon);
	}
}

import type { IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { METADATA_CACHE_TTL } from '../constants';
import type { IServiceCatalogEntry, IServiceCatalogCacheEntry } from '../types';
import { connectionIdentity, getSapCredentialInfo } from './CredentialResolver';

type IContextType = IExecuteFunctions | ILoadOptionsFunctions;

/**
 * Service catalogs for the editor's service list, one entry per connection
 * and language, in process memory for METADATA_CACHE_TTL.
 *
 * Process memory and not workflow static data: n8n does not persist static
 * data written by load options calls, so a static data cache never served a
 * second dropdown request. In queue mode every worker has its own copy.
 */
const catalogs = new Map<string, IServiceCatalogCacheEntry>();

export class CacheManager {
	/**
	 * Key of the catalog of a connection: the shared connection identity and
	 * the language, because the catalog titles depend on the language.
	 */
	private static async getServiceCatalogKey(context: IContextType): Promise<string> {
		const info = await getSapCredentialInfo(context);
		return `${connectionIdentity(context, info)}|${info.credentials.sapLanguage ?? ''}`;
	}

	/** The cached catalog of this connection, or null when there is none or it expired */
	static async getServiceCatalog(context: IContextType): Promise<IServiceCatalogEntry[] | null> {
		const key = await this.getServiceCatalogKey(context);
		const cached = catalogs.get(key);
		if (!cached) return null;
		if (cached.expires <= Date.now()) {
			catalogs.delete(key);
			return null;
		}
		return cached.services;
	}

	static async setServiceCatalog(
		context: IContextType,
		services: IServiceCatalogEntry[],
	): Promise<void> {
		this.cleanupExpiredCache();
		catalogs.set(await this.getServiceCatalogKey(context), {
			services,
			expires: Date.now() + METADATA_CACHE_TTL,
		});
	}

	/** Drop the catalogs of this connection, in every language; other connections keep theirs */
	static async clearServiceCatalogs(context: IContextType): Promise<void> {
		const info = await getSapCredentialInfo(context);
		const prefix = `${connectionIdentity(context, info)}|`;
		for (const key of catalogs.keys()) {
			if (key.startsWith(prefix)) catalogs.delete(key);
		}
	}

	/** Drop every cached catalog of this process */
	static clearAllCache(): void {
		catalogs.clear();
	}

	/** Drop expired entries, so the map does not grow with one-off connections */
	static cleanupExpiredCache(): void {
		const now = Date.now();
		for (const [key, entry] of catalogs) {
			if (entry.expires <= now) catalogs.delete(key);
		}
	}
}

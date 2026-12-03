import type { CatalogDto, IntegrationDetailDto } from '@n8n/connectors-manifest';

import { catalogApi } from '@/api';

let catalog: Promise<CatalogDto> | undefined;
const details = new Map<string, Promise<IntegrationDetailDto>>();

async function getCatalog(force = false): Promise<CatalogDto> {
	if (!catalog || force) {
		const request = catalogApi.list();
		catalog = request;
		request.catch(() => {
			if (catalog === request) catalog = undefined;
		});
	}
	return await catalog;
}

async function getIntegration(slug: string, force = false): Promise<IntegrationDetailDto> {
	let detail = details.get(slug);
	if (!detail || force) {
		const request = catalogApi.get(slug);
		detail = request;
		details.set(slug, request);
		request.catch(() => {
			if (details.get(slug) === request) details.delete(slug);
		});
	}
	return await detail;
}

function invalidate() {
	catalog = undefined;
	details.clear();
}

/** Caches the catalog for the session. Call `invalidate()` after the registries change. */
export function useCatalog() {
	return { getCatalog, getIntegration, invalidate };
}

import type { EndpointGroupLoader } from '../types';

export const dataTableEndpoints: EndpointGroupLoader = async () => {
	await import('@n8n/backend-module-data-table/module');
};

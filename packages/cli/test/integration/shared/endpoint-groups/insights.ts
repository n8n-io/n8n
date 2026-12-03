import type { EndpointGroupLoader } from '../types';

export const insightsEndpoints: EndpointGroupLoader = async () => {
	await import('@n8n/backend-module-insights/module');
};

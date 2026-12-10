import type { EndpointGroupLoader } from '../types';

export const executionLimitsEndpoints: EndpointGroupLoader = async () => {
	await import('@n8n/backend-module-execution-limits/module');
};

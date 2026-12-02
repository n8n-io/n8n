import type { EndpointGroupLoader } from '../types';

export const workflowsEndpoints: EndpointGroupLoader = async () => {
	await import('@/workflows/workflows.controller.js');
};

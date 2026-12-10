import type { EndpointGroupLoader } from '../types';

export const activeWorkflowsEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/active-workflows.controller.js');
};

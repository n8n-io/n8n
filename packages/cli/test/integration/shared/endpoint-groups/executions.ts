import type { EndpointGroupLoader } from '../types';

export const executionsEndpoints: EndpointGroupLoader = async () => {
	await import('@/executions/executions.controller.js');
};

import type { EndpointGroupLoader } from '../types';

export const dynamicNodeParametersEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/dynamic-node-parameters.controller.js');
};

import type { EndpointGroupLoader } from '../types';

export const variablesEndpoints: EndpointGroupLoader = async () => {
	await import('@/environments.ee/variables/variables.controller.ee.js');
};

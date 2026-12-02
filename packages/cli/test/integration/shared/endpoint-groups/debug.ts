import type { EndpointGroupLoader } from '../types';

export const debugEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/debug.controller.js');
};

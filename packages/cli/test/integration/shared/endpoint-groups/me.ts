import type { EndpointGroupLoader } from '../types';

export const meEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/me.controller.js');
};

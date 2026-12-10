import type { EndpointGroupLoader } from '../types';

export const authEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/auth.controller.js');
};

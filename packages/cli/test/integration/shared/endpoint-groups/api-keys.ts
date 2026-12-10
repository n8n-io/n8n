import type { EndpointGroupLoader } from '../types';

export const apiKeysEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/api-keys.controller.js');
};

import type { EndpointGroupLoader } from '../types';

export const ownerEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/owner.controller.js');
};

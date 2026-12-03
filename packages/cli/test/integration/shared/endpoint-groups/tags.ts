import type { EndpointGroupLoader } from '../types';

export const tagsEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/tags.controller.js');
};

import type { EndpointGroupLoader } from '../types';

export const aiEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/ai.controller.js');
};

import type { EndpointGroupLoader } from '../types';

export const projectEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/project.controller.js');
};

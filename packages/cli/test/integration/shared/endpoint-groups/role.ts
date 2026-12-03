import type { EndpointGroupLoader } from '../types';

export const roleEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/role.controller.js');
};

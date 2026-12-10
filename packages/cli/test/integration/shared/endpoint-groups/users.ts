import type { EndpointGroupLoader } from '../types';

export const usersEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/users.controller.js');
};

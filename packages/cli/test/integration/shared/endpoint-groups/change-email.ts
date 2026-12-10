import type { EndpointGroupLoader } from '../types';

export const changeEmailEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/change-email.controller.js');
};

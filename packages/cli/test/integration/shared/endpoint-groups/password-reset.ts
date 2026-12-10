import type { EndpointGroupLoader } from '../types';

export const passwordResetEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/password-reset.controller.js');
};

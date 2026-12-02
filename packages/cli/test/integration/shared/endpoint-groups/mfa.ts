import type { EndpointGroupLoader } from '../types';

export const mfaEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/mfa.controller.js');
};

import type { EndpointGroupLoader } from '../types';

export const jwksEndpoints: EndpointGroupLoader = async () => {
	await import('@/jwks/jwks.controller.js');
};

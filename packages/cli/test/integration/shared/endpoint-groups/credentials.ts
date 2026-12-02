import type { EndpointGroupLoader } from '../types';

export const credentialsEndpoints: EndpointGroupLoader = async () => {
	await import('@/credentials/credentials.controller.js');
};

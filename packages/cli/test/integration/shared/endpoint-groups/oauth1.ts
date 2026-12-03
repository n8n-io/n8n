import type { EndpointGroupLoader } from '../types';

export const oauth1Endpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/oauth/oauth1-credential.controller.js');
};

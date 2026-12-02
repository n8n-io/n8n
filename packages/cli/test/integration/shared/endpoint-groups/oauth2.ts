import type { EndpointGroupLoader } from '../types';

export const oauth2Endpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/oauth/oauth2-credential.controller.js');
};

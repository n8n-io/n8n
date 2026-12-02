import type { EndpointGroupLoader } from '../types';

export const oauthServerEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/oauth-server/oauth-server.module.js');
};

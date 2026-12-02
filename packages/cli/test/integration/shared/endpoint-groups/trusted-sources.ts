import type { EndpointGroupLoader } from '../types';

export const trustedSourcesEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/inbound-auth-core/trusted-source.controller.js');
};

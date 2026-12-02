import type { EndpointGroupLoader } from '../types';

export const communityPackagesEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/community-packages/community-packages.controller.js');
};

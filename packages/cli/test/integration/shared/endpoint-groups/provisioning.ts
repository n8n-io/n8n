import type { EndpointGroupLoader } from '../types';

export const provisioningEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/provisioning.ee/provisioning.controller.ee.js');
};

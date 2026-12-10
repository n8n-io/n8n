import type { EndpointGroupLoader } from '../types';

export const licenseEndpoints: EndpointGroupLoader = async () => {
	await import('@/license/license.controller.js');
};

import type { EndpointGroupLoader } from '../types';

export const sourceControlEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/source-control.ee/source-control.controller.ee.js');
};

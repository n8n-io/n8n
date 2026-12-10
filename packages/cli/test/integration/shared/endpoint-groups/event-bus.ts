import type { EndpointGroupLoader } from '../types';

export const eventBusEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/log-streaming.ee/log-streaming.controller.js');
};

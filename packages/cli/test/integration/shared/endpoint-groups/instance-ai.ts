import type { EndpointGroupLoader } from '../types';

export const instanceAiEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/instance-ai/instance-ai.controller.js');
};

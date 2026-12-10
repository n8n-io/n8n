import type { EndpointGroupLoader } from '../types';

export const testWebhooksEndpoints: EndpointGroupLoader = async () => {
	await import('@/webhooks/test-webhooks.controller.js');
};

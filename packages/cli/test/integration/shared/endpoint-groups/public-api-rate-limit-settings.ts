import type { EndpointGroupLoader } from '../types';

export const publicApiRateLimitSettingsEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/public-api-rate-limit-settings.controller.js');
};

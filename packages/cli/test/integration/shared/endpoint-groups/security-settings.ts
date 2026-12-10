import type { EndpointGroupLoader } from '../types';

export const securitySettingsEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/security-settings.controller.js');
};

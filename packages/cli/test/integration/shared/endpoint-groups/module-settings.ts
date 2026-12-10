import type { EndpointGroupLoader } from '../types';

export const moduleSettingsEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/module-settings.controller.js');
};

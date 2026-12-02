import type { EndpointGroupLoader } from '../types';

export const aiPreferencesEndpoints: EndpointGroupLoader = async () => {
	await import('@/controllers/ai-preference.controller.js');
	await import('@/controllers/ai-preference-settings.controller.js');
};

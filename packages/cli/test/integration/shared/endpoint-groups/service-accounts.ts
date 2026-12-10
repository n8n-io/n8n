import type { EndpointGroupLoader } from '../types';

export const serviceAccountsEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/service-accounts/service-accounts.controller.js');
};

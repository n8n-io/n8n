import type { EndpointGroupLoader } from '../types';

export const externalSecretsEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/external-secrets.ee/external-secrets.module.js');
};

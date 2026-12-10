import type { EndpointGroupLoader } from '../types';

export const typeAvailabilityPoliciesEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/type-availability-policies/type-availability-policies.module.js');
};

import type { EndpointGroupLoader } from '../types';

export const roleMappingRuleEndpoints: EndpointGroupLoader = async () => {
	await import('@/modules/provisioning.ee/role-mapping-rule.controller.ee.js');
};

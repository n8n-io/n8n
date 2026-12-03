import { Container } from '@n8n/di';
import type { EndpointGroupLoader } from '../types';

export const ldapEndpoints: EndpointGroupLoader = async ({ testServer }) => {
	const { LdapService } = await import('@/modules/ldap.ee/ldap.service.ee.js');
	await import('@/modules/ldap.ee/ldap.controller.ee.js');
	testServer.license.enable('feat:ldap');
	await Container.get(LdapService).init();
};

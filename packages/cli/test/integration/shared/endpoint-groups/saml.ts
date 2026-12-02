import { Container } from '@n8n/di';
import type { EndpointGroupLoader } from '../types';

export const samlEndpoints: EndpointGroupLoader = async () => {
	const { SamlService } = await import('@/modules/sso-saml/saml.service.ee.js');
	await Container.get(SamlService).init();
	await import('@/modules/sso-saml/saml.controller.ee.js');
	const { setSamlLoginEnabled } = await import('@/modules/sso-saml/saml-helpers.js');
	await setSamlLoginEnabled(true);
};

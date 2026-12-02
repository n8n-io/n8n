import { Container } from '@n8n/di';
import type { EndpointGroupLoader } from '../types';

export const oidcEndpoints: EndpointGroupLoader = async () => {
	const { OidcService } = await import('@/modules/sso-oidc/oidc.service.ee.js');
	await Container.get(OidcService).init();
	await import('@/modules/sso-oidc/oidc.controller.ee.js');
};

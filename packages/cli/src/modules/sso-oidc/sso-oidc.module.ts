import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';

@BackendModule({ name: 'sso-oidc', licenseFlag: 'feat:oidc', instanceTypes: ['main'] })
export class OidcModule implements ModuleInterface {
	async init() {
		await import('./oidc.controller.ee.js');

		const { OidcService } = await import('./oidc.service.ee.js');
		await Container.get(OidcService).init();

		// Prototype (workstream D): lets a trigger map an IdP access token with the OIDC login rules.
		const { registerOidcLoginIdentity } = await import(
			'@/modules/inbound-auth-core/identity/register-oidc-login-identity.js'
		);
		registerOidcLoginIdentity();

		// Prototype: a deleted trusted source that held the OIDC login clears these settings.
		const { registerSsoLoginRemover } = await import(
			'@/modules/inbound-auth-core/identity/register-sso-login-remover.js'
		);
		const { getCurrentAuthenticationMethod } = await import('@/sso.ee/sso-helpers.js');
		registerSsoLoginRemover('oidc', {
			isActiveLogin: () => getCurrentAuthenticationMethod() === 'oidc',
			clearSettings: async () => await Container.get(OidcService).clearSettings(),
		});
	}
}

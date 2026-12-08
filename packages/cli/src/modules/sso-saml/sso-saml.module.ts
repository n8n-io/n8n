import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';

@BackendModule({ name: 'sso-saml', licenseFlag: 'feat:saml', instanceTypes: ['main'] })
export class SamlModule implements ModuleInterface {
	async init() {
		await import('./saml.controller.ee.js');

		const { SamlService } = await import('./saml.service.ee.js');
		await Container.get(SamlService).init();

		// Prototype: a deleted trusted source that held the SAML login clears these settings.
		const { registerSsoLoginRemover } = await import(
			'@/modules/inbound-auth-core/identity/register-sso-login-remover.js'
		);
		const { getCurrentAuthenticationMethod } = await import('@/sso.ee/sso-helpers.js');
		registerSsoLoginRemover('saml', {
			isActiveLogin: () => getCurrentAuthenticationMethod() === 'saml',
			clearSettings: async () => await Container.get(SamlService).clearSettings(),
		});
	}
}

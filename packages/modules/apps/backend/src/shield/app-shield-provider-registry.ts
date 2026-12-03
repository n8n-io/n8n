import { Service } from '@n8n/di';

import type { AppShieldProvider } from './app-shield-provider';
import { AppShieldWebhookProvider } from './providers/app-shield-webhook.provider';

/** The security checks that an admin can turn on with `N8N_APPS_SHIELD_PROVIDERS`. */
@Service()
export class AppShieldProviderRegistry {
	private readonly providers = new Map<string, AppShieldProvider>();

	constructor(webhook: AppShieldWebhookProvider) {
		this.register(webhook);
	}

	register(provider: AppShieldProvider) {
		this.providers.set(provider.name, provider);
	}

	get(name: string): AppShieldProvider | undefined {
		return this.providers.get(name);
	}
}

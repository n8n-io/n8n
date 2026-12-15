import type { CredentialProvider } from '@n8n/agents';

/** The usage key of the web search credential. The connection of the config uses the same key. */
export const WEB_SEARCH_USAGE_KEY = 'config.webSearch';

interface UsageBoundProvider extends CredentialProvider {
	forUsage(usageKey: string): CredentialProvider;
}

function canBindUsage(provider: CredentialProvider): provider is UsageBoundProvider {
	return 'forUsage' in provider && typeof provider.forUsage === 'function';
}

/**
 * The provider for one config entry, when the provider can bind one. A run
 * that acts as the agent's account then resolves only the credentials given
 * for that entry.
 */
export function forCredentialUsage(
	provider: CredentialProvider,
	usageKey: string,
): CredentialProvider {
	return canBindUsage(provider) ? provider.forUsage(usageKey) : provider;
}

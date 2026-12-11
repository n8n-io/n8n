import { isAzureEntraCredential, type AzureOpenAiAuthFields } from '@n8n/agents';
import { SsrfProtectionService } from '@n8n/backend-network';
import { SsrfProtectionConfig } from '@n8n/config';
import { Container } from '@n8n/di';

/** Entra ID token mints for Azure OpenAI must follow the instance's outbound policy. */
export function entraSsrfBridge(credential: AzureOpenAiAuthFields) {
	if (!isAzureEntraCredential(credential)) return {};
	if (!Container.get(SsrfProtectionConfig).enabled) return {};
	return { ssrfBridge: Container.get(SsrfProtectionService) };
}

/**
 * The config change that "Apply to draft" makes on the Improve tab. It sets the model as the model
 * picker of the Build tab does: the model, and the settings that depend on what the new model
 * supports.
 */
import type { AgentCatalogModel } from '@n8n/api-types';

import { resolveModelCapabilities } from '@/features/agents/provider-capabilities';
import type { AgentJsonConfig } from '@/features/agents/types';
import { sanitizeModelId } from '@/features/agents/utils/model-string';
import { normalizeWebSearchForModelChange } from '@/features/agents/utils/nativeWebSearch';
import { normalizePromptCachingForModelChange } from '@/features/agents/utils/promptCaching';
import { normalizeReasoningForModelChange } from '@/features/agents/utils/reasoning';

/**
 * A comparison names a model as `provider/model@credentialId`. A model without a credential keeps
 * the credential of the agent when the provider stays the same. Returns `null` when the key has
 * no provider.
 */
export function modelChangeFor(
	modelKey: string,
	config: AgentJsonConfig | null,
	reasoningOf: (provider: string, model: string) => AgentCatalogModel['reasoning'],
): Partial<AgentJsonConfig> | null {
	const at = modelKey.lastIndexOf('@');
	const slash = modelKey.indexOf('/');
	if (slash < 0) return null;
	const provider = modelKey.slice(0, slash);
	const modelName = sanitizeModelId(provider, modelKey.slice(slash + 1, at < 0 ? undefined : at));
	const model = `${provider}/${modelName}`;
	const sameProvider = config?.model?.startsWith(`${provider}/`) ?? false;
	const credential =
		at < 0 ? (sameProvider ? config?.credential : undefined) : modelKey.slice(at + 1);
	const capabilities = resolveModelCapabilities(model);
	const webSearchChanges = normalizeWebSearchForModelChange(config, capabilities.webSearch);
	const webSearchConfig = 'config' in webSearchChanges ? webSearchChanges.config : config?.config;
	const promptCachingChanges = normalizePromptCachingForModelChange(
		webSearchConfig,
		capabilities.promptCaching,
	);
	const normalizedConfig =
		'config' in promptCachingChanges ? promptCachingChanges.config : webSearchConfig;
	const reasoningChanges = normalizeReasoningForModelChange(
		normalizedConfig,
		reasoningOf(provider, modelName),
	);
	return {
		model,
		credential,
		...webSearchChanges,
		...promptCachingChanges,
		...reasoningChanges,
	};
}

/** The parts of the config that "Apply to draft" can change, so Undo can put them back. */
export function undoChangeFor(config: AgentJsonConfig | null): Partial<AgentJsonConfig> {
	return {
		model: config?.model,
		credential: config?.credential,
		config: config?.config,
		providerTools: config?.providerTools,
	};
}

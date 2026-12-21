/**
 * The config change that "Apply to draft" makes on the Improve tab. It sets the model as the model
 * picker of the Build tab does: the model, and the settings that depend on what the new model
 * supports.
 */
import type { AgentCatalogModel } from '@n8n/api-types';
import isEqual from 'lodash/isEqual';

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

/** One field that "Apply to draft" changed: its value before, and the value that Apply set. */
export interface AppliedField {
	key: keyof AgentJsonConfig;
	before: unknown;
	after: unknown;
}

/**
 * The fields that a change sets to a new value, with their values before. A field that the change
 * sets to the value it already has is not part of it, so Undo does not touch it.
 */
export function appliedFieldsFor(
	config: AgentJsonConfig | null,
	change: Partial<AgentJsonConfig>,
): AppliedField[] {
	return (Object.entries(change) as Array<[keyof AgentJsonConfig, unknown]>)
		.filter(([key, after]) => !isEqual(config?.[key], after))
		.map(([key, after]) => ({ key, before: config?.[key], after }));
}

/**
 * The draft still has every value that Apply set. When the user changed one of them since, Undo
 * would overwrite that edit, so it does not show.
 */
export function isStillApplied(config: AgentJsonConfig | null, fields: AppliedField[]): boolean {
	return fields.every((field) => isEqual(config?.[field.key], field.after));
}

/** The change that puts back only the fields that Apply changed. */
export function undoChangeFor(fields: AppliedField[]): Partial<AgentJsonConfig> {
	return Object.fromEntries(
		fields.map((field) => [field.key, field.before]),
	) as Partial<AgentJsonConfig>;
}

import { AZURE_FOUNDRY_ANTHROPIC_PREFIX, splitModelId } from '@n8n/ai-utilities/agent-config';
import type { AzureOpenAiModelConfig, ModelConfig } from '@n8n/instance-ai';

/**
 * The id of a Foundry deployment. A name that starts with `claude-` is read as a Claude model
 * id: the deployment runs on the Anthropic API, and it gets the catalog id of that model, so
 * the runtime knows its limits and turns thinking on. Any other Claude deployment needs the
 * `anthropic/` prefix, and runs without thinking.
 */
export function azureFoundryModelId(
	deployment: string,
): Pick<AzureOpenAiModelConfig, 'id' | 'catalogModelId'> {
	const name = deployment.startsWith(AZURE_FOUNDRY_ANTHROPIC_PREFIX)
		? deployment.slice(AZURE_FOUNDRY_ANTHROPIC_PREFIX.length)
		: deployment;
	if (!name.startsWith('claude-')) return { id: `azure-openai/${deployment}` };
	return {
		id: `azure-openai/${AZURE_FOUNDRY_ANTHROPIC_PREFIX}${name}`,
		catalogModelId: `azure-openai/${name}`,
	};
}

/**
 * Replaces the model name in a `provider/model` config and keeps the provider
 * and credentials. An id without a provider gets `custom/`. Returns `undefined`
 * for a pre-built language model, which has no id to replace.
 *
 * With `dropMainProviderPrefix`, the name is read like `N8N_INSTANCE_AI_MODEL`
 * (see `modelNameForProvider`).
 */
export function withModelName(
	config: ModelConfig,
	modelName: string,
	{ dropMainProviderPrefix = false }: { dropMainProviderPrefix?: boolean } = {},
): ModelConfig | undefined {
	const nameFor = (provider: string) =>
		dropMainProviderPrefix ? modelNameForProvider(modelName, provider) : modelName;
	if (typeof config === 'string') {
		const provider = splitModelId(config).provider || 'custom';
		return `${provider}/${nameFor(provider)}`;
	}
	if (!('kind' in config)) return undefined;
	switch (config.kind) {
		case 'vertex-anthropic':
			return { ...config, id: `google-vertex-anthropic/${nameFor('google-vertex-anthropic')}` };
		case 'google-vertex':
			return { ...config, id: `google-vertex/${nameFor('google-vertex')}` };
		case 'aws-bedrock':
			return { ...config, id: `aws-bedrock/${nameFor('aws-bedrock')}` };
		case 'azure-openai': {
			const { catalogModelId: _servedModel, ...connection } = config;
			return { ...connection, ...azureFoundryModelId(nameFor('azure-openai')) };
		}
		case 'endpoint': {
			const provider = splitModelId(config.id).provider || 'custom';
			return { ...config, id: `${provider}/${nameFor(provider)}` };
		}
	}
}

/**
 * Reads a model value like `N8N_INSTANCE_AI_MODEL`: a `provider/` prefix that
 * matches the main model's provider is dropped. Any other value is the provider's
 * own model name, for example `anthropic/claude-haiku-4.5` on OpenRouter.
 */
export function modelNameForProvider(value: string, mainProvider: string): string {
	const { provider, model } = splitModelId(value);
	return provider && provider === mainProvider ? model : value;
}

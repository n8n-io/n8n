import { AZURE_FOUNDRY_ANTHROPIC_PREFIX, splitModelId } from '@n8n/ai-utilities/agent-config';
import type { InstanceAiModelApiFormat } from '@n8n/api-types';
import type { AzureOpenAiModelConfig, ModelConfig } from '@n8n/instance-ai';

/** The start of an OpenAI model name. The open-weight `gpt-oss` models have no Responses API. */
const OPENAI_MODEL_NAME = /^(?:gpt-(?!oss)|o\d|codex)/i;

/**
 * How n8n calls a Foundry deployment. n8n does not look up the model of a deployment, so the
 * name decides.
 *
 * A name that starts with `claude-` is read as a Claude model id: the deployment runs on the
 * Anthropic API, and it gets the catalog id of that model, so the runtime knows its limits and
 * turns thinking on. Any other Claude deployment needs the `anthropic/` prefix, and runs
 * without thinking.
 *
 * Every Foundry model has Chat Completions, so it is the default. A name that starts like an
 * OpenAI model runs on the Responses API, because the Assistant runs OpenAI models there.
 * `apiFormat` replaces this choice.
 */
export function azureFoundryDeployment(
	deployment: string,
	apiFormat?: InstanceAiModelApiFormat,
): Pick<AzureOpenAiModelConfig, 'id' | 'catalogModelId' | 'apiStyle'> {
	const name = deployment.startsWith(AZURE_FOUNDRY_ANTHROPIC_PREFIX)
		? deployment.slice(AZURE_FOUNDRY_ANTHROPIC_PREFIX.length)
		: deployment;
	// A deployment name is free text, so its case does not count. The request keeps the name as typed.
	const modelName = name.toLowerCase();
	if (modelName.startsWith('claude-')) {
		return {
			id: `azure-openai/${AZURE_FOUNDRY_ANTHROPIC_PREFIX}${name}`,
			catalogModelId: `azure-openai/${modelName}`,
		};
	}
	const usesResponses =
		apiFormat === 'responses' || (apiFormat !== 'chat' && OPENAI_MODEL_NAME.test(deployment));
	return {
		id: `azure-openai/${deployment}`,
		...(usesResponses ? { apiStyle: 'responses' } : {}),
	};
}

/**
 * Replaces the model name in a `provider/model` config and keeps the provider
 * and credentials. An id without a provider gets `custom/`. Returns `undefined`
 * for a pre-built language model, which has no id to replace.
 *
 * With `dropMainProviderPrefix`, the name is read like `N8N_INSTANCE_AI_MODEL`
 * (see `modelNameForProvider`).
 *
 * `apiFormat` is the API format that the admin pinned for a Foundry deployment. Pass it for
 * a main model only: a helper model on another deployment follows its own name.
 */
export function withModelName(
	config: ModelConfig,
	modelName: string,
	{
		dropMainProviderPrefix = false,
		apiFormat,
	}: { dropMainProviderPrefix?: boolean; apiFormat?: InstanceAiModelApiFormat } = {},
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
			const { catalogModelId: _servedModel, apiStyle: _apiStyle, ...connection } = config;
			return { ...connection, ...azureFoundryDeployment(nameFor('azure-openai'), apiFormat) };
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

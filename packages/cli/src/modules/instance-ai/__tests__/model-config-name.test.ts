import type { ModelConfig } from '@n8n/instance-ai';

import { azureFoundryDeployment, modelNameForProvider, withModelName } from '../model-config-name';

describe('withModelName', () => {
	it.each<[ModelConfig, string, ModelConfig]>([
		['anthropic/claude-opus-5-5', 'claude-haiku-4-5', 'anthropic/claude-haiku-4-5'],
		['claude-opus-5-5', 'claude-haiku-4-5', 'custom/claude-haiku-4-5'],
		[
			{
				kind: 'endpoint',
				id: 'anthropic/claude-opus-5-5',
				url: 'https://anthropic.example',
				apiKey: 'main-key',
			},
			'claude-haiku-4-5',
			{
				kind: 'endpoint',
				id: 'anthropic/claude-haiku-4-5',
				url: 'https://anthropic.example',
				apiKey: 'main-key',
			},
		],
		[
			{
				kind: 'vertex-anthropic',
				id: 'google-vertex-anthropic/claude-opus-5-5',
				project: 'acme',
				location: 'us-east5',
			},
			'claude-haiku-4-5',
			{
				kind: 'vertex-anthropic',
				id: 'google-vertex-anthropic/claude-haiku-4-5',
				project: 'acme',
				location: 'us-east5',
			},
		],
		[
			{
				kind: 'google-vertex',
				id: 'google-vertex/gemini-4-neon',
				project: 'acme',
				location: 'global',
				clientEmail: 'svc@acme.iam.gserviceaccount.com',
				privateKey: 'key',
			},
			'gemini-3.8-flash',
			{
				kind: 'google-vertex',
				id: 'google-vertex/gemini-3.8-flash',
				project: 'acme',
				location: 'global',
				clientEmail: 'svc@acme.iam.gserviceaccount.com',
				privateKey: 'key',
			},
		],
	])('keeps the provider and credentials of %j', (config, modelName, expected) => {
		expect(withModelName(config, modelName)).toEqual(expected);
	});

	it('keeps the sign-in and the endpoint of a Bedrock config', () => {
		const config: ModelConfig = {
			kind: 'aws-bedrock',
			id: 'aws-bedrock/us.anthropic.claude-opus-4-8',
			region: 'us-east-1',
			credentialProvider: async () => ({ accessKeyId: 'ASIA', secretAccessKey: 'secret' }),
			baseURL: 'https://vpce-1.bedrock-runtime.us-east-1.vpce.amazonaws.com',
		};

		expect(withModelName(config, 'us.anthropic.claude-haiku-4-5')).toEqual({
			...config,
			id: 'aws-bedrock/us.anthropic.claude-haiku-4-5',
		});
	});

	it('keeps the sign-in of a Foundry config and reads the model and its API from the new name', () => {
		const connection = {
			kind: 'azure-openai',
			endpointType: 'foundry',
			baseURL: 'https://acme.services.ai.azure.com/openai/v1',
			apiKey: 'az-key',
		} as const;
		const config: ModelConfig = {
			...connection,
			id: 'azure-openai/anthropic/claude-opus-5-5',
			catalogModelId: 'azure-openai/claude-opus-5-5',
		};

		expect(
			withModelName(config, 'anthropic/claude-haiku-5-5', { dropMainProviderPrefix: true }),
		).toEqual({
			...connection,
			id: 'azure-openai/anthropic/claude-haiku-5-5',
			catalogModelId: 'azure-openai/claude-haiku-5-5',
		});
		expect(
			withModelName(config, 'azure-openai/gpt-6-luna', { dropMainProviderPrefix: true }),
		).toEqual({ ...connection, id: 'azure-openai/gpt-6-luna', apiStyle: 'responses' });
		expect(withModelName(config, 'prod-gpt', { apiFormat: 'responses' })).toEqual({
			...connection,
			id: 'azure-openai/prod-gpt',
			apiStyle: 'responses',
		});
		// The API of the old deployment does not stay
		expect(
			withModelName(
				{ ...connection, id: 'azure-openai/gpt-6-luna', apiStyle: 'responses' },
				'glm-5',
			),
		).toEqual({ ...connection, id: 'azure-openai/glm-5' });
	});

	describe('azureFoundryDeployment', () => {
		const claude = {
			id: 'azure-openai/anthropic/claude-opus-5-5',
			catalogModelId: 'azure-openai/claude-opus-5-5',
		};
		const responses = { apiStyle: 'responses' };

		it.each([
			// A Claude model id runs on the Anthropic API, with or without the prefix
			['claude-opus-5-5', undefined, claude],
			['anthropic/claude-opus-5-5', undefined, claude],
			['claude-opus-5-5', 'responses', claude],
			['anthropic/opus-prod', undefined, { id: 'azure-openai/anthropic/opus-prod' }],
			// The case of the name does not change the route, and the request keeps the name as typed
			['Claude-Opus-5-5', undefined, { ...claude, id: 'azure-openai/anthropic/Claude-Opus-5-5' }],
			['GPT-6-Luna', undefined, { id: 'azure-openai/GPT-6-Luna', ...responses }],
			['GPT-OSS-120b', undefined, { id: 'azure-openai/GPT-OSS-120b' }],
			// An OpenAI model name runs on the Responses API
			['gpt-6-luna', undefined, { id: 'azure-openai/gpt-6-luna', ...responses }],
			['gpt-6-luna', 'auto', { id: 'azure-openai/gpt-6-luna', ...responses }],
			['o4-mini', undefined, { id: 'azure-openai/o4-mini', ...responses }],
			['codex-mini', undefined, { id: 'azure-openai/codex-mini', ...responses }],
			// Any other name runs on Chat Completions
			['glm-5', undefined, { id: 'azure-openai/glm-5' }],
			['gpt-oss-120b', undefined, { id: 'azure-openai/gpt-oss-120b' }],
			['prod-gpt', undefined, { id: 'azure-openai/prod-gpt' }],
			// A pinned API format wins over the name
			['prod-gpt', 'responses', { id: 'azure-openai/prod-gpt', ...responses }],
			['gpt-6-luna', 'chat', { id: 'azure-openai/gpt-6-luna' }],
		] as const)('reads %s with the API format %s', (deployment, apiFormat, expected) => {
			expect(azureFoundryDeployment(deployment, apiFormat)).toEqual(expected);
		});
	});

	it('drops matching google-vertex/ prefix with dropMainProviderPrefix', () => {
		const config: ModelConfig = {
			kind: 'google-vertex',
			id: 'google-vertex/gemini-4-neon',
			project: 'acme',
			location: 'global',
			clientEmail: 'svc@acme.iam.gserviceaccount.com',
			privateKey: 'key',
		};

		expect(
			withModelName(config, 'google-vertex/gemini-3.8-flash', { dropMainProviderPrefix: true }),
		).toEqual({
			...config,
			id: 'google-vertex/gemini-3.8-flash',
		});
	});

	it('keeps a matching provider prefix by default', () => {
		expect(withModelName('openrouter/openai/gpt-5', 'openrouter/auto')).toBe(
			'openrouter/openrouter/auto',
		);
	});

	it.each([
		['anthropic/claude-opus-5-5', 'anthropic/claude-haiku-5-5', 'anthropic/claude-haiku-5-5'],
		['anthropic/claude-opus-5-5', 'claude-haiku-5-5', 'anthropic/claude-haiku-5-5'],
		[
			'openrouter/anthropic/claude-opus-5.5',
			'openrouter/anthropic/claude-haiku-5.5',
			'openrouter/anthropic/claude-haiku-5.5',
		],
		[
			'openrouter/anthropic/claude-opus-5.5',
			'anthropic/claude-haiku-5.5',
			'openrouter/anthropic/claude-haiku-5.5',
		],
		['custom/qwen3-coder', 'custom/qwen3-small', 'custom/qwen3-small'],
	])(
		'reads the name like the main model env with dropMainProviderPrefix: main %s with %s uses %s',
		(mainId, modelName, expectedId) => {
			const config: ModelConfig = {
				kind: 'endpoint',
				id: mainId as `${string}/${string}`,
				url: 'https://provider.example',
				apiKey: 'main-key',
			};

			expect(withModelName(config, modelName, { dropMainProviderPrefix: true })).toEqual({
				...config,
				id: expectedId,
			});
		},
	);

	it('returns undefined for a pre-built language model', () => {
		const prebuilt = { provider: 'anthropic.messages', modelId: 'claude-opus-5-5' } as never;

		expect(withModelName(prebuilt, 'claude-haiku-4-5')).toBeUndefined();
	});
});

describe('modelNameForProvider', () => {
	it('drops only a prefix that matches the main provider', () => {
		expect(modelNameForProvider('anthropic/claude-haiku-5-5', 'anthropic')).toBe(
			'claude-haiku-5-5',
		);
		expect(modelNameForProvider('anthropic/claude-haiku-5.5', 'openrouter')).toBe(
			'anthropic/claude-haiku-5.5',
		);
		expect(modelNameForProvider('claude-haiku-5-5', 'anthropic')).toBe('claude-haiku-5-5');
	});
});

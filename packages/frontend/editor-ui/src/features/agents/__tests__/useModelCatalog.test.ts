import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentModelOption } from '../model-providers';

const mocks = vi.hoisted(() => ({
	getModelCatalog: vi.fn(),
	getProviderModels: vi.fn(),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({
		restApiContext: {},
	}),
}));

vi.mock('../composables/useAgentApi', () => ({
	getModelCatalog: mocks.getModelCatalog,
	getProviderModels: mocks.getProviderModels,
}));

function model(id: string, name = id) {
	return {
		id,
		name,
		reasoning: false,
		toolCall: true,
	};
}

function provider(id: string, models: Record<string, ReturnType<typeof model>>) {
	return {
		id,
		name: id,
		models,
	};
}

function modelIds(models: AgentModelOption[]) {
	return models.map((entry) => entry.model);
}

async function flushAsync() {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('useModelCatalog', () => {
	beforeEach(() => {
		vi.resetModules();
		mocks.getModelCatalog.mockReset();
		mocks.getProviderModels.mockReset();
		// Default: no live verification available — fall back to the catalog.
		mocks.getProviderModels.mockRejectedValue(new Error('not available'));
	});

	it('loads Ollama models after connection and isolates each server credential', async () => {
		mocks.getModelCatalog.mockResolvedValue({});
		mocks.getProviderModels
			.mockResolvedValueOnce({
				provider: 'ollama',
				verified: true,
				models: [model('gemma4:latest')],
			})
			.mockResolvedValueOnce({
				provider: 'ollama',
				verified: true,
				models: [model('team/custom:latest')],
			});
		const { useModelCatalog } = await import('../composables/useModelCatalog');
		const { ensureLoaded, getModelsForPicker, getModelInfo } = useModelCatalog();
		await ensureLoaded('project-1');
		expect(getModelsForPicker(null).ollama?.models).toEqual([]);
		expect(mocks.getProviderModels).not.toHaveBeenCalled();
		getModelsForPicker({ ollama: 'server-1' });
		await flushAsync();
		expect(modelIds(getModelsForPicker({ ollama: 'server-1' }).ollama?.models ?? [])).toEqual([
			'gemma4:latest',
		]);
		expect(getModelInfo('ollama', 'gemma4:latest', 'server-1')).toEqual(model('gemma4:latest'));
		expect(getModelInfo('ollama', 'gemma4:latest', 'server-2')).toBeUndefined();
		expect(getModelsForPicker({ ollama: 'server-2' }).ollama?.models).toEqual([]);
		await flushAsync();
		expect(modelIds(getModelsForPicker({ ollama: 'server-2' }).ollama?.models ?? [])).toEqual([
			'team/custom:latest',
		]);
		expect(mocks.getProviderModels).toHaveBeenCalledWith({}, 'project-1', 'ollama', 'server-2');
	});

	it('fills in metadata from the catalog without overriding verified values', async () => {
		mocks.getModelCatalog.mockResolvedValue({
			openai: provider('openai', {
				'gpt-4o': model('gpt-4o', 'GPT-4o'),
				o3: { ...model('o3'), reasoning: true },
			}),
		});
		mocks.getProviderModels.mockResolvedValue({
			provider: 'openai',
			verified: true,
			models: [{ id: 'gpt-4o', name: 'Custom GPT-4o', toolCall: false }],
		});
		const { useModelCatalog } = await import('../composables/useModelCatalog');
		const { ensureLoaded, getModelInfo } = useModelCatalog();
		await ensureLoaded('project-1');
		getModelInfo('openai', 'gpt-4o', 'credential');
		await flushAsync();
		expect(getModelInfo('openai', 'gpt-4o', 'credential')).toEqual({
			id: 'gpt-4o',
			name: 'Custom GPT-4o',
			toolCall: false,
			reasoning: false,
		});
		expect(getModelInfo('openai', 'o3', 'credential')?.reasoning).toBe(true);
	});

	it('returns models for the agent providers that have selected credentials', async () => {
		mocks.getModelCatalog.mockResolvedValue({
			openai: provider('openai', {
				'gpt-5': model('gpt-5', 'GPT-5'),
			}),
			'azure-openai': provider('azure-openai', {
				'gpt-4o': model('gpt-4o', 'GPT-4o'),
				'cohere-command-a': model('cohere-command-a', 'Command A'),
			}),
			'aws-bedrock': provider('aws-bedrock', {
				'anthropic.claude-sonnet-5-5': model('anthropic.claude-sonnet-5-5', 'Claude Sonnet 5.5'),
			}),
			nvidia: provider('nvidia', {
				'nvidia/llama-3.3-nemotron-super-49b-v1': model(
					'nvidia/llama-3.3-nemotron-super-49b-v1',
					'Nemotron Super',
				),
			}),
		});

		const { useModelCatalog } = await import('../composables/useModelCatalog');
		const { ensureLoaded, getModelsForPicker } = useModelCatalog();

		await ensureLoaded('project-1');

		const resultWithoutCredentials = getModelsForPicker(null);

		expect(resultWithoutCredentials.openai?.models).toEqual([]);
		expect(resultWithoutCredentials['azure-openai']?.models).toEqual([]);
		expect(resultWithoutCredentials['aws-bedrock']?.models).toEqual([]);
		expect(resultWithoutCredentials.nvidia?.models).toEqual([]);

		const result = getModelsForPicker({
			openai: 'openai-credential-id',
			nvidia: 'nvidia-credential-id',
			'azure-openai': null,
		});

		expect(modelIds(result.openai?.models ?? [])).toEqual(['gpt-5']);
		expect(result['azure-openai']?.models).toEqual([]);
		expect(result['aws-bedrock']?.models).toEqual([]);
		expect(modelIds(result.nvidia?.models ?? [])).toEqual([
			'nvidia/llama-3.3-nemotron-super-49b-v1',
		]);
		expect(result.anthropic?.models).toEqual([]);
	});

	it('prefers the provider-verified model list over the static catalog', async () => {
		mocks.getModelCatalog.mockResolvedValue({
			anthropic: provider('anthropic', {
				'claude-sonnet-4-6': model('claude-sonnet-4-6', 'Claude Sonnet 4.6'),
				'claude-opus-4-0': model('claude-opus-4-0', 'Claude Opus 4'),
			}),
		});
		mocks.getProviderModels.mockResolvedValue({
			provider: 'anthropic',
			verified: true,
			models: [model('claude-sonnet-4-6', 'Claude Sonnet 4.6')],
		});

		const { useModelCatalog } = await import('../composables/useModelCatalog');
		const { ensureLoaded, getModelsForPicker } = useModelCatalog();
		await ensureLoaded('project-1');
		const credentials = { anthropic: 'anthropic-credential-id' };

		// First read triggers the verification fetch; once it lands, only the
		// provider-confirmed models remain.
		getModelsForPicker(credentials);
		await flushAsync();

		expect(modelIds(getModelsForPicker(credentials).anthropic?.models ?? [])).toEqual([
			'claude-sonnet-4-6',
		]);
		expect(mocks.getProviderModels).toHaveBeenCalledWith(
			{},
			'project-1',
			'anthropic',
			'anthropic-credential-id',
		);
	});

	it('settles loadVerifiedModels only after the provider list has arrived', async () => {
		mocks.getModelCatalog.mockResolvedValue({
			anthropic: provider('anthropic', {
				'claude-sonnet-4-6': model('claude-sonnet-4-6', 'Claude Sonnet 4.6'),
				'claude-opus-4-0': model('claude-opus-4-0', 'Claude Opus 4'),
			}),
		});
		let respond = (_value: unknown) => {};
		mocks.getProviderModels.mockReturnValue(
			new Promise((resolve) => {
				respond = resolve;
			}),
		);

		const { useModelCatalog } = await import('../composables/useModelCatalog');
		const { ensureLoaded, getModelsForPicker, loadVerifiedModels } = useModelCatalog();
		await ensureLoaded('project-1');
		const credentials = { anthropic: 'new-credential' };

		let settled = false;
		void loadVerifiedModels('anthropic', 'new-credential').then(() => (settled = true));
		await flushAsync();
		expect(settled).toBe(false);

		respond({
			provider: 'anthropic',
			verified: true,
			models: [model('claude-sonnet-4-6', 'Claude Sonnet 4.6')],
		});
		await flushAsync();

		expect(settled).toBe(true);
		expect(modelIds(getModelsForPicker(credentials).anthropic?.models ?? [])).toEqual([
			'claude-sonnet-4-6',
		]);
	});

	it('gives the verified list of a credential only for the loaded project', async () => {
		mocks.getModelCatalog.mockResolvedValue({});
		mocks.getProviderModels.mockResolvedValue({
			provider: 'anthropic',
			verified: true,
			models: [model('claude-sonnet-4-6')],
		});

		const { useModelCatalog } = await import('../composables/useModelCatalog');
		const { ensureLoaded, getModelsForPicker, getVerifiedModels } = useModelCatalog();
		expect(getVerifiedModels('anthropic', 'anthropic-credential-id')).toBeUndefined();

		await ensureLoaded('project-1');
		getModelsForPicker({ anthropic: 'anthropic-credential-id' });
		await flushAsync();

		expect(
			getVerifiedModels('anthropic', 'anthropic-credential-id')?.map((entry) => entry.id),
		).toEqual(['claude-sonnet-4-6']);
	});

	it('keeps the unavailable reason without falling back to the catalog', async () => {
		mocks.getModelCatalog.mockResolvedValue({
			'azure-openai': provider('azure-openai', { 'gpt-4o': model('gpt-4o', 'GPT-4o') }),
		});
		mocks.getProviderModels.mockResolvedValue({
			provider: 'azure-openai',
			verified: true,
			unavailable: true,
			unavailableReason: 'endpoint_type_unsupported',
			models: [],
		});

		const { useModelCatalog } = await import('../composables/useModelCatalog');
		const { ensureLoaded, getModelsForPicker, getVerifiedModels } = useModelCatalog();
		await ensureLoaded('project-1');
		const credentials = { 'azure-openai': 'azure-credential-id' };

		getModelsForPicker(credentials);
		await flushAsync();

		expect(getModelsForPicker(credentials)['azure-openai']).toEqual({
			models: [],
			unavailable: true,
			unavailableReason: 'endpoint_type_unsupported',
		});
		// No list is not an empty list, so the model row does not warn.
		expect(getVerifiedModels('azure-openai', 'azure-credential-id')).toBeUndefined();
	});

	it('lists models with a priority first and the rest by name', async () => {
		mocks.getModelCatalog.mockResolvedValue({});
		mocks.getProviderModels.mockResolvedValue({
			provider: 'google',
			verified: true,
			models: [
				model('gemini-2.5-pro', 'Gemini 2.5 Pro'),
				{ ...model('gemini-featured', 'Gemini Featured'), priority: 10 },
				model('gemini-2.5-flash', 'Gemini 2.5 Flash'),
			],
		});

		const { useModelCatalog } = await import('../composables/useModelCatalog');
		const { ensureLoaded, getModelsForPicker } = useModelCatalog();
		await ensureLoaded('project-1');
		const credentials = { google: 'google-credential-id' };

		getModelsForPicker(credentials);
		await flushAsync();

		expect(modelIds(getModelsForPicker(credentials).google?.models ?? [])).toEqual([
			'gemini-featured',
			'gemini-2.5-flash',
			'gemini-2.5-pro',
		]);
	});

	it('returns a verified provider default only when it remains in the picker list', async () => {
		mocks.getModelCatalog.mockResolvedValue({
			anthropic: provider('anthropic', {
				'claude-sonnet-4-6': model('claude-sonnet-4-6', 'Claude Sonnet 4.6'),
			}),
		});
		mocks.getProviderModels.mockResolvedValue({
			provider: 'anthropic',
			verified: true,
			defaultModelId: 'claude-sonnet-4-6',
			models: [model('claude-sonnet-4-6', 'Claude Sonnet 4.6')],
		});

		const { useModelCatalog } = await import('../composables/useModelCatalog');
		const { ensureLoaded, getDefaultModelForPicker } = useModelCatalog();
		const credentials = { anthropic: 'anthropic-credential-id' };
		await ensureLoaded('project-1');

		expect(getDefaultModelForPicker(credentials, 'anthropic')).toBeNull();
		await flushAsync();
		expect(getDefaultModelForPicker(credentials, 'anthropic')).toMatchObject({
			model: 'claude-sonnet-4-6',
		});
	});

	it('returns null when the verified default is missing from the picker list', async () => {
		mocks.getModelCatalog.mockResolvedValue({
			anthropic: provider('anthropic', {
				'claude-sonnet-4-6': model('claude-sonnet-4-6', 'Claude Sonnet 4.6'),
			}),
		});
		// The default points at a model absent from both the verified list and
		// the static catalog, so the picker filter must reject it.
		mocks.getProviderModels.mockResolvedValue({
			provider: 'anthropic',
			verified: true,
			defaultModelId: 'claude-opus-4-0',
			models: [model('claude-sonnet-4-6', 'Claude Sonnet 4.6')],
		});

		const { useModelCatalog } = await import('../composables/useModelCatalog');
		const { ensureLoaded, getDefaultModelForPicker, getModelsForPicker } = useModelCatalog();
		const credentials = { anthropic: 'anthropic-credential-id' };
		await ensureLoaded('project-1');

		getDefaultModelForPicker(credentials, 'anthropic');
		await flushAsync();

		// The cached default is set, but it is not in the picker list.
		expect(modelIds(getModelsForPicker(credentials).anthropic?.models ?? [])).toEqual([
			'claude-sonnet-4-6',
		]);
		expect(getDefaultModelForPicker(credentials, 'anthropic')).toBeNull();
	});

	it('fetches the verified list only once per provider and credential', async () => {
		mocks.getModelCatalog.mockResolvedValue({
			anthropic: provider('anthropic', {
				'claude-sonnet-4-6': model('claude-sonnet-4-6'),
			}),
		});
		mocks.getProviderModels.mockResolvedValue({
			provider: 'anthropic',
			verified: true,
			models: [model('claude-sonnet-4-6')],
		});

		const { useModelCatalog } = await import('../composables/useModelCatalog');
		const { ensureLoaded, getModelsForPicker } = useModelCatalog();
		await ensureLoaded('project-1');
		const credentials = { anthropic: 'anthropic-credential-id' };

		getModelsForPicker(credentials);
		getModelsForPicker(credentials);
		await flushAsync();
		getModelsForPicker(credentials);
		await flushAsync();

		expect(mocks.getProviderModels).toHaveBeenCalledTimes(1);
	});

	it('falls back to the catalog list when verification fails or is unverified', async () => {
		mocks.getModelCatalog.mockResolvedValue({
			anthropic: provider('anthropic', {
				'claude-sonnet-4-6': model('claude-sonnet-4-6'),
				'claude-opus-4-0': model('claude-opus-4-0'),
			}),
			openai: provider('openai', {
				'gpt-5': model('gpt-5'),
			}),
		});
		mocks.getProviderModels.mockImplementation(async (_ctx, _projectId, providerId) => {
			if (providerId === 'anthropic') throw new Error('provider is down');
			return { provider: providerId, verified: false, models: [model('gpt-5')] };
		});

		const { useModelCatalog } = await import('../composables/useModelCatalog');
		const { ensureLoaded, getModelsForPicker } = useModelCatalog();
		await ensureLoaded('project-1');
		const credentials = { anthropic: 'anthropic-cred', openai: 'openai-cred' };

		getModelsForPicker(credentials);
		await flushAsync();

		const result = getModelsForPicker(credentials);
		expect(modelIds(result.anthropic?.models ?? []).sort()).toEqual([
			'claude-opus-4-0',
			'claude-sonnet-4-6',
		]);
		expect(modelIds(result.openai?.models ?? [])).toEqual(['gpt-5']);
	});
});

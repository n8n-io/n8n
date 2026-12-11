import type { AgentJsonConfig } from '../agent-json-config.schema';
import { agentModelSlots, unsetMemoryWorkerSlots } from '../agent-model-slots';

const worker = (model: string) => ({ model, credential: '' });

describe('agentModelSlots', () => {
	it('lists the main model, sub-agent tiers, and the memory workers that run', () => {
		const config: Pick<AgentJsonConfig, 'model' | 'credential' | 'subAgents' | 'memory'> = {
			model: 'anthropic/claude-sonnet-5-5',
			credential: '',
			subAgents: { modelsByDifficulty: { low: worker('openai/gpt-5-mini') } },
			memory: {
				enabled: true,
				storage: 'n8n',
				observationalMemory: { observerModel: worker('anthropic/claude-haiku-5-5') },
				episodicMemory: {
					enabled: true,
					credential: '',
					reflectorModel: worker('openai/gpt-5.1'),
				},
			},
		};

		expect(agentModelSlots(config).map(({ slot, target }) => [slot, target.model])).toEqual([
			['model', 'anthropic/claude-sonnet-5-5'],
			['subAgents.modelsByDifficulty.low', 'openai/gpt-5-mini'],
			['memory.observationalMemory.observerModel', 'anthropic/claude-haiku-5-5'],
			['memory.episodicMemory.reflectorModel', 'openai/gpt-5.1'],
		]);
	});

	it.each<[string, AgentJsonConfig['memory']]>([
		[
			'observational memory is off',
			{
				enabled: true,
				storage: 'n8n',
				observationalMemory: { enabled: false, observerModel: worker('a/b') },
			},
		],
		[
			'memory is off',
			{ enabled: false, storage: 'n8n', observationalMemory: { observerModel: worker('a/b') } },
		],
	])('leaves out an observational worker model when %s', (_, memory) => {
		expect(agentModelSlots({ model: 'a/main', credential: '', memory }).map((s) => s.slot)).toEqual(
			['model'],
		);
	});

	it('returns references into the config, so a caller can rewrite it', () => {
		const config = { model: 'a/main', credential: '' };

		agentModelSlots(config)[0].target.credential = 'cred-1';

		expect(config.credential).toBe('cred-1');
	});
});

describe('unsetMemoryWorkerSlots', () => {
	it('lists the running workers that name no model', () => {
		expect(
			unsetMemoryWorkerSlots({
				enabled: true,
				storage: 'n8n',
				observationalMemory: { observerModel: worker('a/b') },
			}),
		).toEqual(['memory.observationalMemory.reflectorModel']);
	});
});

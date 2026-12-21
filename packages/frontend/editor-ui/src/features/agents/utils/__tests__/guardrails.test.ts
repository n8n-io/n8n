import { describe, expect, it } from 'vitest';

import type { AgentModelGuardrailConfig, AgentToolGuardrailConfig } from '@n8n/api-types';
import type { AgentJsonConfig } from '@/features/agents/types';
import {
	applyGuardrailToLists,
	configuredGuardrails,
	hasModelEvents,
	hasToolEvents,
	removeGuardrail,
	removeGuardrailFromLists,
	toPersistedEntries,
	unifyGuardrailPair,
	upsertGuardrail,
	type UnifiedGuardrail,
} from '@/features/agents/utils/guardrails';

function keywordsTool(overrides: Partial<AgentToolGuardrailConfig> = {}): AgentToolGuardrailConfig {
	return {
		kind: 'keywords',
		id: 'kw-1',
		keywords: ['secret'],
		...overrides,
	} as AgentToolGuardrailConfig;
}

function keywordsModel(
	overrides: Partial<AgentModelGuardrailConfig> = {},
): AgentModelGuardrailConfig {
	return {
		kind: 'keywords',
		id: 'kw-1',
		keywords: ['secret'],
		...overrides,
	} as AgentModelGuardrailConfig;
}

function configWith(
	tools: AgentToolGuardrailConfig[] = [],
	main: AgentModelGuardrailConfig[] = [],
): AgentJsonConfig {
	return {
		name: 'Agent',
		model: 'openai/gpt-4o-mini',
		instructions: '',
		config: { guardrails: { tools, main } },
	} as AgentJsonConfig;
}

describe('hasToolEvents / hasModelEvents', () => {
	it('detects tool events and model events separately', () => {
		expect(hasToolEvents(['beforeTool', 'afterTool'])).toBe(true);
		expect(hasToolEvents(['before', 'after'])).toBe(false);
		expect(hasModelEvents(['before', 'after'])).toBe(true);
		expect(hasModelEvents(['beforeTool', 'afterTool'])).toBe(false);
	});
});

describe('configuredGuardrails', () => {
	it('pairs tool and model entries that share id + kind into one unified guardrail', () => {
		const tool = keywordsTool({ stage: 'before' });
		const model = keywordsModel({ stage: 'after' });
		const guardrails = configuredGuardrails(configWith([tool], [model]));

		expect(guardrails).toHaveLength(1);
		expect(guardrails[0]?.id).toBe('kw-1');
		expect(guardrails[0]?.kind).toBe('keywords');
		expect(guardrails[0]?.events).toEqual(expect.arrayContaining(['beforeTool', 'after']));
	});

	it('keeps unpaired tool and model entries as separate guardrails', () => {
		const tool = keywordsTool({ id: 'kw-tool', stage: 'before' });
		const model = keywordsModel({ id: 'kw-model', stage: 'before' });
		const guardrails = configuredGuardrails(configWith([tool], [model]));

		expect(guardrails).toHaveLength(2);
		expect(guardrails[0]?.id).toBe('kw-tool');
		expect(guardrails[1]?.id).toBe('kw-model');
	});

	it('keeps same-id/different-kind legacy entries separate', () => {
		const tool = keywordsTool({ id: 'shared', kind: 'keywords' });
		const model = {
			kind: 'jailbreak',
			id: 'shared',
			prompt: 'p',
			threshold: 0.5,
			stage: 'before',
		} as AgentModelGuardrailConfig;
		const guardrails = configuredGuardrails(
			configWith([tool as AgentToolGuardrailConfig], [model]),
		);

		expect(guardrails).toHaveLength(2);
	});

	it('derives events from an absent stage as both sides of that target', () => {
		const tool = keywordsTool(); // no stage → both tool events
		const guardrails = configuredGuardrails(configWith([tool], []));

		expect(guardrails[0]?.events).toEqual(expect.arrayContaining(['beforeTool', 'afterTool']));
	});
});

describe('unifyGuardrailPair', () => {
	it('returns null when both sides are absent', () => {
		expect(unifyGuardrailPair(undefined, undefined)).toBeNull();
	});

	it('merges a tool-only entry with tool events', () => {
		const unified = unifyGuardrailPair(keywordsTool({ stage: 'before' }), undefined);
		expect(unified?.events).toEqual(['beforeTool']);
		expect(unified?.kind).toBe('keywords');
	});

	it('merges a model-only entry with model events and no tools field', () => {
		const unified = unifyGuardrailPair(undefined, keywordsModel({ stage: 'after' }));
		expect(unified?.events).toEqual(['after']);
		expect('tools' in (unified ?? {})).toBe(false);
	});
});

describe('toPersistedEntries', () => {
	it('splits a paired guardrail into tool and model entries', () => {
		const unified: UnifiedGuardrail = {
			kind: 'keywords',
			id: 'kw-1',
			keywords: ['secret'],
			events: ['beforeTool', 'after', 'before'],
		} as UnifiedGuardrail;

		const { tool, model } = toPersistedEntries(unified);
		expect(tool?.stage).toBe('before');
		expect(tool?.kind).toBe('keywords');
		// Both model events checked is the model default, so no stage is stored.
		expect('stage' in (model ?? {})).toBe(false);
		expect('tools' in (model ?? {})).toBe(false);
	});

	it('omits stage when both sides cover their default (both stages)', () => {
		const unified: UnifiedGuardrail = {
			kind: 'keywords',
			id: 'kw-1',
			keywords: ['secret'],
			events: ['beforeTool', 'afterTool', 'before', 'after'],
		} as UnifiedGuardrail;

		const { tool, model } = toPersistedEntries(unified);
		expect('stage' in (tool ?? {})).toBe(false);
		expect('stage' in (model ?? {})).toBe(false);
	});

	it('drops the tool entry when no tool event is checked', () => {
		const unified: UnifiedGuardrail = {
			kind: 'keywords',
			id: 'kw-1',
			keywords: ['secret'],
			events: ['before', 'after'],
		} as UnifiedGuardrail;

		const { tool, model } = toPersistedEntries(unified);
		expect(tool).toBeUndefined();
		expect(model?.stage).toBeUndefined();
	});
});

describe('upsertGuardrail', () => {
	it('appends a new paired guardrail to both arrays in one update', () => {
		const base = configWith([keywordsTool({ id: 'kw-a' })], []);
		const next: UnifiedGuardrail = {
			kind: 'keywords',
			id: 'kw-b',
			keywords: ['x'],
			events: ['beforeTool', 'before'],
		} as UnifiedGuardrail;

		const update = upsertGuardrail(base, next) as AgentJsonConfig;
		expect(update.config?.guardrails?.tools).toHaveLength(2);
		expect(update.config?.guardrails?.main).toHaveLength(1);
		expect(update.config?.guardrails?.main?.[0]?.id).toBe('kw-b');
	});

	it('replaces an existing paired guardrail by id + kind', () => {
		const base = configWith(
			[keywordsTool({ id: 'kw-1', keywords: ['old'] })],
			[keywordsModel({ id: 'kw-1', keywords: ['old'] })],
		);
		const next: UnifiedGuardrail = {
			kind: 'keywords',
			id: 'kw-1',
			keywords: ['new'],
			events: ['beforeTool', 'before'],
		} as UnifiedGuardrail;

		const update = upsertGuardrail(base, next) as AgentJsonConfig;
		expect(update.config?.guardrails?.tools?.[0]).toMatchObject({ keywords: ['new'] });
		expect(update.config?.guardrails?.main?.[0]).toMatchObject({ keywords: ['new'] });
		expect(update.config?.guardrails?.tools).toHaveLength(1);
		expect(update.config?.guardrails?.main).toHaveLength(1);
	});

	it('drops the original kind when an edit keeps the id and changes the kind', () => {
		const base = configWith(
			[keywordsTool({ id: 'shared', keywords: ['old'] })],
			[keywordsModel({ id: 'shared', keywords: ['old'] })],
		);
		const next: UnifiedGuardrail = {
			kind: 'pii',
			id: 'shared',
			type: 'all',
			events: ['beforeTool', 'before'],
		} as UnifiedGuardrail;

		const update = upsertGuardrail(base, next, {
			id: 'shared',
			kind: 'keywords',
		}) as AgentJsonConfig;
		expect(update.config?.guardrails?.tools).toEqual([
			expect.objectContaining({ id: 'shared', kind: 'pii', type: 'all' }),
		]);
		expect(update.config?.guardrails?.main).toEqual([
			expect.objectContaining({ id: 'shared', kind: 'pii' }),
		]);
	});
});

describe('removeGuardrail', () => {
	it('drops both the tool and model entry for a paired guardrail', () => {
		const base = configWith(
			[keywordsTool({ id: 'kw-1' }), keywordsTool({ id: 'kw-2' })],
			[keywordsModel({ id: 'kw-1' })],
		);
		const target = configuredGuardrails(base).find((g) => g.id === 'kw-1')!;

		const update = removeGuardrail(base, target) as AgentJsonConfig;
		expect(update.config?.guardrails?.tools).toEqual([expect.objectContaining({ id: 'kw-2' })]);
		expect(update.config?.guardrails?.main).toEqual([]);
	});
});

describe('applyGuardrailToLists / removeGuardrailFromLists', () => {
	it('upserts into both lists by id + kind', () => {
		const tools = [keywordsTool({ id: 'kw-a' })];
		const main = [keywordsModel({ id: 'kw-a' })];
		const next: UnifiedGuardrail = {
			kind: 'keywords',
			id: 'kw-a',
			keywords: ['x'],
			events: ['beforeTool', 'before'],
		} as UnifiedGuardrail;

		const result = applyGuardrailToLists(tools, main, next);
		expect(result.tools).toHaveLength(1);
		expect(result.tools[0]).toMatchObject({ keywords: ['x'] });
		expect(result.main).toHaveLength(1);
		expect(result.main[0]).toMatchObject({ keywords: ['x'] });
	});

	it('removes both sides by id + kind', () => {
		const tools = [keywordsTool({ id: 'kw-1' }), keywordsTool({ id: 'kw-2' })];
		const main = [keywordsModel({ id: 'kw-1' })];
		const target: UnifiedGuardrail = {
			kind: 'keywords',
			id: 'kw-1',
			keywords: ['x'],
			events: ['beforeTool'],
		} as UnifiedGuardrail;

		const result = removeGuardrailFromLists(tools, main, target);
		expect(result.tools).toHaveLength(1);
		expect(result.tools[0]?.id).toBe('kw-2');
		expect(result.main).toHaveLength(0);
	});
});

describe('legacy round-trips', () => {
	it('an absent-stage tool entry round-trips through unify and toPersistedEntries', () => {
		const tool = keywordsTool(); // no stage → both
		const unified = unifyGuardrailPair(tool, undefined)!;
		const { tool: back } = toPersistedEntries(unified);
		expect(back?.kind).toBe('keywords');
		expect(back?.id).toBe('kw-1');
		expect('stage' in (back ?? {})).toBe(false);
	});

	it('a paired entry round-trips through configuredGuardrails and upsertGuardrail', () => {
		const base = configWith(
			[keywordsTool({ id: 'kw-1', stage: 'before' })],
			[keywordsModel({ id: 'kw-1', stage: 'after' })],
		);
		const unified = configuredGuardrails(base)[0]!;
		const update = upsertGuardrail(base, unified) as AgentJsonConfig;
		// Re-reading the updated config keeps the same pair shape.
		const reRead = configuredGuardrails(update);
		expect(reRead).toHaveLength(1);
		expect(reRead[0]?.events).toEqual(expect.arrayContaining(['beforeTool', 'after']));
	});
});

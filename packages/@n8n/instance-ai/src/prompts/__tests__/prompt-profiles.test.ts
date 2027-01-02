import { createRuntimeSkillSource, filterRuntimeSkillSource } from '@n8n/agents';

import { getSystemPrompt } from '../../agent/system-prompt';
import { composeSkillVariants, type SkillVariant } from '../../skills/skill-variants';
import { loadInstanceAiPromptSkills, loadInstanceAiSkills } from '../../skills/skills';
import {
	assertInstanceAiPromptVersion,
	getVersionedSystemPrompt,
	resolvePromptProfile,
	INSTANCE_AI_PROMPT_PROFILES,
	PROMPT_FRAGMENT_SKILLS,
} from '../prompt-profiles';

describe('prompt profiles', () => {
	it('preserves the default prompt, skills, and tools', async () => {
		const selected = resolvePromptProfile({});
		expect(selected.profile.version).toBe('default@1');
		const original = filterRuntimeSkillSource(loadInstanceAiSkills(), PROMPT_FRAGMENT_SKILLS);
		const result = await loadInstanceAiPromptSkills(selected.profile);
		expect(result.source.registry).toEqual(original.registry);
		expect(result.disabledTools).toEqual([]);
		expect(getVersionedSystemPrompt(selected.profile.systemPromptVersion, {})).toBe(
			getSystemPrompt({}),
		);
	});

	it('falls back for saved concise pins and rejects the retired version during validation', () => {
		const retired = resolvePromptProfile({ version: 'concise@1' });
		expect(retired.profile.version).toBe('default@1');
		expect(retired.fallbackFrom).toBe('concise@1');
		expect(() => assertInstanceAiPromptVersion('concise@1')).toThrow(
			'Unknown Instance AI prompt version',
		);
	});

	it('rejects duplicate profile identifiers', () => {
		expect(() =>
			resolvePromptProfile({}, [...INSTANCE_AI_PROMPT_PROFILES, resolvePromptProfile({}).profile]),
		).toThrow('must be unique');
	});

	it('registers another profile without changing the system prompt', async () => {
		const fixture: SkillVariant = {
			id: 'terse-fixture@1',
			changes: [{ skillId: 'answers', appendFrom: 'concise' }],
		};
		const profiles = [
			...INSTANCE_AI_PROMPT_PROFILES,
			{
				...resolvePromptProfile({}).profile,
				version: 'terse-fixture@1',
				variants: [fixture],
			},
		];
		const selected = resolvePromptProfile({ version: 'terse-fixture@1' }, profiles);
		const source = createRuntimeSkillSource([
			{
				id: 'answers',
				name: 'answers',
				description: 'Answer questions.',
				instructions: 'Answer from the evidence.',
			},
			{
				id: 'concise',
				name: 'concise',
				description: 'Keep answers short.',
				instructions: 'Use one paragraph.',
			},
		]);
		const result = await composeSkillVariants(source, selected.profile.variants);
		expect((await result.source.loadSkill('answers'))?.instructions).toBe(
			'Answer from the evidence.\n\nUse one paragraph.',
		);
		await expect(result.source.loadSkill('concise')).resolves.toBeNull();
		expect(getVersionedSystemPrompt(selected.profile.systemPromptVersion, {})).toBe(
			getSystemPrompt({}),
		);
	});
});

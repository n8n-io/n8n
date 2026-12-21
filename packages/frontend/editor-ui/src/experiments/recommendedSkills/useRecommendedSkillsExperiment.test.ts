import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import {
	EXPERIMENTS_TO_TRACK,
	RECOMMENDED_SKILLS_EXPERIMENT,
	SKILLS_DISCOVER_EXPERIMENT,
} from '@/app/constants/experiments';
import { LOCAL_STORAGE_ADDED_RECOMMENDED_SKILLS } from '@/app/constants/localStorage';

import { useRecommendedSkillsExperiment } from './useRecommendedSkillsExperiment';

const getVariant = vi.fn();
const trackExposure = vi.fn();
const track = vi.fn();

vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: vi.fn(() => ({
		getVariant,
		trackExposure,
	})),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

const experimentProperties = {
	variant: 'variant',
	'$feature/143_recommended_skills': 'variant',
};

describe('useRecommendedSkillsExperiment', () => {
	beforeEach(() => {
		getVariant.mockReset().mockReturnValue('variant');
		trackExposure.mockReset();
		track.mockReset();
		localStorage.clear();
	});

	it.each([
		['variant', true],
		['recommended_skills_and_discovery', true],
		['control', false],
		[undefined, false],
		[true, false],
		['unknown', false],
	])('sets recommendation visibility for %s', (assigned, recommendations) => {
		getVariant.mockReturnValue(assigned);

		const experiment = useRecommendedSkillsExperiment();
		expect(experiment.showRecommendedSkills.value).toBe(recommendations);
	});

	it('tracks the exposure of the experiment', () => {
		useRecommendedSkillsExperiment().trackExposure();

		expect(trackExposure).toHaveBeenCalledWith(RECOMMENDED_SKILLS_EXPERIMENT.name);
	});

	it.each(['variant', 'recommended_skills_and_discovery'])(
		'reports the cards shown with the entry point and the variant (%s)',
		(variant) => {
			getVariant.mockReturnValue(variant);
			useRecommendedSkillsExperiment().trackCardsShown('create_menu');

			expect(track).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_VIEWED_RECOMMENDED_SKILLS, {
				entry_point: 'create_menu',
				'$feature/143_recommended_skills': variant,
				variant,
			});
		},
	);

	it.each(['variant', 'recommended_skills_and_discovery'])(
		'reports the added skill with the recommended skill, the new skill and the entry point (%s)',
		(variant) => {
			getVariant.mockReturnValue(variant);
			useRecommendedSkillsExperiment().trackSkillAdded('research', 'skill-1', 'empty_state');

			expect(track).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_ADDED_RECOMMENDED_SKILL, {
				recommended_skill_id: 'research',
				skill_id: 'skill-1',
				entry_point: 'empty_state',
				'$feature/143_recommended_skills': variant,
				variant,
			});
		},
	);

	it('reports the added skill without a skill id from the agent skill picker', () => {
		useRecommendedSkillsExperiment().trackSkillAdded('humanizer', undefined, 'agent_skill_modal');

		expect(track).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_ADDED_RECOMMENDED_SKILL, {
			recommended_skill_id: 'humanizer',
			entry_point: 'agent_skill_modal',
			...experimentProperties,
		});
	});

	it('remembers each created skill of an added recommended skill in local storage', async () => {
		const { trackSkillAdded, addedSkillIds } = useRecommendedSkillsExperiment();
		trackSkillAdded('research', 'skill-1', 'create_menu');
		await nextTick();
		trackSkillAdded('research', 'skill-2', 'create_menu');
		await nextTick();
		trackSkillAdded('research', 'skill-2', 'create_menu');
		await nextTick();
		trackSkillAdded('humanizer', 'skill-3', 'empty_state');

		expect(track).toHaveBeenCalledTimes(4);
		expect(addedSkillIds.value).toEqual(['humanizer', 'research']);
		expect(JSON.parse(localStorage.getItem(LOCAL_STORAGE_ADDED_RECOMMENDED_SKILLS)!)).toEqual({
			research: ['skill-1', 'skill-2'],
			humanizer: ['skill-3'],
		});
	});

	it('keeps the skills that another instance added', async () => {
		const first = useRecommendedSkillsExperiment();
		const second = useRecommendedSkillsExperiment();
		first.trackSkillAdded('research', 'skill-1', 'create_menu');
		await nextTick();
		second.trackSkillAdded('humanizer', 'skill-2', 'create_menu');

		expect(JSON.parse(localStorage.getItem(LOCAL_STORAGE_ADDED_RECOMMENDED_SKILLS)!)).toEqual({
			research: ['skill-1'],
			humanizer: ['skill-2'],
		});
	});

	it('does not show a recommended skill as added without the created skill id', () => {
		const { trackSkillAdded, addedSkillIds } = useRecommendedSkillsExperiment();
		trackSkillAdded('humanizer', undefined, 'agent_skill_modal');

		expect(addedSkillIds.value).toEqual([]);
	});

	it('stops showing a recommended skill as added when its last created skill is deleted', async () => {
		const { trackSkillAdded, forgetDeletedSkill, addedSkillIds } = useRecommendedSkillsExperiment();
		trackSkillAdded('research', 'skill-1', 'create_menu');
		await nextTick();
		trackSkillAdded('research', 'skill-2', 'create_menu');
		await nextTick();
		trackSkillAdded('humanizer', 'skill-3', 'create_menu');
		await nextTick();

		forgetDeletedSkill('skill-1');
		await nextTick();
		expect(addedSkillIds.value).toEqual(['humanizer', 'research']);

		forgetDeletedSkill('skill-2');
		await nextTick();
		expect(addedSkillIds.value).toEqual(['humanizer']);
		expect(JSON.parse(localStorage.getItem(LOCAL_STORAGE_ADDED_RECOMMENDED_SKILLS)!)).toEqual({
			humanizer: ['skill-3'],
		});

		forgetDeletedSkill('unrelated');
		expect(addedSkillIds.value).toEqual(['humanizer']);
	});

	it.each([
		['the old list format', '["research","humanizer"]'],
		['invalid JSON', '{'],
		['unknown entries', '{"unknown":["skill-1"],"research":[1]}'],
	])('ignores %s in local storage', (_, stored) => {
		localStorage.setItem(LOCAL_STORAGE_ADDED_RECOMMENDED_SKILLS, stored);

		expect(useRecommendedSkillsExperiment().addedSkillIds.value).toEqual([]);
	});

	it('registers both skills experiments for centralized enrollment tracking', () => {
		expect(EXPERIMENTS_TO_TRACK).toContain(RECOMMENDED_SKILLS_EXPERIMENT.name);
		expect(EXPERIMENTS_TO_TRACK).toContain(SKILLS_DISCOVER_EXPERIMENT.name);
	});
});

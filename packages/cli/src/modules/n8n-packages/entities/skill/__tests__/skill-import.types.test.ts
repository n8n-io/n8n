import { requiredSkillSelectionScopes, type SkillSelectionPlan } from '../skill-import.types';

it('requires skill:update for a change of the switches alone on an existing Skill', () => {
	const plan = {
		removals: [],
		snapshots: {
			items: [
				{
					input: { expectedVersionId: 'version_1' },
					preview: { addedSnapshots: [], preservationCopy: undefined },
					availability: { availableToMCP: true },
				},
			],
		},
	} as unknown as SkillSelectionPlan;

	expect(requiredSkillSelectionScopes(plan)).toEqual(['skill:import', 'skill:update']);
});

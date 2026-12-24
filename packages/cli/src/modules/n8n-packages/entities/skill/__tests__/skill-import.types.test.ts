import { requiredSkillSelectionScopes, type SkillSelectionPlan } from '../skill-import.types';
import type { SkillSnapshotPlan } from '../skill-snapshot-plan';

describe('requiredSkillSelectionScopes', () => {
	function selectionPlan(item: Partial<SkillSnapshotPlan['items'][number]>): SkillSelectionPlan {
		return {
			removals: [],
			snapshots: {
				items: [
					{
						input: { expectedVersionId: 'version_1' },
						preview: { addedSnapshots: [], preservationCopy: undefined },
						...item,
					},
				],
			},
		} as unknown as SkillSelectionPlan;
	}

	it('requires skill:update for a change of the switches alone on an existing Skill', () => {
		const plan = selectionPlan({ availability: { availableToMCP: true } });
		expect(requiredSkillSelectionScopes(plan)).toEqual(['skill:import', 'skill:update']);
	});

	it('requires only skill:import for an unchanged existing Skill', () => {
		const plan = selectionPlan({});
		expect(requiredSkillSelectionScopes(plan)).toEqual(['skill:import']);
	});
});

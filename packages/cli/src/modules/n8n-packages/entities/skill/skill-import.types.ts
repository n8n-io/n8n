import type { ImportedSkillSummary, SkillImportCounts, SkillImportIssue } from '@n8n/api-types';
import type { ApiKeyScope } from '@n8n/permissions';

import type { LatestSkill } from '@n8n/backend-module-skills';

import type { SkillSnapshotPlan } from './skill-snapshot-plan';

import type { ResolvedAgentSkillRefs } from '../agent/agent-import.types';

export interface AppliedSkillSelection {
	outcomes: ImportedSkillSummary[];
	agentSkillRefs: ResolvedAgentSkillRefs;
}

export interface SkillSelectionPlan {
	snapshots?: SkillSnapshotPlan;
	/** Agent dependencies use the Agent import grant. Direct selections need skill:import. */
	snapshotDependenciesOnly?: boolean;
	removals: LatestSkill[];
	outcomes: ImportedSkillSummary[];
	issues: SkillImportIssue[];
}

export function requiredSkillSelectionScopes(plan: SkillSelectionPlan): ApiKeyScope[] {
	const scopes: ApiKeyScope[] = plan.snapshotDependenciesOnly ? [] : ['skill:import'];
	if (plan.removals.length) scopes.push('skill:delete');
	for (const { input, preview, availability } of plan.snapshots?.items ?? []) {
		// A change to the switches alone is an update too, as with `PUT /skills/:id`.
		if (preview.addedSnapshots.length || preview.preservationCopy || availability) {
			scopes.push(input.expectedVersionId === null ? 'skill:create' : 'skill:update');
		}
	}
	return scopes;
}

export function countSkillOutcomes(skills: ImportedSkillSummary[]): SkillImportCounts {
	const counts: SkillImportCounts = {
		created: 0,
		updated: 0,
		unchanged: 0,
		skipped: 0,
		deleted: 0,
	};
	for (const { status } of skills) counts[status]++;
	return counts;
}

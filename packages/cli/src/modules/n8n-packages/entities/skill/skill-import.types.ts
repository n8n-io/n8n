import {
	skillNameKey,
	type ImportedSkillSummary,
	type SkillImportCounts,
	type SkillImportIssue,
} from '@n8n/api-types';
import type { ApiKeyScope } from '@n8n/permissions';

import { isSameSkillTarget, type LatestSkill, type SkillTarget } from '@n8n/backend-module-skills';

import type { SkillSnapshotPlan } from './skill-snapshot-plan';

import type { SerializedSkill } from '../../spec/serialized/skill.schema';
import type { AgentImportIssue, ResolvedAgentSkillRefs } from '../agent/agent-import.types';

/** One skill that the import creates or, with `base`, saves as a new version. */
export interface SkillWrite {
	skill: SerializedSkill;
	target: SkillTarget;
	/** The destination version that the plan compared. Absent for a create. */
	base?: { skillHash: string; versionId: string };
}

/** A project or instance skill write, with the Agents that use the skill. */
export interface SharedSkillWrite extends SkillWrite {
	/** The skill ID in the package. The import can write a copy under a different ID. */
	packageSkillId?: string;
	usedBy: string[];
}

export interface SkillImportPlan {
	/** Project and instance skills. They are written before the Agents. */
	shared: SharedSkillWrite[];
	/** The Agents that use a project or instance skill that the import writes. */
	sharedUsers: Set<string>;
}

export interface AppliedSkillSelection {
	outcomes: ImportedSkillSummary[];
	agentSkillRefs: ResolvedAgentSkillRefs;
}

export interface SkillSelectionPlan {
	snapshots?: SkillSnapshotPlan;
	/** Agent dependencies use the Agent import grant. Direct selections need skill:import. */
	snapshotDependenciesOnly?: boolean;
	writes: SkillImportPlan;
	removals: LatestSkill[];
	checked: LatestSkill[];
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

export function skillIssue(
	sourceAgentId: string,
	skillId: string,
	message: string,
): AgentImportIssue {
	return { type: 'agent-invalid', sourceAgentId, path: `skills.${skillId}`, message };
}

/**
 * A project package plans each project on its own, so two projects can plan the same
 * skill, or two instance skills with names like each other. Keeps the first write of each
 * skill. Returns, for each plan, the issues of a skill that another project of the package
 * owns and of the instance name clashes.
 */
export function reconcileSharedWrites(plans: SkillImportPlan[]): AgentImportIssue[][] {
	const firstWrites = new Map<string, SharedSkillWrite>();
	const instanceNames = new Set<string>();
	return plans.map((plan) => {
		const kept: SharedSkillWrite[] = [];
		const issues: AgentImportIssue[] = [];
		for (const write of plan.shared) {
			const first = firstWrites.get(write.skill.id);
			if (first) {
				if (!isSameSkillTarget(first.target, write.target)) issues.push(...foreignSkill(write));
				continue;
			}
			firstWrites.set(write.skill.id, write);
			kept.push(write);
			if (write.target.projectId !== null) continue;
			const key = skillNameKey(write.skill.skill.name);
			if (instanceNames.has(key)) issues.push(...instanceNameClash(write));
			instanceNames.add(key);
		}
		plan.shared = kept;
		return issues;
	});
}

/** An Agent can use only the skills of its own project and instance skills. */
function foreignSkill({ skill, packageSkillId, usedBy }: SharedSkillWrite): AgentImportIssue[] {
	const message = `Skill "${skill.skill.name}" belongs to another project of this package. An Agent can use only the skills of its own project and instance skills. Use an instance skill, or a copy of the skill in this project.`;
	return usedBy.map((agentId) => skillIssue(agentId, packageSkillId ?? skill.id, message));
}

function instanceNameClash({
	skill,
	packageSkillId,
	usedBy,
}: SharedSkillWrite): AgentImportIssue[] {
	const message = `Another instance skill of this package has the same name "${skill.skill.name}". Rename one of the skills.`;
	return usedBy.map((agentId) => skillIssue(agentId, packageSkillId ?? skill.id, message));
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

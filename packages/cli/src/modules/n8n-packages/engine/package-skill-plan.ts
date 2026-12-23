import type { ImportedSkillSummary } from '@n8n/api-types';
import { Container } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';

import type { ResolvedAgentSkills } from '../entities/agent/agent-import.types';
import {
	countSkillOutcomes,
	type AppliedSkillSelection,
	type SkillSelectionPlan,
} from '../entities/skill/skill-import.types';
import type { ImportRequest, ImportResult } from '../n8n-packages.types';
import type { PackageManifest } from '../spec/manifest.schema';
import type { SerializedVersionedSkill } from '../spec/serialized/skill-snapshot.schema';
import type { ImportPlan } from './import-orchestrator';
import { throwWithSkillResults } from './import-blocked.error';

export async function planSelectedSkills(
	request: ImportRequest,
	manifest: PackageManifest,
	skills: SerializedVersionedSkill[],
	plans: ImportPlan[],
	options: { destinationProjectId?: string; pendingProjectIds?: Set<string> } = {},
): Promise<SkillSelectionPlan | undefined> {
	const explicit = request.selection?.selectedSkillIds ?? request.skillIds;
	const requestedIds = request.selection ? [] : (manifest.selectedSkillIds ?? []);
	const deletedIds = request.selection?.deletedSkillIds ?? request.deletedSkillIds ?? [];
	const ids = explicit ?? requestedIds.filter((id) => !deletedIds.includes(id));
	const hasDependencies = plans.some(({ agentPlan }) =>
		agentPlan?.items.some((item) => item.action !== 'skip' && item.config?.skills?.length),
	);
	if (ids.length === 0 && deletedIds.length === 0 && !hasDependencies) return undefined;
	if (manifest.skills === undefined) {
		throw new BadRequestError('This package has no Skills collection.');
	}
	const selectedProjectId = request.selection?.selectedProjectId;
	const entries = new Map(manifest.skills.map((entry) => [entry.id, entry]));
	const byId = new Map(skills.map((skill) => [skill.id, skill]));
	const selected: { skill: SerializedVersionedSkill; projectId: string | null }[] = [];
	for (const id of new Set(ids)) {
		const skill = byId.get(id);
		const entry = entries.get(id);
		if (!skill || !entry)
			throw new BadRequestError(`Selected Skill "${id}" is absent from the package.`);
		const project = manifest.projects?.find(({ target }) =>
			entry.target.startsWith(`${target}/skills/`),
		);
		if (skill.scope === 'instance' && !entry.target.startsWith('skills/')) {
			throw new BadRequestError('An instance Skill must be at the package root.');
		}
		if (skill.scope === 'project' && manifest.projects?.length && !project) {
			throw new BadRequestError('A project Skill must belong to a package project.');
		}
		if (selectedProjectId && project && project.id !== selectedProjectId) {
			throw new BadRequestError('A selected Skill belongs to another package project.');
		}
		selected.push({ skill, projectId: project?.id ?? options.destinationProjectId ?? null });
	}
	const selectionOptions = {
		pendingProjectIds: options.pendingProjectIds,
		allowedProjectIds: new Set(
			selectedProjectId
				? [selectedProjectId]
				: (manifest.projects?.map(({ id }) => id) ??
						(options.destinationProjectId ? [options.destinationProjectId] : [])),
		),
	};
	const { PackageSkillSnapshots } = await import('./package-skill-snapshots.js');
	return await Container.get(PackageSkillSnapshots).plan(
		request,
		manifest,
		skills,
		selected,
		deletedIds,
		plans,
		selectionOptions,
	);
}

export async function applySelectedSkills(
	request: ImportRequest,
	plan: SkillSelectionPlan | undefined,
	plans: ImportPlan[],
	phase: 'all' | 'writes' | 'removals' = 'all',
): Promise<AppliedSkillSelection> {
	const agentSkillRefs: AppliedSkillSelection['agentSkillRefs'] = new Map(
		plans.flatMap(
			({ agentPlan }) =>
				agentPlan?.items.flatMap<[string, ResolvedAgentSkills]>((item) =>
					item.action !== 'skip' && !item.config?.skills?.length
						? [[item.sourceAgentId, { refs: [], followedSkillChanged: false }]]
						: [],
				) ?? [],
		),
	);
	if (!plan) return { outcomes: [], agentSkillRefs };
	if (plan.snapshots && phase !== 'removals') {
		const { PackageSkillSnapshots } = await import('./package-skill-snapshots.js');
		const applied = await Container.get(PackageSkillSnapshots).apply(
			request,
			plan.snapshots,
			plans,
		);
		if (phase === 'writes') return applied;
		try {
			const removals = await applySelectedSkills(request, plan, [], 'removals');
			return { ...applied, outcomes: [...applied.outcomes, ...removals.outcomes] };
		} catch (error) {
			throwWithSkillResults(error, applied.outcomes);
		}
	}
	const { SkillImporter } = await import('../entities/skill/skill-importer.js');
	return {
		outcomes:
			phase === 'writes'
				? []
				: await Container.get(SkillImporter).applyRemovals(request.user, plan),
		agentSkillRefs,
	};
}

export function addSkillResults(
	result: ImportResult,
	skills: ImportedSkillSummary[],
	plan?: SkillSelectionPlan,
): ImportResult {
	return plan
		? { ...result, skills, counts: { ...result.counts, skills: countSkillOutcomes(skills) } }
		: result;
}

import { skillNameKey, type ImportedSkillSummary } from '@n8n/api-types';
import { Container } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';

import { countSkillOutcomes, type SkillSelectionPlan } from '../entities/skill/skill-import.types';
import type { ImportRequest, ImportResult } from '../n8n-packages.types';
import type { PackageManifest } from '../spec/manifest.schema';
import type { PackageSkill, SerializedSkill } from '../spec/serialized/skill.schema';
import type { ImportPlan } from './import-orchestrator';
import { SkillImportFailedError } from './import-blocked.error';

export async function planSelectedSkills(
	request: ImportRequest,
	manifest: PackageManifest,
	skills: PackageSkill[],
	plans: ImportPlan[],
	options: { destinationProjectId?: string; pendingProjectIds?: Set<string> } = {},
): Promise<SkillSelectionPlan | undefined> {
	const explicit = request.selection?.selectedSkillIds ?? request.skillIds;
	const requestedIds =
		explicit ??
		(request.selection
			? []
			: (manifest.selectedSkillIds ?? (manifest.agents?.length ? [] : skills.map(({ id }) => id))));
	const deletedIds = request.selection?.deletedSkillIds ?? request.deletedSkillIds ?? [];
	const ids = explicit ?? requestedIds.filter((id) => !deletedIds.includes(id));
	const versioned = manifest.packageFormatVersion === '3';
	if (ids.length === 0 && deletedIds.length === 0 && (!versioned || skills.length === 0))
		return undefined;
	if (manifest.skills === undefined) {
		throw new BadRequestError('This package has no Skills collection.');
	}
	const selectedProjectId = request.selection?.selectedProjectId;
	const entries = new Map(manifest.skills.map((entry) => [entry.id, entry]));
	const byId = new Map(skills.map((skill) => [skill.id, skill]));
	const selected: { skill: PackageSkill; projectId: string | null }[] = [];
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
	if (versioned) {
		const { PackageSkillSnapshots } = await import('./package-skill-snapshots.js');
		return await Container.get(PackageSkillSnapshots).plan(
			request,
			manifest,
			skills,
			selected,
			deletedIds,
			plans,
			options,
		);
	}
	const { SkillImporter } = await import('../entities/skill/skill-importer.js');
	const plan = await Container.get(SkillImporter).planSelected(
		request.user,
		// Stryker disable next-line MethodExpression: Only the legacy reader reaches this branch.
		selected.filter(
			(entry): entry is { skill: SerializedSkill; projectId: string | null } =>
				// Stryker disable next-line StringLiteral: This predicate narrows the validated legacy Skill type.
				!('snapshots' in entry.skill),
		),
		deletedIds,
		request.conflictPolicy,
		{
			pendingProjectIds: options.pendingProjectIds,
			allowedProjectIds: new Set(
				selectedProjectId
					? [selectedProjectId]
					: (manifest.projects?.map(({ id }) => id) ??
							(options.destinationProjectId ? [options.destinationProjectId] : [])),
			),
		},
	);
	const selectedIds = new Set(plan.outcomes.map(({ localId }) => localId));
	const deleted = new Set(deletedIds);
	const names = new Map(
		plan.writes.shared.map(({ skill, target }) => [
			JSON.stringify([target.projectId, skillNameKey(skill.skill.name)]),
			skill.id,
		]),
	);
	for (const scope of plans) {
		for (const item of scope.agentPlan?.items ?? []) {
			if (item.action === 'skip') continue;
			for (const { id } of item.config?.skills ?? []) {
				if (deleted.has(id))
					plan.issues.push({
						type: 'skill-conflict',
						skillId: id,
						message: 'An imported Agent requires this Skill.',
					});
			}
		}
		const dependencySkillPlan = scope.agentPlan?.skills;
		if (!dependencySkillPlan) continue;
		for (const write of dependencySkillPlan.shared) {
			if (deleted.has(write.skill.id)) {
				plan.issues.push({
					type: 'skill-conflict',
					skillId: write.skill.id,
					message: 'An imported Agent requires this Skill.',
				});
			}
			const key = JSON.stringify([write.target.projectId, skillNameKey(write.skill.skill.name)]);
			const first = names.get(key);
			if (first && first !== write.skill.id) {
				plan.issues.push({
					type: 'skill-conflict',
					skillId: write.skill.id,
					message: 'Two package Skills have the same name in this scope.',
				});
			}
			names.set(key, write.skill.id);
		}
		// The selected Skill batch writes these Skills once. Agents retain their change markers.
		dependencySkillPlan.shared = dependencySkillPlan.shared.filter(
			({ skill }) => !selectedIds.has(skill.id),
		);
	}
	return plan;
}

export async function applySelectedSkills(
	request: ImportRequest,
	plan?: SkillSelectionPlan,
	phase: 'all' | 'writes' | 'removals' = 'all',
	// Stryker disable next-line ArrayDeclaration: Selected-Skill-only imports do not read any Agent scope.
	plans: ImportPlan[] = [],
): Promise<ImportedSkillSummary[]> {
	if (!plan) return [];
	if (plan.snapshots && phase !== 'removals') {
		const { PackageSkillSnapshots } = await import('./package-skill-snapshots.js');
		const outcomes = await Container.get(PackageSkillSnapshots).apply(
			request,
			plan.snapshots,
			plans,
		);
		if (phase === 'writes') return outcomes;
		try {
			return [...outcomes, ...(await applySelectedSkills(request, plan, 'removals'))];
		} catch (error) {
			throwWithSkillResults(error, outcomes);
		}
	}
	if (phase !== 'all') {
		const outcomes = plan.outcomes.filter(({ status }) =>
			phase === 'removals' ? status === 'deleted' : status !== 'deleted',
		);
		const ids = new Set(outcomes.map(({ localId }) => localId));
		plan = {
			...plan,
			writes: phase === 'writes' ? plan.writes : { shared: [], sharedUsers: new Set() },
			removals: phase === 'removals' ? plan.removals : [],
			checked: plan.checked.filter(({ id }) => ids.has(id)),
			outcomes,
		};
	}
	const { SkillImporter } = await import('../entities/skill/skill-importer.js');
	return await Container.get(SkillImporter).applySelected(request.user, plan);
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

export function throwWithSkillResults(error: unknown, skills: ImportedSkillSummary[]): never {
	if (!skills.some(({ status }) => ['created', 'updated', 'deleted'].includes(status))) throw error;
	throw new SkillImportFailedError(error, skills);
}

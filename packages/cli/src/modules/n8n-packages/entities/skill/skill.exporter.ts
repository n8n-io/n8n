import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';

import {
	SkillAccessService,
	SkillService,
	skillScopeOf,
	type SkillAvailability,
	type SkillRef,
	type SkillTarget,
} from '@n8n/backend-module-skills';

import { projectScopedDirectory, writeManifestEntry } from '../../io/manifest-entry';
import type { PackageWriter } from '../../io/package-writer';
import type { ManifestEntry } from '../../spec/manifest.schema';
import { serializedSkillSchema, type PackageSkill } from '../../spec/serialized/skill.schema';
import {
	serializedVersionedSkillSchema,
	type SerializedSkillSnapshot,
} from '../../spec/serialized/skill-snapshot.schema';
import { PackageExportBlockedError } from '../package-export.errors';

export interface SkillExportRequest {
	user: User;
	writer: PackageWriter;
	/** The exported Agents and the skills they reference. */
	agents: Array<{ projectId: string; skills: SkillRef[] }>;
	/** Skills selected without an Agent. */
	skillIds?: string[];
	/** Project package targets. Without them, every skill goes to the top-level `skills/`. */
	projectTargetsById?: Map<string, string>;
	/** Writes the n8n Assistant and MCP client availability of each Skill. This needs format 3. */
	includeAvailability?: boolean;
}

type SelectedSkill = {
	target: SkillTarget;
	availability: SkillAvailability;
	currentVersionId?: string;
	snapshots: Map<string, SerializedSkillSnapshot>;
};

/**
 * Writes only the saved versions that the selection needs. Snapshots (format 3) are needed
 * only when an exported Agent pins a Skill version or the caller asks for Skill availability.
 * Otherwise each Skill is written at its current version in the format 1 and 2 shape, so older
 * destinations can still import it.
 */
@Service()
export class SkillExporter {
	constructor(
		private readonly skillService: SkillService,
		private readonly skillAccess: SkillAccessService,
	) {}

	async export(request: SkillExportRequest) {
		const refs: SkillRef[] = [
			...(request.skillIds ?? []).map((id) => ({ id })),
			...request.agents.flatMap(({ skills }) => skills),
		];
		const entries: ManifestEntry[] = [];
		const snapshotIds = new Map<string, string>();
		const includeAvailability = request.includeAvailability === true;
		const withSnapshots =
			refs.length > 0 &&
			(includeAvailability ||
				request.agents.some(({ skills }) => skills.some(({ versionId }) => versionId)));
		if (refs.length === 0) return { entries, snapshotIds, withSnapshots };
		const { latest, pinned } = await this.skillService.findForExport(
			[...new Set(refs.filter((ref) => !ref.versionId).map(({ id }) => id))],
			[...new Set(refs.flatMap(({ versionId }) => versionId ?? []))],
		);
		const canRead = await this.skillAccess.accessCheck(request.user, 'read');
		const skills = new Map<string, SelectedSkill>();
		const agentProjects = new Map<string, Set<string>>();
		for (const agent of request.agents) {
			for (const { id } of agent.skills) {
				const projects = agentProjects.get(id) ?? new Set<string>();
				projects.add(agent.projectId);
				agentProjects.set(id, projects);
			}
		}
		for (const { id, versionId } of refs) {
			const row = versionId ? pinned.get(versionId) : latest.get(id);
			if (!row || row.id !== id || !canRead(row.target)) {
				throw new PackageExportBlockedError(
					`Skill "${id}" or its selected version could not be read. Check access to the Skill and select an available version, or remove it from the export.`,
				);
			}
			if (
				row.target.projectId !== null &&
				[...(agentProjects.get(id) ?? [])].some((projectId) => projectId !== row.target.projectId)
			) {
				throw new PackageExportBlockedError(
					'An Agent uses a Skill from another project. Attach a Skill from its own project, or a Global Skill, and export again.',
				);
			}
			const skill: SelectedSkill = skills.get(id) ?? {
				target: row.target,
				availability: {
					availableToAssistant: row.availableToAssistant,
					availableToMCP: row.availableToMCP,
				},
				snapshots: new Map(),
			};
			if (!versionId) skill.currentVersionId = row.snapshotId;
			skill.snapshots.set(row.snapshotId, {
				versionId: row.snapshotId,
				skill: row.skill,
				frontmatter: row.frontmatter,
			});
			snapshotIds.set(row.versionId, row.snapshotId);
			skills.set(id, skill);
		}
		for (const [id, skill] of skills) {
			const serialized = serializeSkill(id, skill, withSnapshots, includeAvailability);
			const ownerProjectId = skill.target.projectId ?? undefined;
			if (
				request.skillIds?.includes(id) &&
				ownerProjectId &&
				request.projectTargetsById?.size &&
				!request.projectTargetsById.has(ownerProjectId)
			) {
				throw new PackageExportBlockedError(
					'A selected Skill belongs to a project outside this export.',
				);
			}
			const directory = projectScopedDirectory(
				'skills',
				ownerProjectId,
				request.projectTargetsById,
			);
			entries.push(
				await writeManifestEntry(
					request.writer,
					'skills',
					directory,
					{
						id,
						name: (
							skill.snapshots.get(skill.currentVersionId ?? '') ?? [...skill.snapshots.values()][0]
						).skill.name,
					},
					serialized,
				),
			);
		}
		return { entries, snapshotIds, withSnapshots };
	}
}

function serializeSkill(
	id: string,
	skill: SelectedSkill,
	withSnapshots: boolean,
	includeAvailability: boolean,
): PackageSkill {
	const scope = skillScopeOf(skill.target);
	if (withSnapshots) {
		return serializedVersionedSkillSchema.parse({
			id,
			scope,
			currentVersionId: skill.currentVersionId,
			snapshots: [...skill.snapshots.values()],
			...(includeAvailability ? skill.availability : {}),
		});
	}
	// Without pins, every reference is a follower or a direct selection of the current version.
	const current = skill.snapshots.get(skill.currentVersionId ?? '');
	if (!current) {
		throw new UnexpectedError('A Skill without pins has no current version to export', {
			extra: { skillId: id },
		});
	}
	return serializedSkillSchema.parse({
		id,
		scope,
		skill: current.skill,
		frontmatter: current.frontmatter,
	});
}

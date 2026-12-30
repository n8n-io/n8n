import { skillNameKey } from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

import {
	SkillAccessService,
	SkillService,
	type SkillAvailability,
	type SkillRef,
	type SkillTarget,
} from '@n8n/backend-module-skills';

import { isAgentSkillPromotionsEnabled } from '../../agent-skill-promotions-flag';
import { projectScopedDirectory, writeSkillManifestEntry } from '../../io/manifest-entry';
import type { PackageWriter } from '../../io/package-writer';
import type { ManifestEntry } from '../../spec/manifest.schema';
import {
	packageSkillName,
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
	/** Project package targets. Without them, all Skills go to `skills/`. */
	projectTargetsById?: Map<string, string>;
}

type SelectedSkill = {
	target: SkillTarget;
	availability: SkillAvailability;
	currentVersionId?: string;
	snapshots: Map<string, SerializedSkillSnapshot>;
};

/** Writes only the saved versions that the selection needs. */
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
		const includeAvailability = isAgentSkillPromotionsEnabled();
		if (refs.length === 0) return { entries, snapshotIds };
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
			if (row.skill.name !== row.skill.name.trim()) {
				throw new PackageExportBlockedError(
					`Skill "${id}" has a name with leading or trailing whitespace. Remove the whitespace and select the corrected version before exporting again.`,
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
		const looseNames = new Map<string, string>();
		const files = Array.from(skills, ([id, skill]) => {
			const serialized = serializeSkill(id, skill, includeAvailability);
			if (!request.projectTargetsById?.size) {
				const name = packageSkillName(serialized);
				const key = skillNameKey(name);
				const previous = looseNames.get(key);
				if (previous) {
					throw new PackageExportBlockedError(
						`Skills "${previous}" and "${id}" have the same name "${name}". Rename one Skill or export them separately.`,
					);
				}
				looseNames.set(key, id);
			}
			const ownerProjectId = skill.target.projectId ?? undefined;
			if (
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
			return { directory, serialized };
		});
		for (const { directory, serialized } of files) {
			entries.push(await writeSkillManifestEntry(request.writer, directory, serialized));
		}
		return { entries, snapshotIds };
	}
}

function serializeSkill(id: string, skill: SelectedSkill, includeAvailability: boolean) {
	return serializedVersionedSkillSchema.parse({
		id,
		currentVersionId: skill.currentVersionId,
		snapshots: [...skill.snapshots.values()],
		...(includeAvailability ? skill.availability : {}),
	});
}

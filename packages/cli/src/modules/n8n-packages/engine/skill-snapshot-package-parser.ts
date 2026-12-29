import { BadRequestError } from '@n8n/errors';

import { entityFilePath, skillPlacement } from '../io/manifest-entry';
import type { PackageReader } from '../io/package-reader';
import { readSkillFiles, readSnapshotFile } from '../io/skill-files';
import {
	packageManifestSchema,
	type ManifestEntry,
	type PackageManifest,
} from '../spec/manifest.schema';
import type { SerializedVersionedSkill } from '../spec/serialized/skill-snapshot.schema';
import {
	serializedVersionedAgentSchema,
	type SerializedVersionedAgent,
} from '../spec/serialized/versioned-agent.schema';

/** Validate snapshot identities and Agent references before planning writes. */
export async function parseSkillSnapshotPackage(reader: PackageReader) {
	const parsedManifest = packageManifestSchema.safeParse(await reader.readManifest());
	if (!parsedManifest.success) {
		throw BadRequestError.wrap(
			'Package snapshot manifest failed validation.',
			parsedManifest.error,
		);
	}
	const manifest = parsedManifest.data;
	const skills = await readSkills(reader, manifest);
	const agents = await readAgents(reader, manifest.agents);
	validateSkillSnapshotReferences(manifest, skills, agents);
	return { manifest, skills, agents };
}

export async function readSkillSnapshots(
	reader: PackageReader,
	manifest: PackageManifest,
	looseScope?: SerializedVersionedSkill['scope'],
) {
	const skills = await readSkills(reader, manifest, looseScope);
	validateSkillSnapshotReferences(manifest, skills, []);
	return skills;
}

export function validateSkillSnapshotReferences(
	manifest: PackageManifest,
	skills: SerializedVersionedSkill[],
	agents: Array<Pick<SerializedVersionedAgent, 'id' | 'config'>>,
) {
	const snapshotsBySkillId = new Map(
		skills.map(({ id, currentVersionId, snapshots }) => [
			id,
			{ currentVersionId, versionIds: new Set(snapshots.map(({ versionId }) => versionId)) },
		]),
	);

	for (const id of manifest.selectedSkillIds ?? []) {
		if (!snapshotsBySkillId.get(id)?.currentVersionId) {
			throw new BadRequestError(`Selected Skill "${id}" has no current snapshot.`);
		}
	}
	for (const agent of agents) {
		for (const ref of agent.config?.skills ?? []) {
			const skill = snapshotsBySkillId.get(ref.id);
			if (!skill) {
				throw new BadRequestError(`Agent "${agent.id}" references missing Skill "${ref.id}".`);
			}
			const versionId = ref.versionId ?? skill.currentVersionId;
			if (!versionId) {
				throw new BadRequestError(
					`Agent "${agent.id}" follows Skill "${ref.id}" with no current snapshot.`,
				);
			}
			if (!skill.versionIds.has(versionId)) {
				throw new BadRequestError(
					`Agent "${agent.id}" references a missing snapshot in Skill "${ref.id}".`,
				);
			}
		}
	}
}

async function readSkills(
	reader: PackageReader,
	manifest: PackageManifest,
	looseScope?: SerializedVersionedSkill['scope'],
) {
	const skills: SerializedVersionedSkill[] = [];
	for (const entry of manifest.skills ?? []) {
		const placement = skillPlacement(entry.target, manifest.projects, looseScope);
		const skill = await readSkillFiles(reader, entry.target);
		if (skill.id !== entry.id) {
			throw new BadRequestError(
				`Skill metadata ID at ${entry.target} does not match the manifest.`,
			);
		}
		skills.push({ ...skill, ...placement });
	}
	return skills;
}

async function readAgents(reader: PackageReader, entries: ManifestEntry[] = []) {
	const values: SerializedVersionedAgent[] = [];
	for (const entry of entries) {
		const path = entityFilePath('agents', entry.target);
		const agent = await readSnapshotFile(reader, path, serializedVersionedAgentSchema);
		if (agent.id !== entry.id) {
			throw new BadRequestError(`Package file ID at ${path} does not match the manifest.`);
		}
		values.push(agent);
	}
	return values;
}

export type ParsedSkillSnapshotPackage = Awaited<ReturnType<typeof parseSkillSnapshotPackage>>;

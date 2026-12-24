import { BadRequestError } from '@n8n/errors';
import { jsonParse } from 'n8n-workflow';
import type { z } from 'zod';

import { entityFilePath, skillPlacement } from '../io/manifest-entry';
import type { PackageReader } from '../io/package-reader';
import {
	packageManifestSchema,
	type ManifestEntry,
	type PackageManifest,
} from '../spec/manifest.schema';
import {
	serializedVersionedSkillSchema,
	type SerializedVersionedSkill,
} from '../spec/serialized/skill-snapshot.schema';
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
	const skills = await readSnapshotFiles(reader, manifest);
	const agents = await readEntries(
		reader,
		'agents',
		manifest.agents,
		serializedVersionedAgentSchema,
	);
	validateSkillSnapshotReferences(manifest, skills, agents);
	return { manifest, skills, agents };
}

export async function readSkillSnapshots(reader: PackageReader, manifest: PackageManifest) {
	const skills = await readSnapshotFiles(reader, manifest);
	validateSkillSnapshotReferences(manifest, skills, []);
	return skills;
}

async function readSnapshotFiles(reader: PackageReader, manifest: PackageManifest) {
	const entries = manifest.skills ?? [];
	const files = await readEntries(reader, 'skills', entries, serializedVersionedSkillSchema);
	return files.map((file, index) => ({
		...file,
		...skillPlacement(entries[index].target, manifest.projects),
	}));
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

async function readEntries<T extends { id: string }>(
	reader: PackageReader,
	kind: 'agents' | 'skills',
	entries: ManifestEntry[] = [],
	schema: z.ZodType<T>,
): Promise<T[]> {
	const values: T[] = [];
	for (const entry of entries) {
		const path = entityFilePath(kind, entry.target);
		const file = await reader.readFile(path);
		let raw: unknown;
		try {
			raw = jsonParse<unknown>(file.toString('utf-8'));
		} catch (cause) {
			throw BadRequestError.wrap(`Package file at ${path} is not valid JSON.`, cause);
		}
		const result = schema.safeParse(raw);
		if (!result.success) {
			throw BadRequestError.wrap(`Package file at ${path} failed schema validation.`, result.error);
		}
		if (result.data.id !== entry.id) {
			throw new BadRequestError(`Package file ID at ${path} does not match the manifest.`);
		}
		values.push(result.data);
	}
	return values;
}

export type ParsedSkillSnapshotPackage = Awaited<ReturnType<typeof parseSkillSnapshotPackage>>;

import {
	hasSkillInstructions,
	SKILL_INSTRUCTIONS_REQUIRED_MESSAGE,
	type AgentSkill,
	type SkillVersionNote,
} from '@n8n/api-types';
import { ConflictError, UnexpectedError, UserError } from '@n8n/errors';
import { validate as isUuid } from 'uuid';

import type { SkillFrontmatter } from '../database/entities/skill-version.entity';
import {
	rowContent,
	toSkillContent,
	trimmedName,
	type ResolvedSkillRow,
	type SkillTarget,
} from './skill-content';
import { skillContentHash, type SkillContent } from './skill-content-hash';

export type SkillImportSnapshot = {
	originVersionId: string;
	skill: AgentSkill;
	frontmatter: SkillFrontmatter | null;
};

export type SkillSnapshotImportInput = {
	skillId: string;
	/** The scope checked by the import plan. */
	target: SkillTarget;
	snapshots: SkillImportSnapshot[];
} & (
	| { expectedVersionId: null; current: { originVersionId: string } }
	| { expectedVersionId: string; current: 'keep' | { originVersionId: string } }
);

export type SkillSnapshotMapping = {
	versionId: string;
	version: number;
	contentHash: string;
};

export type SkillSnapshotImportResult = {
	/** Canonical lowercase UUIDs mapped to local versions within this Skill. */
	mappings: Map<string, SkillSnapshotMapping>;
	addedVersionIds: string[];
	preservationVersionId: string | null;
	currentVersionId: string;
	/** A caller with an outer transaction refreshes these Agents after commit. */
	followingAgentIds: string[];
};

export function normalizeSkillSnapshotId(id: string): string {
	if (!isUuid(id))
		throw new UserError('A skill version ID is invalid. Export the package again and retry.');
	return id.toLowerCase();
}

export function prepareSkillSnapshotImport(input: SkillSnapshotImportInput) {
	const expectedVersionId =
		input.expectedVersionId === null ? null : normalizeSkillSnapshotId(input.expectedVersionId);
	const selectedId =
		input.current === 'keep' ? null : normalizeSkillSnapshotId(input.current.originVersionId);
	if (selectedId === null && expectedVersionId === null)
		throw new UserError('Choose a current version before importing this new skill.');
	const snapshots = new Map<string, SkillContent>();
	for (const snapshot of input.snapshots) {
		const id = normalizeSkillSnapshotId(snapshot.originVersionId);
		if (snapshots.has(id))
			throw new UserError(
				'The package includes the same skill version more than once. Export it again and retry.',
			);
		// Names are immutable content. Reject padding instead of changing the snapshot's hash.
		if (trimmedName(snapshot.skill.name) !== snapshot.skill.name) {
			throw new UserError(
				'The skill name starts or ends with spaces. Correct the name in the source and export it again.',
			);
		}
		if (!hasSkillInstructions(snapshot.skill.instructions))
			throw new UserError(SKILL_INSTRUCTIONS_REQUIRED_MESSAGE);
		snapshots.set(id, toSkillContent(snapshot.skill, snapshot.frontmatter));
	}
	if (selectedId !== null && !snapshots.has(selectedId))
		throw new UserError(
			'The package is missing the selected skill version. Export it again with that version included.',
		);
	return { snapshots, selectedId, expectedVersionId };
}

type SnapshotWrite = {
	content: SkillContent;
	version: number;
	originVersionId: string | null;
	versionNote: SkillVersionNote;
};

/** Decide all writes from the state read under the edit lock. This does no I/O. */
export function planSkillSnapshotWrites(
	{ snapshots, selectedId }: ReturnType<typeof prepareSkillSnapshotImport>,
	latest: ResolvedSkillRow | undefined,
	mappings: ReadonlyMap<string, SkillSnapshotMapping>,
) {
	const chosen = selectedId === null ? latest && rowContent(latest) : snapshots.get(selectedId);
	if (!chosen)
		throw new UserError(
			'The package is missing the selected skill version. Export it again with that version included.',
		);
	const writes: SnapshotWrite[] = [];
	let version = latest?.version.version ?? 0;
	let lastHash = latest?.version.contentHash;
	// A new selected snapshot goes last, so it needs no preservation copy.
	const ordered = [...snapshots].sort(
		([a], [b]) => Number(a === selectedId) - Number(b === selectedId),
	);
	for (const [identity, content] of ordered) {
		const mapped = mappings.get(identity);
		const hash = skillContentHash(content);
		// Rewritten workflow bindings must still match the first immutable import.
		if (mapped && mapped.contentHash !== hash)
			throw new ConflictError(
				'This skill version differs from the copy already imported. Review the import conflict before retrying.',
			);
		if (mapped) continue;
		writes.push({
			content,
			version: ++version,
			originVersionId: identity,
			versionNote: { system: { type: 'imported' } },
		});
		lastHash = hash;
	}
	if (lastHash !== skillContentHash(chosen)) {
		const previousVersion =
			selectedId === null ? latest?.version.version : mappings.get(selectedId)?.version;
		if (previousVersion === undefined)
			throw new UnexpectedError('The chosen snapshot has no local version');
		writes.push({
			content: chosen,
			version: version + 1,
			originVersionId: null,
			versionNote: { system: { type: 'import-kept-current', previousVersion } },
		});
	}
	return { chosen, writes };
}

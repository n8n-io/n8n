import type { AgentSkill } from '@n8n/api-types';

import type { SkillFrontmatter } from '../database/entities/skill-version.entity';
import type { SkillTarget } from './skill-content';

export type SkillImportSnapshot = {
	originVersionId: string;
	skill: AgentSkill;
	frontmatter: SkillFrontmatter | null;
};

export type SkillSnapshotImport = {
	skillId: string;
	/** The scope checked by the import plan. */
	target: SkillTarget;
	/** Null means that the plan creates a new Skill. */
	expectedVersionId: string | null;
	snapshots: SkillImportSnapshot[];
	current: 'keep' | { originVersionId: string };
};

export type SkillSnapshotMapping = {
	versionId: string;
	version: number;
	contentHash: string;
};

export type SkillSnapshotImportResult = {
	/** Source identities mapped to local versions within this Skill. */
	mappings: Map<string, SkillSnapshotMapping>;
	addedVersionIds: string[];
	preservationVersionId: string | null;
	currentVersionId: string;
	/** A caller with an outer transaction refreshes these Agents after commit. */
	followingAgentIds: string[];
};

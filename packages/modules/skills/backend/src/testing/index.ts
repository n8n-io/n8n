// Fixtures for tests outside the skills package. The `SkillUsage` fake and its contract cases
// let both sides of the agents boundary test against the same rules. The internals at the end
// serve the cli integration tests that need the REST test server, agents or credentials.
import { Container } from '@n8n/di';
import { generateNanoId } from '@n8n/utils/generate-nano-id';

import type { SkillSource } from '../database/entities/skill.entity';
import { SkillRepository } from '../database/repositories/skill.repository';
import type { SkillContent } from '../utils/skill-content-hash';

export { skillContentHash, type SkillContent } from '../utils/skill-content-hash';
export { toSkillContent } from '../utils/skill-content';
export { FakeSkillUsage } from './skill-usage.fake';
export { SkillSourceRequestError } from '../errors/skill-source-request.error';
export { SkillSyncedError } from '../errors/skill-synced.error';
export { linkSkill } from './skill-source-fixtures';
export { FakeGitHub } from './fake-github';
export { InMemoryPagesStore } from './in-memory-pages-store';
export { InMemorySkillSourceClient } from './in-memory-skill-source-client';
export {
	describeSkillUsageContract,
	type SeededSkillUsageWorld,
	type SkillUsageSubject,
	type SkillUsageWorld,
} from './skill-usage.contract';

export type SkillFixture = {
	id?: string;
	projectId?: string | null;
	source?: SkillSource;
	createdById?: string | null;
	content?: Partial<SkillContent>;
};

const defaultContent = (content: Partial<SkillContent> = {}): SkillContent => ({
	name: 'Brand voice',
	description: 'Write in our voice',
	instructions: 'Use short sentences.',
	frontmatter: null,
	files: [],
	...content,
});

/** Creates a skill with its v1. */
export async function createSkill(
	fixture: SkillFixture = {},
): Promise<{ id: string; versionId: string }> {
	const id = fixture.id ?? `skill_${generateNanoId()}`;
	const versionId = await Container.get(SkillRepository).createSkill(
		{
			id,
			target: { projectId: fixture.projectId ?? null },
			source: fixture.source ?? 'ui',
			createdById: fixture.createdById ?? null,
		},
		defaultContent(fixture.content),
	);
	return { id, versionId };
}

/** Saves the next version of a skill. */
export async function createSkillVersion(
	skillId: string,
	content: Partial<SkillContent> = {},
	createdById: string | null = null,
): Promise<{ versionId: string; version: number }> {
	const skills = Container.get(SkillRepository);
	const version = await skills.nextVersionNumber(skillId);
	const versionId = await skills.insertSavedVersion(
		skillId,
		version,
		defaultContent(content),
		createdById,
	);
	return { versionId, version };
}

export async function findSkill(id: string) {
	const [skill] = await Container.get(SkillRepository).findByIds([id]);
	if (!skill) return null;
	const { projectId, source, availableToAssistant, createdById } = skill;
	return { id, projectId, source, availableToAssistant, createdById };
}

/** Every saved version of one skill, oldest first. */
export async function findSkillVersions(skillId: string) {
	const [, versions] = await Container.get(SkillRepository).findAllRows();
	return versions
		.filter((version) => version.skillId === skillId)
		.sort((a, b) => a.version - b.version)
		.map(({ id, version, instructions, originVersionId, versionNote }) => ({
			id,
			version,
			instructions,
			originVersionId,
			versionNote,
		}));
}

export async function findSkillAvailability(id: string) {
	const [skill] = await Container.get(SkillRepository).findByIds([id]);
	if (!skill) return null;
	const { availableToAssistant, availableToMCP } = skill;
	return { availableToAssistant, availableToMCP };
}

export async function findSkillIds(filter: { source?: SkillSource } = {}): Promise<string[]> {
	return await Container.get(SkillRepository).findAllIds(filter);
}

export async function findLatestSkillVersion(skillId: string) {
	const row = (await Container.get(SkillRepository).findLatestSaved([skillId])).get(skillId);
	if (!row) return null;
	const { id, version, name, description, instructions, frontmatter, sourceRevision } = row.version;
	const files = row.files.map(({ path, content }) => ({ path, content }));
	return { id, version, name, description, instructions, frontmatter, sourceRevision, files };
}

/** Every row of the skill tables, in a fixed order, to compare before and after a run. */
export async function readSkillTables(): Promise<unknown[]> {
	return await Container.get(SkillRepository).findAllRows();
}

/** Deletes one skill. Its versions, files, agent refs and pins go by cascade. */
export async function deleteSkill(id: string): Promise<void> {
	await Container.get(SkillRepository).deleteSkill(id);
}

/** Moves one skill to another project, or to the instance with `null`. */
export async function moveSkill(id: string, projectId: string | null): Promise<void> {
	await Container.get(SkillRepository).updateTarget(id, { projectId });
}

export async function deleteAllSkills(): Promise<void> {
	await Container.get(SkillRepository).deleteAll();
}

// Internals for the cli integration tests.
export { SkillSyncSettingsController } from '../controllers/skill-sync-settings.controller';
export { Skill } from '../database/entities/skill.entity';
export { SkillSourceConnection } from '../database/entities/skill-source-connection.entity';
export { SkillSourceLink } from '../database/entities/skill-source-link.entity';
export { SkillVersion } from '../database/entities/skill-version.entity';
export { SkillRepository, type SkillVisibility } from '../database/repositories/skill.repository';
export { SkillSourceRepository } from '../database/repositories/skill-source.repository';
export { SkillSourceNotFoundError } from '../errors/skill-source-not-found.error';
export { SkillSourceReadError } from '../errors/skill-source-read.error';
export { SkillSourceBackoff } from '../services/skill-source-backoff';
export { SkillSourceCheckTask } from '../services/skill-source-check.task';
export type { SkillSourceAction } from '../services/skill-source.policy';
export { SkillSourceToolBudget } from '../services/skill-source-tool-budget';
export { SkillSyncService } from '../services/skill-sync.service';
export { SkillSyncSettingsService } from '../services/skill-sync-settings.service';
export { SkillsTelemetry } from '../services/skills-telemetry.service';
export { GitHubSkillSourceClient } from '../sources/github/github-skill-source-client';
export { type RemoteSkillRef, skillSourceIdentityKey } from '../sources/skill-source-client';
export { SkillSourceClientRegistry } from '../sources/skill-source-client-registry.service';
export { rowContent } from '../utils/skill-content';
export { SKILL_PREVIEW_MAX_LENGTH } from '../utils/skill-preview';
export type { SkillImportSnapshot } from '../utils/skill-snapshot-import';

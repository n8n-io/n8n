// Fixtures for tests of synced skills: a source and the link that makes a skill synced.
import { Container } from '@n8n/di';
import { randomUUID } from 'node:crypto';

import { SkillSourceRepository } from '../database/repositories/skill-source.repository';

/** Makes the skill a synced skill of a new GitHub source in its scope. Answers the source id. */
export async function linkSkill(
	skillId: string,
	scope: { projectId: string | null; createdById: string },
	pending: { pendingContentHash?: string } = {},
): Promise<string> {
	const sourceId = randomUUID();
	await Container.get(SkillSourceRepository).insertConnected({
		id: sourceId,
		type: 'github',
		locator: { owner: 'acme', repository: `skills-${sourceId}`, branch: 'main', path: '' },
		identityKey: `github:github.com/acme/skills-${sourceId}`,
		projectId: scope.projectId,
		credentialId: null,
		createdById: scope.createdById,
		probeCursor: null,
	});
	await Container.get(SkillSourceRepository).insertImported({
		skillId,
		sourceId,
		remoteRef: { path: `skills/${skillId}` },
		baseRevision: 'a'.repeat(40),
		baseContentHash: 'hash',
		skippedFiles: [],
	});
	if (pending.pendingContentHash) {
		await Container.get(SkillSourceRepository).setPendingContentHashForFixture(
			skillId,
			pending.pendingContentHash,
		);
	}
	return sourceId;
}

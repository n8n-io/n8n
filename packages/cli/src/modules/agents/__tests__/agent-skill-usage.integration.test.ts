import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { packagedModules } from '@/modules/modules.manifest';
import { createAgent } from '@test-integration/db/agents';
import { createMember } from '@test-integration/db/users';
import { randomUUID } from 'node:crypto';

import {
	createSkill,
	createSkillVersion,
	deleteAllSkills,
	describeSkillUsageContract,
	type SkillUsageWorld,
} from '@n8n/backend-module-skills/testing';

import { AgentSkillUsage } from '../agent-skill-usage';
import { AgentHistory } from '../entities/agent-history.entity';
import { AgentPublishHistoryRepository } from '../repositories/agent-publish-history.repository';
import { AgentSkillRepository } from '../repositories/agent-skill.repository';
import { AgentRepository } from '../repositories/agent.repository';

/** Writes a world into the agent and skill tables, with fresh ids. */
async function seed(world: SkillUsageWorld) {
	const agents = Container.get(AgentRepository);
	const histories = Container.get(DataSource).getRepository(AgentHistory);
	const publications = Container.get(AgentPublishHistoryRepository);
	const agentSkills = Container.get(AgentSkillRepository);

	const projectIds = new Map<string, string>();
	for (const key of new Set(world.agents.map((agent) => agent.project))) {
		projectIds.set(key, (await createTeamProject(`Project ${key}`)).id);
	}
	const agentIds = new Map<string, string>();
	for (const { key, name, project } of world.agents) {
		const agent = await createAgent({
			id: randomUUID(),
			name,
			projectId: projectIds.get(project) as string,
			integrations: [],
			tools: {},
			versionId: randomUUID(),
		});
		agentIds.set(key, agent.id);
	}
	const skillIds = new Map<string, string>();
	const versionIds = new Map<string, string>();
	for (const { key, versions } of world.skills) {
		const [first, ...later] = versions;
		const { id, versionId } = await createSkill({ content: { name: first } });
		skillIds.set(key, id);
		versionIds.set(`${key}@1`, versionId);
		for (const name of later) {
			const saved = await createSkillVersion(id, { name });
			versionIds.set(`${key}@${saved.version}`, saved.versionId);
		}
	}

	const ids = {
		projectId: (key: string) => required(projectIds, key),
		agentId: (key: string) => required(agentIds, key),
		skillId: (key: string) => required(skillIds, key),
	};
	const versionId = (skill: string, version: number) => required(versionIds, `${skill}@${version}`);

	for (const agent of world.agents) {
		const refs = (world.drafts ?? []).filter((ref) => ref.agent === agent.key);
		if (refs.length === 0) continue;
		await agentSkills.replaceDependencies(
			ids.agentId(agent.key),
			refs.map((ref) => ({
				skillId: ids.skillId(ref.skill),
				versionId: ref.version === undefined ? undefined : versionId(ref.skill, ref.version),
			})),
		);
	}
	const publisher = world.publishes?.length ? await createMember() : undefined;
	for (const publish of world.publishes ?? []) {
		const agentId = ids.agentId(publish.agent);
		const agentVersionId = randomUUID();
		await histories.save(histories.create({ versionId: agentVersionId, agentId, author: 'Test' }));
		await agentSkills.insertPins(
			publish.pins.map((pin) => ({
				agentVersionId,
				skillId: ids.skillId(pin.skill),
				skillVersionId: versionId(pin.skill, pin.version),
			})),
		);
		// A version counts as published once it has an activation record.
		if (publisher) await publications.record(agentId, agentVersionId, 'activated', publisher, {});
		// Publishes come oldest first, so the last one stays active.
		await agents.update({ id: agentId }, { activeVersionId: agentVersionId });
	}
	return ids;
}

function required(ids: Map<string, string>, key: string): string {
	const id = ids.get(key);
	if (!id) throw new Error(`No id for "${key}" in the seeded world`);
	return id;
}

describe('AgentSkillUsage', () => {
	beforeAll(async () => {
		await testModules.loadModules(['skills', 'agents'], packagedModules);
		await testDb.init();
	});

	afterEach(async () => {
		// Agent rows cascade to their history, pins and dependency rows.
		await Container.get(AgentRepository).delete({});
		await deleteAllSkills();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describeSkillUsageContract(() => ({ usage: Container.get(AgentSkillUsage), seed }));
});

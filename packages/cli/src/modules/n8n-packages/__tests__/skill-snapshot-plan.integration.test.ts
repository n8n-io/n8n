import { ModuleRegistry } from '@n8n/backend-common';
import { PostHogClient } from '@n8n/backend-services';
import { createTeamProject, mockInstance, testDb, testModules } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';

import { SkillUsageProxy } from '@/modules/skills';
import {
	createSkill,
	createSkillVersion,
	deleteAllSkills,
	FakeSkillUsage,
	readSkillTables,
} from '@/modules/skills/testing';
import { createOwner } from '@test-integration/db/users';

import {
	SkillSnapshotPlanner,
	type SnapshotPlanRequest,
} from '../entities/skill/skill-snapshot-plan';

mockInstance(PostHogClient);
const usage = new FakeSkillUsage();
let owner: User;
let projectId: string;
let planner: SkillSnapshotPlanner;
const oldId = '11111111-1111-4111-8111-111111111111';
const newId = '22222222-2222-4222-8222-222222222222';

beforeAll(async () => {
	await testModules.loadModules(['skills', 'agents']);
	await testDb.init();
	Container.get(SkillUsageProxy).register(usage);
	owner = await createOwner();
	projectId = (await createTeamProject('Destination', owner)).id;
	planner = Container.get(SkillSnapshotPlanner);
}, 60_000);

beforeEach(async () => {
	Container.get(ModuleRegistry).settings.set('agents', { enabled: true });
	await deleteAllSkills();
	await usage.seed({ agents: [], skills: [] });
});

afterAll(async () => {
	await testDb.terminate();
});

const snapshot = (versionId: string, name: string) => ({
	versionId,
	skill: { name, description: '', instructions: 'Instructions.' },
	frontmatter: null,
});

function request(localId: string): SnapshotPlanRequest {
	const skill = {
		id: 'source',
		scope: 'project' as const,
		currentVersionId: newId,
		snapshots: [snapshot(oldId, 'Archive'), snapshot(newId, 'Current')],
	};
	return {
		skills: [{ localId, target: { projectId }, skill }],
		agents: [{ id: 'imported', projectId, refs: [{ id: 'source', versionId: oldId }] }],
		conflictPolicy: 'skip',
	};
}

it('previews real writes without changing tables, then rejects a stale review', async () => {
	const skill = await createSkill({ projectId, content: { name: 'Production' } });
	await createSkill({ projectId, content: { name: 'Archive' } });
	const before = await readSkillTables();
	const plan = await planner.plan(owner, request(skill.id));
	expect(plan.issues).toEqual([]);
	expect(plan.items[0].preview).toEqual({
		name: 'Production',
		followingAgentIds: [],
		mappings: new Map(),
		addedSnapshots: [
			{ originVersionId: oldId, version: 2 },
			{ originVersionId: newId, version: 3 },
		],
		preservationCopy: { system: { type: 'import-kept-current', previousVersion: 1 } },
	});
	await planner.recheck(owner, plan);
	expect(await readSkillTables()).toEqual(before);
	await createSkillVersion(skill.id, { name: 'Production', instructions: 'Local edit.' });
	await expect(planner.recheck(owner, plan)).rejects.toThrow('changed after planning');
});

it('validates affected followers against all chosen final names', async () => {
	const first = await createSkill({ projectId, id: 'first', content: { name: 'First' } });
	const second = await createSkill({ id: 'second', content: { name: 'Current' } });
	await usage.seed({
		agents: [{ key: 'follower', name: 'Follower', project: projectId }],
		skills: [
			{ key: first.id, versions: ['First'] },
			{ key: second.id, versions: ['Current'] },
		],
		drafts: [
			{ agent: 'follower', skill: first.id },
			{ agent: 'follower', skill: second.id },
		],
	});
	const input = request(first.id);
	input.conflictPolicy = 'new-version';
	expect((await planner.plan(owner, input)).issues[0].message).toBe(
		'The chosen current name conflicts with another Skill used by a destination follower.',
	);
	input.skills.push({
		localId: second.id,
		target: { projectId: null },
		skill: {
			id: 'second',
			scope: 'instance',
			currentVersionId: newId,
			snapshots: [snapshot(newId, 'Renamed')],
		},
	});
	expect((await planner.plan(owner, input)).issues).toEqual([]);
});

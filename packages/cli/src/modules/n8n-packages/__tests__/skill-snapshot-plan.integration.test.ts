import { ModuleRegistry } from '@n8n/backend-common';
import { InstanceWriteAccessService, PostHogClient } from '@n8n/backend-services';
import { createTeamProject, mockInstance, testDb, testModules } from '@n8n/backend-test-utils';
import { TransactionRunner, type User } from '@n8n/db';
import { Container } from '@n8n/di';

import { SkillService, SkillUsageProxy } from '@n8n/backend-module-skills';
import {
	createSkill,
	createSkillVersion,
	deleteAllSkills,
	FakeSkillUsage,
	readSkillTables,
} from '@n8n/backend-module-skills/testing';
import { packagedModules } from '@/modules/modules.manifest';
import { createOwner, createUser } from '@test-integration/db/users';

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
	await testModules.loadModules(['skills', 'agents'], packagedModules);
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

afterEach(() => Container.get(InstanceWriteAccessService).setReadOnly(false));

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
		addedSnapshots: [{ originVersionId: oldId, version: 2 }],
		preservationCopy: { system: { type: 'import-kept-current', previousVersion: 1 } },
	});
	await Container.get(TransactionRunner).run(
		{},
		async (ctx) => await planner.recheck(owner, plan, ctx),
	);
	expect(await readSkillTables()).toEqual(before);
	await createSkillVersion(skill.id, { name: 'Production', instructions: 'Local edit.' });
	await expect(
		Container.get(TransactionRunner).run(
			{},
			async (ctx) => await planner.recheck(owner, plan, ctx),
		),
	).rejects.toThrow('changed after planning');
});

it.each([false, true])(
	'keeps current content without writes in read-only mode (follower: %s)',
	async (follower) => {
		const skill = await createSkill({ content: { name: 'Production' } });
		const input = request(skill.id);
		input.skills[0].target = { projectId: null };
		input.skills[0].skill.scope = 'instance';
		input.agents = follower ? [{ id: 'imported', projectId, refs: [{ id: 'source' }] }] : [];
		const member = await createUser();
		const before = await readSkillTables();
		Container.get(InstanceWriteAccessService).setReadOnly(true);
		const plan = await planner.plan(member, input);
		expect(plan.issues).toEqual([]);
		expect(plan.items[0].preview).toMatchObject({ addedSnapshots: [], preservationCopy: null });
		expect(await readSkillTables()).toEqual(before);
	},
);

it('keeps the source current snapshot when an Agent pins it', async () => {
	const skill = await createSkill({ projectId, content: { name: 'Production' } });
	const input = request(skill.id);
	input.agents.push({ id: 'current-pin', projectId, refs: [{ id: 'source', versionId: newId }] });
	const plan = await planner.plan(owner, input);
	expect(plan.issues).toEqual([]);
	expect(plan.items[0].preview.addedSnapshots).toEqual([
		{ originVersionId: oldId, version: 2 },
		{ originVersionId: newId, version: 3 },
	]);
});

it('validates affected followers in the planned write order', async () => {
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
	expect((await planner.plan(owner, input)).issues[0].message).toBe(
		'The chosen current name conflicts with another Skill used by a destination follower.',
	);
	input.skills.reverse();
	expect((await planner.plan(owner, input)).issues).toEqual([]);
});

it('applies a rename chain in the order accepted by the plan', async () => {
	const first = await createSkill({ projectId, content: { name: 'First' } });
	const second = await createSkill({ projectId, content: { name: 'Current' } });
	const input = request(first.id);
	input.conflictPolicy = 'new-version';
	input.skills.push({
		localId: second.id,
		target: { projectId },
		skill: {
			id: 'second',
			scope: 'project',
			currentVersionId: newId,
			snapshots: [snapshot(newId, 'Renamed')],
		},
	});
	expect((await planner.plan(owner, input)).issues).toMatchObject([{ skillId: 'source' }]);
	input.skills.reverse();
	const plan = await planner.plan(owner, input);
	expect(plan.issues).toEqual([]);
	const skills = Container.get(SkillService);
	await Container.get(TransactionRunner).run({}, async (ctx) => {
		await planner.recheck(owner, plan, ctx);
		for (const item of plan.items) await skills.importSnapshots(owner, item.input, ctx);
	});
	const latest = await skills.findLatest([first.id, second.id]);
	expect(latest.get(first.id)?.skill.name).toBe('Current');
	expect(latest.get(second.id)?.skill.name).toBe('Renamed');
});

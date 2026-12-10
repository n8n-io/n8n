import type { User } from '@n8n/db';
import { ConflictError, ForbiddenError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { AgentSkillRefsService } from '@/modules/agents/agent-skill-refs.service';
import {
	SkillAccessService,
	SkillAgentNameTakenError,
	SkillRuntimeService,
	SkillService,
	SkillsGate,
	skillContentHashOf,
	type LatestSkill,
} from '@/modules/skills';

import { SkillSnapshotPlanner, type SnapshotPlanRequest } from '../skill-snapshot-plan';

const oldId = '11111111-1111-4111-8111-111111111111';
const currentId = '22222222-2222-4222-8222-222222222222';
const localId = '33333333-3333-4333-8333-333333333333';
const content = { name: 'Guide', description: 'A guide', instructions: 'Use short sentences.' };
const user = mock<User>();
const skills = mock<SkillService>();
const access = mock<SkillAccessService>();
const refs = mock<AgentSkillRefsService>();
const runtime = mock<SkillRuntimeService>();
const gate = { isEnabled: true };
const planner = new SkillSnapshotPlanner(skills, access, gate as SkillsGate, refs, runtime);
let request: SnapshotPlanRequest;
let latest: LatestSkill;

beforeEach(() => {
	vi.resetAllMocks();
	gate.isEnabled = true;
	latest = {
		id: 'skill_guide',
		target: { projectId: 'project' },
		versionId: localId,
		skill: content,
		frontmatter: null,
		contentHash: skillContentHashOf(content, null),
	};
	request = {
		skills: [
			{
				localId: latest.id,
				target: latest.target,
				skill: {
					id: 'source_guide',
					scope: 'project',
					currentVersionId: currentId,
					snapshots: [
						{ versionId: oldId, skill: { ...content, name: 'Old guide' }, frontmatter: null },
						{ versionId: currentId, skill: content, frontmatter: null },
					],
				},
			},
		],
		agents: [
			{
				id: 'agent',
				projectId: 'project',
				refs: [{ id: 'source_guide', versionId: oldId }, { id: 'source_guide' }],
			},
		],
		conflictPolicy: 'new-version',
	};
	skills.findLatest.mockImplementation(
		async (ids) => new Map(ids.includes(latest.id) ? [[latest.id, latest]] : []),
	);
	skills.isSourceManaged.mockResolvedValue(false);
	skills.isNameTaken.mockResolvedValue(false);
	access.accessCheck.mockImplementation(
		async (_user, action) => () => ['read', 'create', 'update'].includes(action),
	);
	refs.refsForDraft.mockResolvedValue([]);
	runtime.runtimeNames.mockResolvedValue(() => undefined);
	skills.previewSnapshotImport.mockImplementation(async (input) => ({
		name:
			input.current === 'keep'
				? latest.skill.name
				: input.snapshots.find(
						(s) => input.current !== 'keep' && s.originVersionId === input.current.originVersionId,
					)!.skill.name,
		followingAgentIds: [],
		mappings: new Map([
			[currentId, { versionId: localId, version: 7, contentHash: latest.contentHash }],
		]),
		addedSnapshots: [{ originVersionId: oldId, version: 8 }],
		preservationCopy: { system: { type: 'import-kept-current', previousVersion: 7 } },
	}));
});

it('keeps current content while planning historical writes and exact pins', async () => {
	request.conflictPolicy = 'skip';
	const plan = await planner.plan(user, request);
	expect(plan.issues).toEqual([]);
	expect(plan.copyPolicy).toBe('independent-unsynced');
	expect(plan.agents[0].previousRefs).toEqual([]);
	expect(plan.items[0].input).toMatchObject({
		skillId: 'skill_guide',
		target: { projectId: 'project' },
		expectedVersionId: localId,
		current: 'keep',
	});
	expect(plan.items[0].preview).toMatchObject({
		addedSnapshots: [{ originVersionId: oldId, version: 8 }],
		preservationCopy: { system: { type: 'import-kept-current', previousVersion: 7 } },
	});
	expect(plan.agents[0].bindings).toEqual([
		{ id: 'skill_guide', name: 'Old guide', pin: { originVersionId: oldId, versionId: undefined } },
		{ id: 'skill_guide', name: 'Guide' },
	]);
});

it.each(['new-version', 'fail'] as const)(
	'reuses an identical current snapshot with policy %s',
	async (policy) => {
		request.conflictPolicy = policy;
		request.agents[0].refs = [{ id: 'source_guide', versionId: currentId }];
		const plan = await planner.plan(user, request);
		expect(plan.items[0].input.current).toEqual({ originVersionId: currentId });
		expect(plan.agents[0].bindings).toEqual([
			{ id: 'skill_guide', name: 'Guide', pin: { originVersionId: currentId, versionId: localId } },
		]);
	},
);

it('requires a choice for divergent current content and accepts an explicit resolution', async () => {
	request.conflictPolicy = 'fail';
	latest.contentHash = 'different';
	request.conflictPolicy = 'new-version';
	expect((await planner.plan(user, request)).issues).toEqual([]);
	request.conflictPolicy = 'fail';
	expect((await planner.plan(user, request)).issues).toEqual([
		{
			type: 'skill-conflict',
			skillId: 'source_guide',
			message: 'Choose which current Skill content to keep.',
		},
	]);
	request.skills[0].current = 'keep';
	expect((await planner.plan(user, request)).issues).toEqual([]);
	request.skills[0].current = { originVersionId: oldId };
	expect((await planner.plan(user, request)).items[0].preview.name).toBe('Old guide');
});

it('can create a pin-only Skill after an explicit current choice', async () => {
	skills.findLatest.mockResolvedValue(new Map());
	delete request.skills[0].skill.currentVersionId;
	request.agents = [];
	request.skills[0].current = 'keep';
	expect((await planner.plan(user, request)).issues[0].message).toBe(
		'Choose a current snapshot for this new Skill.',
	);
	delete request.skills[0].current;
	expect((await planner.plan(user, request)).issues[0].message).toBe(
		'Choose a current snapshot for this new Skill.',
	);
	request.skills[0].current = { originVersionId: oldId };
	const plan = await planner.plan(user, request);
	expect(plan.issues).toEqual([]);
	expect(plan.items[0].input).toMatchObject({
		expectedVersionId: null,
		current: { originVersionId: oldId },
	});
});

it.each(['scope', 'read', 'write', 'sync', 'environment', 'mapping'] as const)(
	'blocks a %s conflict',
	async (reason) => {
		if (reason === 'scope') latest.target = { projectId: 'elsewhere' };
		if (reason === 'read' || reason === 'write')
			access.accessCheck.mockImplementation(
				async (_user, action) => () => action !== (reason === 'read' ? 'read' : 'update'),
			);
		if (reason === 'sync') skills.isSourceManaged.mockResolvedValue(true);
		if (reason === 'environment')
			skills.assertWritable.mockImplementation(() => {
				throw new ForbiddenError('Read only');
			});
		if (reason === 'mapping')
			skills.previewSnapshotImport.mockRejectedValue(new ConflictError('Snapshot content differs'));
		const plan = await planner.plan(user, request);
		expect(plan.items).toEqual([]);
		expect(plan.issues).toHaveLength(1);
		expect(plan.issues[0]).toEqual({
			type: 'skill-conflict',
			skillId: 'source_guide',
			message: {
				scope: 'The Skill identity belongs to another scope.',
				read: 'You cannot read this Skill.',
				write: 'You do not have permission to import this Skill.',
				sync: 'The destination Skill is managed by a source. Choose an independent destination copy.',
				environment: 'Read only',
				mapping: 'Snapshot content differs',
			}[reason],
		});
	},
);

it.each(['missing', 'wrong scope', 'missing snapshot', 'follower without current'])(
	'rejects an Agent reference: %s',
	async (reason) => {
		if (reason === 'missing') request.agents[0].refs = [{ id: 'absent' }];
		if (reason === 'wrong scope') request.agents[0].projectId = 'another';
		if (reason === 'missing snapshot')
			request.agents[0].refs = [{ id: 'source_guide', versionId: localId }];
		if (reason === 'follower without current') delete request.skills[0].skill.currentVersionId;
		expect((await planner.plan(user, request)).issues[0].message).toBe(
			reason === 'missing' || reason === 'wrong scope'
				? 'An Agent references a missing or wrong-scope Skill.'
				: 'An Agent references a missing Skill snapshot.',
		);
	},
);

it('checks only chosen current names across the scope and names actually used by imported Agents', async () => {
	request.skills.push({
		localId: 'other',
		target: { projectId: null },
		skill: {
			id: 'other',
			scope: 'instance',
			currentVersionId: oldId,
			snapshots: [
				{ versionId: oldId, skill: { ...content, name: 'Old guide' }, frontmatter: null },
			],
		},
	});
	let plan = await planner.plan(user, request);
	expect(plan.issues).toEqual([]); // The unused historical name reserves nothing.
	request.agents[0].refs.push({ id: 'other' });
	plan = await planner.plan(user, request);
	expect(plan.issues[0].message).toBe(
		'Skill names conflict in Agent "agent": "skill_guide" and "other".',
	);
	request.agents[0].refs = [{ id: 'source_guide' }, { id: 'other' }];
	expect((await planner.plan(user, request)).issues).toEqual([]);
});

it('reports final scope name clashes and clashes for destination followers', async () => {
	request.skills.push({
		...request.skills[0],
		localId: 'other',
		skill: { ...request.skills[0].skill, id: 'other' },
	});
	expect((await planner.plan(user, request)).issues[0].message).toBe(
		'Final Skill name conflicts with Skill "source_guide".',
	);
	request.skills.pop();
	skills.assertCanRename.mockRejectedValue(new SkillAgentNameTakenError('Guide', ['Hidden agent']));
	expect((await planner.plan(user, request)).issues[0].message).toBe(
		'The chosen current name conflicts with another Skill used by a destination follower.',
	);
});

it('allows an unchanged legacy Agent name clash but rejects a newly clashing pin', async () => {
	request.skills.push({
		localId: 'other',
		target: { projectId: null },
		skill: {
			id: 'other',
			scope: 'instance',
			currentVersionId: oldId,
			snapshots: [
				{ versionId: oldId, skill: { ...content, name: 'Old guide' }, frontmatter: null },
			],
		},
	});
	request.agents[0].existingId = 'destination-agent';
	request.agents[0].refs = [{ id: 'source_guide', versionId: oldId }, { id: 'other' }];
	refs.refsForDraft.mockImplementation(async ({ id }) =>
		id === 'destination-agent'
			? [
					{ type: 'skill', id: 'skill_guide' },
					{ type: 'skill', id: 'other' },
				]
			: [],
	);
	runtime.runtimeNames.mockResolvedValue(() => 'Old guide');
	expect((await planner.plan(user, request)).issues).toEqual([]);
	runtime.runtimeNames.mockResolvedValue((ref) =>
		ref.id === 'skill_guide' ? 'Guide' : 'Old guide',
	);
	expect((await planner.plan(user, request)).issues).toHaveLength(1);
	request.agents[0].refs.reverse();
	expect((await planner.plan(user, request)).issues).toHaveLength(1);
});

it.each(['version', 'scope', 'permission', 'sync', 'follower', 'agent refs'] as const)(
	'rejects a stale plan after a change to %s',
	async (change) => {
		request.agents[0].existingId = 'destination-agent';
		const plan = await planner.plan(user, request);
		await expect(planner.recheck(user, plan)).resolves.toBeUndefined();
		if (change === 'version') latest.versionId = oldId;
		if (change === 'scope') latest.target = { projectId: null };
		if (change === 'permission') access.accessCheck.mockResolvedValue(() => false);
		if (change === 'sync') skills.isSourceManaged.mockResolvedValue(true);
		if (change === 'follower')
			skills.assertCanRename.mockRejectedValue(new SkillAgentNameTakenError('Guide', ['Follower']));
		if (change === 'agent refs')
			refs.refsForDraft.mockResolvedValue([{ type: 'skill', id: 'another' }]);
		await expect(planner.recheck(user, plan)).rejects.toThrow('changed after planning');
	},
);

it('keeps the reviewed request independent from caller edits and rejects unresolved plans', async () => {
	const plan = await planner.plan(user, request);
	request.skills[0].current = 'keep';
	expect(plan.request.skills[0].current).toBeUndefined();
	plan.issues.push({ type: 'skill-conflict', skillId: 'source_guide', message: 'Choose content' });
	await expect(planner.recheck(user, plan)).rejects.toThrow('Resolve the Skill conflicts');
});

it('rejects ambiguous mappings and an unavailable Skills module', async () => {
	request.skills.push({ ...request.skills[0], localId: 'another' });
	await expect(planner.plan(user, request)).rejects.toThrow('multiple mappings in one scope');
	request.skills[1].localId = request.skills[0].localId;
	await expect(planner.plan(user, request)).rejects.toThrow('same destination Skill');
	gate.isEnabled = false;
	await expect(planner.plan(user, request)).rejects.toThrow('Skills are unavailable');
});

it('blocks a new current name already used in the destination scope', async () => {
	skills.findLatest.mockResolvedValue(new Map());
	skills.isNameTaken.mockResolvedValue(true);
	expect((await planner.plan(user, request)).issues).toEqual([
		{
			type: 'skill-conflict',
			skillId: 'source_guide',
			message: 'Another Skill has the chosen current name in this scope.',
		},
	]);
});

it('allows read-only reuse when every snapshot already exists', async () => {
	access.accessCheck.mockImplementation(async (_user, operation) => () => operation === 'read');
	skills.previewSnapshotImport.mockResolvedValue({
		name: 'Guide',
		followingAgentIds: [],
		mappings: new Map([
			[oldId, { versionId: localId, version: 1, contentHash: 'old' }],
			[currentId, { versionId: currentId, version: 2, contentHash: latest.contentHash }],
		]),
		addedSnapshots: [],
		preservationCopy: null,
	});
	expect((await planner.plan(user, request)).issues).toEqual([]);
});

it('validates the declared scope and current snapshot before planning writes', async () => {
	request.skills[0].skill.scope = 'instance';
	expect((await planner.plan(user, request)).issues[0].message).toBe(
		'The Skill identity belongs to another scope.',
	);
	request.skills[0].skill.scope = 'project';
	request.skills[0].skill.currentVersionId = localId;
	expect((await planner.plan(user, request)).issues[0].message).toBe(
		'The current snapshot is missing.',
	);
});

it.each([true, false])('checks permission for partial writes (history: %s)', async (history) => {
	access.accessCheck.mockImplementation(async (_user, action) => () => action === 'read');
	skills.previewSnapshotImport.mockResolvedValue({
		name: 'Guide',
		followingAgentIds: [],
		mappings: new Map(),
		addedSnapshots: history ? [{ originVersionId: oldId, version: 8 }] : [],
		preservationCopy: history
			? null
			: { system: { type: 'import-kept-current', previousVersion: 7 } },
	});
	expect((await planner.plan(user, request)).issues[0].message).toBe(
		'You do not have permission to import this Skill.',
	);
});

it('passes final names to the domain checks and propagates unexpected failures', async () => {
	skills.assertCanRename.mockImplementation(async (_id, _target, _old, _name, _ctx, names) => {
		if (names?.get('skill_guide') !== 'Guide') throw new ConflictError('Missing final name');
	});
	request.agents[0].refs = [{ id: 'source_guide' }, { id: 'source_guide' }];
	expect((await planner.plan(user, request)).issues).toEqual([]);
	skills.previewSnapshotImport.mockRejectedValue(new Error('Database unavailable'));
	await expect(planner.plan(user, request)).rejects.toThrow('Database unavailable');
});

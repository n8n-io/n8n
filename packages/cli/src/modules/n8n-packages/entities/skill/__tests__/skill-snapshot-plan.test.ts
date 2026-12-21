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
} from '@n8n/backend-module-skills';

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
	expect(plan.items[0].input.snapshots.map(({ originVersionId }) => originVersionId)).toEqual([
		oldId,
	]);
	expect(plan.agents[0].bindings).toEqual([
		{ id: 'skill_guide', name: 'Old guide', pin: { originVersionId: oldId, versionId: undefined } },
		{ id: 'skill_guide', name: 'Guide' },
	]);
});

it.each(['project', 'instance'] as const)(
	'limits required snapshots to Agents in %s scope',
	async (scope) => {
		request.conflictPolicy = 'skip';
		request.agents = [
			{ id: 'first', projectId: 'project', refs: [{ id: 'source_guide', versionId: oldId }] },
			{ id: 'second', projectId: 'another', refs: [{ id: 'source_guide', versionId: currentId }] },
		];
		if (scope === 'instance') {
			latest.target = { projectId: null };
			request.skills[0].target = latest.target;
			request.skills[0].skill.scope = 'instance';
		} else {
			const other = { ...latest, id: 'copy', target: { projectId: 'another' } };
			request.skills.push({ ...request.skills[0], localId: other.id, target: other.target });
			skills.findLatest.mockResolvedValue(
				new Map([
					[latest.id, latest],
					[other.id, other],
				]),
			);
		}
		const plan = await planner.plan(user, request);
		expect(plan.issues).toEqual([]);
		expect(
			plan.items.map(({ input }) => input.snapshots.map(({ originVersionId }) => originVersionId)),
		).toEqual(scope === 'instance' ? [[oldId, currentId]] : [[oldId], [currentId]]);
	},
);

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

it.each([
	{ pins: [oldId], chosen: oldId },
	{ pins: [oldId, currentId], chosen: currentId },
	{ pins: [currentId, oldId], chosen: currentId },
])('resolves current content for a new Skill with pins $pins', async ({ pins, chosen }) => {
	skills.findLatest.mockResolvedValue(new Map());
	delete request.skills[0].skill.currentVersionId;
	request.agents = pins.map((versionId, index) => ({
		id: `agent_${index}`,
		projectId: 'project',
		refs: [{ id: 'source_guide', versionId }],
	}));
	request.skills[0].current = 'keep';
	expect((await planner.plan(user, request)).issues[0].message).toBe(
		'Choose a current snapshot for this new Skill.',
	);
	delete request.skills[0].current;
	const automatic = await planner.plan(user, request);
	expect(automatic.issues).toEqual([]);
	expect(automatic.items[0].input.current).toEqual({ originVersionId: chosen });
	expect(automatic.items[0].input.snapshots).toHaveLength(pins.length);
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
				read: 'You do not have permission to import this skill.',
				write: 'You do not have permission to import this skill.',
				sync: 'The destination Skill is managed by a source. Choose an independent destination copy.',
				environment: 'Read only',
				mapping: 'Snapshot content differs',
			}[reason],
		});
	},
);

it.each([true, false])(
	'uses the same permission refusal for inaccessible destinations (exists: %s)',
	async (exists) => {
		access.accessCheck.mockResolvedValue(() => false);
		skills.assertWritable.mockImplementation(() => {
			throw new ForbiddenError('Read only');
		});
		if (!exists) skills.findLatest.mockResolvedValue(new Map());
		expect((await planner.plan(user, request)).issues).toEqual([
			{
				type: 'skill-conflict',
				skillId: 'source_guide',
				message: 'You do not have permission to import this skill.',
			},
		]);
	},
);

it.each(['pending', 'existing', 'ordinary', 'instance'] as const)(
	'checks write access for a %s destination',
	async (destination) => {
		request.pendingProjectIds = new Set([destination === 'ordinary' ? 'another' : 'project']);
		access.accessCheck.mockImplementation(async (_user, action) => () => action === 'read');
		if (destination !== 'existing') skills.findLatest.mockResolvedValue(new Map());
		if (destination === 'instance') {
			request.skills[0].target = { projectId: null };
			request.skills[0].skill.scope = 'instance';
		}
		const plan = await planner.plan(user, request);
		expect(plan.items.map(({ input }) => input.skillId)).toEqual(
			destination === 'pending' ? ['skill_guide'] : [],
		);
		expect(plan.issues).toHaveLength(destination === 'pending' ? 0 : 1);
	},
);

it.each(['missing', 'wrong scope', 'missing snapshot', 'follower without current', 'no Skills'])(
	'rejects an Agent reference: %s',
	async (reason) => {
		if (reason === 'missing') request.agents[0].refs = [{ id: 'absent' }];
		if (reason === 'wrong scope') request.agents[0].projectId = 'another';
		if (reason === 'missing snapshot')
			request.agents[0].refs = [{ id: 'source_guide', versionId: localId }];
		if (reason === 'follower without current') delete request.skills[0].skill.currentVersionId;
		if (reason === 'no Skills') {
			request.skills = [];
			gate.isEnabled = false;
		}
		expect((await planner.plan(user, request)).issues[0].message).toBe(
			reason === 'missing' || reason === 'wrong scope' || reason === 'no Skills'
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
	expect(plan.issues).toEqual([]);
	request.agents[0].refs.push({ id: 'other' });
	plan = await planner.plan(user, request);
	expect(plan.issues[0].message).toBe(
		'Skill names conflict in Agent "agent": "skill_guide" and "other".',
	);
	request.agents[0].refs = [{ id: 'source_guide' }, { id: 'other' }];
	expect((await planner.plan(user, request)).issues).toEqual([]);
});

it('checks names in order and imports only pins for each Skill', async () => {
	request.conflictPolicy = 'skip';
	request.skills.push({
		...request.skills[0],
		localId: 'other',
		skill: {
			...request.skills[0].skill,
			id: 'other',
			snapshots: [
				{ versionId: currentId, skill: { ...content, name: 'Other' }, frontmatter: null },
			],
		},
	});
	request.agents[0].refs = [
		{ id: 'source_guide' },
		{ id: 'source_guide' },
		{ id: 'other', versionId: currentId },
	];
	skills.isNameTaken.mockImplementation(
		async (_name, _target, _id, _ctx, names) => names?.get('skill_guide') !== 'Guide',
	);
	const plan = await planner.plan(user, request);
	expect(plan.issues).toEqual([]);
	expect(plan.items[0].input.snapshots).toEqual([]);
	expect(plan.agents[0].bindings.slice(0, 2)).toEqual([
		{ id: 'skill_guide', name: 'Guide' },
		{ id: 'skill_guide', name: 'Guide' },
	]);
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
		await expect(planner.recheck(user, plan, {})).resolves.toBeUndefined();
		if (change === 'version') latest.versionId = oldId;
		if (change === 'scope') latest.target = { projectId: null };
		if (change === 'permission') access.accessCheck.mockResolvedValue(() => false);
		if (change === 'sync') skills.isSourceManaged.mockResolvedValue(true);
		if (change === 'follower')
			skills.assertCanRename.mockRejectedValue(new SkillAgentNameTakenError('Guide', ['Follower']));
		if (change === 'agent refs')
			refs.refsForDraft.mockResolvedValue([{ type: 'skill', id: 'another' }]);
		await expect(planner.recheck(user, plan, {})).rejects.toThrow('changed after planning');
	},
);

it.each([false, true])(
	'keeps nested request edits out of the plan (custom prototype: %s)',
	async (customPrototype) => {
		request = structuredClone(request);
		request.skills[0].current = { originVersionId: currentId };
		if (customPrototype) Object.setPrototypeOf(request.skills[0].target, null);
		const plan = await planner.plan(user, request);
		request.skills[0].target.projectId = 'changed';
		request.skills[0].current.originVersionId = oldId;
		request.skills[0].skill.snapshots[0].skill.name = 'Changed';
		expect(plan.items[0].input).toMatchObject({
			target: { projectId: 'project' },
			current: { originVersionId: currentId },
			snapshots: [
				{ originVersionId: oldId, skill: { name: 'Old guide' } },
				{ originVersionId: currentId, skill: { name: 'Guide' } },
			],
		});
		await expect(planner.recheck(user, plan, {})).resolves.toBeUndefined();
		plan.issues.push({
			type: 'skill-conflict',
			skillId: 'source_guide',
			message: 'Choose content',
		});
		await expect(planner.recheck(user, plan, {})).rejects.toThrow('Resolve the Skill conflicts');
	},
);

it('rejects ambiguous mappings', async () => {
	request.skills.push({ ...request.skills[0], localId: 'another' });
	await expect(planner.plan(user, request)).rejects.toThrow('multiple mappings in one scope');
	request.skills[1].localId = request.skills[0].localId;
	await expect(planner.plan(user, request)).rejects.toThrow('same destination Skill');
});

it.each([false, true])(
	'reports the disabled gate only for requested Skills (empty: %s)',
	async (empty) => {
		gate.isEnabled = false;
		request.agents = [];
		if (empty) request.skills = [];
		const plan = await planner.plan(user, request);
		expect(plan.items).toEqual([]);
		expect(plan.issues).toEqual(
			empty
				? []
				: [
						{
							type: 'skill-conflict',
							skillId: 'source_guide',
							message: 'Skills are unavailable on this instance.',
						},
					],
		);
	},
);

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

it('allows read-only reuse and rechecks reused Skills after taking their locks', async () => {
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
	const plan = await planner.plan(user, request);
	expect(plan.issues).toEqual([]);
	const ctx = {};
	runtime.lockForEdit.mockImplementation(async (ids, receivedCtx) => {
		if (ids.includes('skill_guide') && receivedCtx === ctx) latest.versionId = oldId;
	});
	await expect(planner.recheck(user, plan, ctx)).rejects.toThrow('changed after planning');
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
		'You do not have permission to import this skill.',
	);
});

it('propagates unexpected failures', async () => {
	skills.previewSnapshotImport.mockRejectedValue(new Error('Database unavailable'));
	await expect(planner.plan(user, request)).rejects.toThrow('Database unavailable');
});

describe('Skill availability', () => {
	const unchanged = {
		name: 'Guide',
		followingAgentIds: [],
		mappings: new Map([
			[
				currentId,
				{ versionId: localId, version: 7, contentHash: skillContentHashOf(content, null) },
			],
		]),
		addedSnapshots: [],
		preservationCopy: null,
	};

	afterEach(() => {
		delete process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS;
	});

	beforeEach(() => {
		process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS = 'true';
		request.agents = [];
		request.skills[0].skill.availableToAssistant = true;
		request.skills[0].skill.availableToMCP = false;
		skills.previewSnapshotImport.mockResolvedValue(unchanged);
		skills.findAvailability.mockResolvedValue(
			new Map([[latest.id, { availableToAssistant: false, availableToMCP: false }]]),
		);
	});

	it('plans a change of the switches alone as an update', async () => {
		const plan = await planner.plan(user, request);
		expect(plan.issues).toEqual([]);
		expect(plan.items[0].status).toBe('updated');
		expect(plan.items[0].availability).toEqual({ availableToAssistant: true });
		expect(skills.assertWritable).toHaveBeenCalled();
	});

	it('plans no change when the switches match', async () => {
		skills.findAvailability.mockResolvedValue(
			new Map([[latest.id, { availableToAssistant: true, availableToMCP: false }]]),
		);
		const plan = await planner.plan(user, request);
		expect(plan.items[0].status).toBe('unchanged');
		expect(plan.items[0]).not.toHaveProperty('availability');
	});

	it('reads no switches when the package has none', async () => {
		delete request.skills[0].skill.availableToAssistant;
		delete request.skills[0].skill.availableToMCP;
		const plan = await planner.plan(user, request);
		expect(plan.items[0]).not.toHaveProperty('availability');
		expect(skills.findAvailability).not.toHaveBeenCalled();
	});

	it('keeps the destination switches when the import keeps its content', async () => {
		request.conflictPolicy = 'skip';
		const plan = await planner.plan(user, request);
		expect(plan.items[0].status).toBe('unchanged');
		expect(plan.items[0]).not.toHaveProperty('availability');
	});

	it('asks for a choice before a switch change under the fail policy', async () => {
		request.conflictPolicy = 'fail';
		expect((await planner.plan(user, request)).issues[0].message).toBe(
			'Choose which Skill availability to keep.',
		);
	});

	it('sets only the switches that are on for a new Skill', async () => {
		skills.findLatest.mockResolvedValue(new Map());
		skills.previewSnapshotImport.mockResolvedValue({
			...unchanged,
			addedSnapshots: [{ originVersionId: currentId, version: 1 }],
		});
		const plan = await planner.plan(user, request);
		expect(plan.items[0].status).toBe('created');
		expect(plan.items[0].availability).toEqual({ availableToAssistant: true });
	});

	it('refuses a switch change without update access', async () => {
		access.accessCheck.mockImplementation(async (_user, action) => () => action === 'read');
		expect((await planner.plan(user, request)).issues[0].message).toBe(
			'You do not have permission to import this skill.',
		);
	});

	it('refuses Skill availability while the preview flag is off', async () => {
		delete process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS;
		const plan = await planner.plan(user, request);
		expect(plan.issues[0].message).toBe('This instance cannot import Skill availability.');
		expect(plan.items).toEqual([]);
		expect(skills.findAvailability).not.toHaveBeenCalled();
	});

	it('refuses a switch change on a protected instance', async () => {
		skills.assertWritable.mockImplementation(() => {
			throw new ForbiddenError('Cannot modify Skills on a protected instance.');
		});
		expect((await planner.plan(user, request)).issues[0].message).toBe(
			'Cannot modify Skills on a protected instance.',
		);
	});
});

import {
	serializedSkillSnapshotSchema,
	serializedVersionedSkillSchema,
} from '../serialized/skill-snapshot.schema';
import {
	serializedVersionedAgentSchema,
	snapshotSkillReferenceSchema,
} from '../serialized/versioned-agent.schema';

const versionId = 'a3f66800-1111-4111-8111-000000000001';
const snapshot = {
	versionId,
	skill: {
		name: 'Support',
		description: 'Support rules',
		instructions: 'Read references/guide.md.',
		references: [
			{ path: 'references/guide.md', content: '# Guide\n' },
			{ path: 'assets/icon.png', content: 'aWNvbg==', isBinary: true },
		],
	},
	frontmatter: { license: 'MIT', metadata: { revision: 2 }, 'allowed-tools': ['Read'] },
};
const skill = { id: 'support', snapshots: [snapshot] };
const ref = { type: 'skill', id: skill.id, versionId };
const agent = {
	id: 'agent',
	name: 'Agent',
	availableInMCP: false,
	tools: {},
	tasks: {},
	config: { name: 'Agent', model: '', instructions: '', skills: [ref] },
};

it.each([
	['invalid UUID', { ...snapshot, versionId: 'local-version-4' }],
	['blank name', { ...snapshot, skill: { ...snapshot.skill, name: ' ' } }],
	['local version number', { ...snapshot, version: 4 }],
	['array frontmatter', { ...snapshot, frontmatter: [] }],
])('rejects %s', (_, input) => {
	expect(serializedSkillSnapshotSchema.safeParse(input).success).toBe(false);
});

it('accepts pin-only snapshots and a current snapshot when it is included', () => {
	expect(serializedVersionedSkillSchema.parse(skill)).toEqual(skill);
	expect(
		serializedVersionedSkillSchema.parse({ ...skill, currentVersionId: versionId.toUpperCase() }),
	).toMatchObject({ currentVersionId: versionId });
});

it.each([
	{ ...skill, snapshots: [] },
	{ ...skill, sourceId: 'sync-source' },
])('rejects invalid snapshot collections and source connection metadata', (input) => {
	expect(serializedVersionedSkillSchema.safeParse(input).success).toBe(false);
});

it.each([
	[
		{ ...skill, currentVersionId: 'a3f66800-1111-4111-8111-000000000002' },
		['currentVersionId'],
		'The current snapshot must be included in the Skill',
	],
	[
		{ ...skill, snapshots: [snapshot, { ...snapshot, versionId: versionId.toUpperCase() }] },
		['snapshots', 1, 'versionId'],
		'Snapshot identities must be unique within a Skill',
	],
])('identifies invalid snapshot identities in %j', (input, path, message) => {
	const result = serializedVersionedSkillSchema.safeParse(input);
	if (result.success) throw new Error('Expected an invalid snapshot identity');
	expect(result.error.issues).toEqual([{ code: 'custom', path, message }]);
});

it('rejects duplicate references to the same Skill in an Agent', () => {
	expect(
		serializedVersionedAgentSchema.safeParse({
			...agent,
			config: { ...agent.config, skills: [ref, ref] },
		}).success,
	).toBe(false);
});

it('keeps followers unpinned and normalizes portable pin identities', () => {
	expect(snapshotSkillReferenceSchema.parse({ type: 'skill', id: skill.id })).toEqual({
		type: 'skill',
		id: skill.id,
	});
	expect(
		serializedVersionedAgentSchema.parse({
			...agent,
			config: { ...agent.config, skills: [{ ...ref, versionId: versionId.toUpperCase() }] },
		}).config?.skills,
	).toEqual([ref]);
});

it.each([
	{ ...ref, versionId: null },
	{ ...ref, versionId: 'not-a-uuid' },
	{ type: 'skill', id: skill.id, originVersionId: versionId },
])('rejects invalid pins instead of converting them to followers', (input) => {
	expect(
		serializedVersionedAgentSchema.safeParse({
			...agent,
			config: { ...agent.config, skills: [input] },
		}).success,
	).toBe(false);
});

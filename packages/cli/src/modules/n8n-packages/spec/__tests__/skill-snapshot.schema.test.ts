import { snapshotPackageManifestSchema, packageManifestSchema } from '../manifest.schema';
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
const skill = { id: 'support', scope: 'project', snapshots: [snapshot] };
const ref = { type: 'skill', id: skill.id, versionId };
const agent = {
	id: 'agent',
	name: 'Agent',
	availableInMCP: false,
	tools: {},
	tasks: {},
	config: { name: 'Agent', model: '', instructions: '', skills: [ref] },
};
const manifest = {
	packageFormatVersion: '3',
	sourceN8nVersion: '3.6.0',
	sourceId: 'source',
	skills: [{ id: skill.id, name: 'Support', target: 'skills/support' }],
	selectedSkillIds: [skill.id],
};

it('retains each snapshot body, text and binary files, and nested frontmatter', () => {
	expect(serializedSkillSnapshotSchema.parse(snapshot)).toEqual(snapshot);
});

it.each([
	['invalid UUID', { ...snapshot, versionId: 'local-version-4' }],
	['padded name', { ...snapshot, skill: { ...snapshot.skill, name: ' Support ' } }],
	['blank name', { ...snapshot, skill: { ...snapshot.skill, name: ' ' } }],
	['blank instructions', { ...snapshot, skill: { ...snapshot.skill, instructions: ' ' } }],
	['unknown content', { ...snapshot, skill: { ...snapshot.skill, unknown: true } }],
	['local version number', { ...snapshot, version: 4 }],
	['text frontmatter', { ...snapshot, frontmatter: 'license: MIT' }],
	['array frontmatter', { ...snapshot, frontmatter: [] }],
	['numeric frontmatter', { ...snapshot, frontmatter: 1 }],
])('rejects %s', (_, input) => {
	expect(serializedSkillSnapshotSchema.safeParse(input).success).toBe(false);
});

it.each([
	[{ path: '../guide.md', content: 'Guide' }],
	[{ path: 'assets/icon.png', content: 'not base64', isBinary: true }],
	[{ path: 'guide.md', content: 'a\0b' }],
	[
		{ path: 'guide.md', content: 'First' },
		{ path: 'guide.md', content: 'Second' },
	],
])('rejects malformed supporting files: %j', (...references) => {
	expect(
		serializedSkillSnapshotSchema.safeParse({
			...snapshot,
			skill: { ...snapshot.skill, references },
		}).success,
	).toBe(false);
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

it.each([
	{ ...agent.config, skills: [ref, ref] },
	{ ...agent.config, credential: 'credential-without-model' },
])('retains Agent config refinements', (config) => {
	expect(serializedVersionedAgentSchema.safeParse({ ...agent, config }).success).toBe(false);
});

it('keeps format 3 separate from the production manifest schema', () => {
	expect(snapshotPackageManifestSchema.parse(manifest)).toEqual(manifest);
	expect(packageManifestSchema.safeParse(manifest).success).toBe(false);
});

it.each([
	{ ...manifest, packageFormatVersion: '2' },
	{ ...manifest, unknown: true },
	{ ...manifest, skills: [...manifest.skills, ...manifest.skills] },
	{ ...manifest, selectedSkillIds: ['missing'] },
	{ ...manifest, skills: [{ ...manifest.skills[0], target: '../support' }] },
])('rejects malformed or incompatible snapshot manifests', (input) => {
	expect(snapshotPackageManifestSchema.safeParse(input).success).toBe(false);
});

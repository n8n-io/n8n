import { mock } from 'vitest-mock-extended';

import { readSkillFiles } from '../../io/skill-files';
import type { PackageReader } from '../../io/package-reader';
import type { PackageManifest } from '../../spec/manifest.schema';
import type { SerializedVersionedSkill } from '../../spec/serialized/skill-snapshot.schema';
import type { SerializedVersionedAgent } from '../../spec/serialized/versioned-agent.schema';
import { parseSkillSnapshotPackage } from '../skill-snapshot-package-parser';

const historicalId = 'a3f66800-1111-4111-8111-000000000001';
const currentId = 'a3f66800-1111-4111-8111-000000000002';

function fixture() {
	const snapshots = [historicalId, currentId].map((versionId, index) => ({
		versionId,
		skill: { name: 'Support', description: 'Support rules', instructions: `Revision ${index}` },
		frontmatter: { revision: index },
	}));
	const skill: Omit<SerializedVersionedSkill, 'scope'> = {
		id: 'support',
		currentVersionId: currentId,
		snapshots,
	};
	const agent: SerializedVersionedAgent = {
		id: 'agent',
		name: 'Agent',
		availableInMCP: false,
		tools: {},
		tasks: {},
		config: {
			name: 'Agent',
			model: '',
			instructions: '',
			skills: [{ type: 'skill', id: skill.id, versionId: historicalId }],
		},
	};
	const manifest: PackageManifest = {
		packageFormatVersion: '1',
		sourceId: 'source',
		sourceN8nVersion: '3.6.0',
		agents: [{ id: agent.id, name: agent.name, target: 'agents/support' }],
		skills: [{ id: skill.id, name: 'Support', target: 'skills/support' }],
	};
	const reader = mock<PackageReader>();
	reader.readManifest.mockImplementation(async () => manifest);
	const { snapshots: versions, ...metadata } = skill;
	const files: Record<string, unknown> = {
		'agents/support/agent.json': agent,
		'skills/support/skill.json': { snapshots: versions },
		'skills/support/skill-metadata.json': metadata,
	};
	reader.readFile.mockImplementation(async (path) => {
		if (!(path in files)) throw new Error(`Missing file: ${path}`);
		return Buffer.from(JSON.stringify(files[path]));
	});
	return { manifest, skill, metadata, agent, reader, files };
}

it.each(['projects/unknown/skills/support', 'skills/nested/support', 'project/skills/support'])(
	'rejects a Skill without one owning scope at %s',
	async (target) => {
		const { manifest, files, reader, skill } = fixture();
		manifest.projects = [{ id: 'one', name: 'One', target: 'projects/one' }];
		manifest.skills![0].target = target;
		files[`${target}/skill.json`] = skill;
		await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow('Skill placement');
	},
);

it('rejects two projects that claim the same Skill directory', async () => {
	const { manifest, files, reader, skill } = fixture();
	manifest.projects = ['one', 'two'].map((id) => ({ id, name: id, target: 'projects/shared' }));
	manifest.skills![0].target = 'projects/shared/skills/support';
	files['projects/shared/skills/support/skill.json'] = skill;
	await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow('Skill placement');
});

it('resolves shared pins and followers without changing their binding mode', async () => {
	const { manifest, skill, agent, reader, files } = fixture();
	manifest.agents?.push({ id: 'follower', name: 'Follower', target: 'agents/follower' });
	files['agents/follower/agent.json'] = {
		...agent,
		id: 'follower',
		config: { ...agent.config, skills: [{ type: 'skill', id: skill.id }] },
	};
	manifest.agents?.push({ id: 'shared-pin', name: 'Shared pin', target: 'agents/shared-pin' });
	files['agents/shared-pin/agent.json'] = { ...agent, id: 'shared-pin' };
	const parsed = await parseSkillSnapshotPackage(reader);
	expect(parsed.skills).toEqual([{ ...skill, scope: 'instance' }]);
	expect(parsed.agents.map(({ config }) => config?.skills)).toEqual([
		agent.config?.skills,
		[{ type: 'skill', id: skill.id }],
		agent.config?.skills,
	]);
});

it('reads a metadata-only edit without a manifest or a change to snapshot identity', async () => {
	const { skill, reader, files, metadata } = fixture();
	files['skills/support/skill-metadata.json'] = { ...metadata, availableToMCP: false };
	expect(await readSkillFiles({ readFile: reader.readFile }, 'skills/support')).toEqual({
		...skill,
		availableToMCP: false,
	});
});

it('reads edited content without a manifest and keeps the current snapshot after reordering', async () => {
	const { skill, reader } = fixture();
	skill.snapshots.reverse();
	skill.snapshots[0].skill.instructions = 'Edited';
	const result = await readSkillFiles({ readFile: reader.readFile }, 'skills/support');
	expect(result.currentVersionId).toBe(currentId);
	expect(result.snapshots[0]).toMatchObject({
		versionId: currentId,
		skill: { instructions: 'Edited' },
		frontmatter: { revision: 1 },
	});
});

it('rejects missing Skill metadata', async () => {
	const { reader, files } = fixture();
	delete files['skills/support/skill-metadata.json'];
	await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow(
		'skills/support/skill-metadata.json',
	);
});

it('asks for a new export when a Skill uses the old single-file format', async () => {
	const { reader, files, skill } = fixture();
	files['skills/support/skill.json'] = skill;
	delete files['skills/support/skill-metadata.json'];
	await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow('Export the package again.');
});

it('rejects a current snapshot absent from the content', async () => {
	const { reader, skill } = fixture();
	skill.snapshots.pop();
	await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow('Inconsistent Skill');
});

it('accepts a historical-only export without the source current snapshot', async () => {
	const { skill, reader, metadata } = fixture();
	delete metadata.currentVersionId;
	delete skill.currentVersionId;
	skill.snapshots.pop();
	expect((await parseSkillSnapshotPackage(reader)).skills).toEqual([
		{ ...skill, scope: 'instance' },
	]);
});

it('accepts a directly selected Skill with its current snapshot', async () => {
	const { manifest, skill, reader } = fixture();
	manifest.selectedSkillIds = [skill.id];
	delete manifest.agents;
	expect(await parseSkillSnapshotPackage(reader)).toEqual({
		manifest,
		skills: [{ ...skill, scope: 'instance' }],
		agents: [],
	});
});

it('accepts an Agent without a draft config or Skill entries', async () => {
	const { manifest, agent, reader } = fixture();
	delete manifest.skills;
	agent.config = null;
	expect(await parseSkillSnapshotPackage(reader)).toEqual({
		manifest,
		skills: [],
		agents: [agent],
	});
});

it.each([
	['pin', 'Agent "agent" references a missing snapshot in Skill "support".'],
	['follower', 'Agent "agent" follows Skill "support" with no current snapshot.'],
	['selected', 'Selected Skill "support" has no current snapshot.'],
	['skill', 'Agent "agent" references missing Skill "support".'],
] as const)('rejects a missing %s dependency', async (kind, message) => {
	const { skill, metadata, agent, manifest, reader } = fixture();
	if (kind === 'pin') skill.snapshots.shift();
	if (kind === 'follower') {
		agent.config!.skills![0].versionId = undefined;
		delete metadata.currentVersionId;
	}
	if (kind === 'selected') {
		manifest.selectedSkillIds = [skill.id];
		delete metadata.currentVersionId;
	}
	if (kind === 'skill') manifest.skills = [];
	await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow(message);
});

it('matches pins within their own Skill', async () => {
	const { skill, manifest, reader, files } = fixture();
	manifest.skills?.push({ id: 'other', name: 'Other', target: 'skills/other' });
	files['skills/other/skill.json'] = { snapshots: skill.snapshots };
	files['skills/other/skill-metadata.json'] = {
		id: 'other',
		currentVersionId: currentId,
	};
	expect((await parseSkillSnapshotPackage(reader)).skills.map(({ id }) => id)).toEqual([
		'support',
		'other',
	]);
	files['skills/support/skill.json'] = { snapshots: skill.snapshots.slice(1) };
	await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow('missing snapshot');
});

it.each(['skills/support/skill-metadata.json', 'agents/support/agent.json'])(
	'rejects mismatched manifest identities at %s',
	async (path) => {
		const { reader, files } = fixture();
		files[path] = { ...(files[path] as object), id: 'different' };
		await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow('does not match');
	},
);

it('rejects invalid JSON and missing files', async () => {
	const { reader } = fixture();
	reader.readFile.mockResolvedValueOnce(Buffer.from('{'));
	await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow('not valid JSON');
	reader.readFile.mockRejectedValueOnce(new Error('Missing file'));
	await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow('Missing file');
});

it.each(['scope', 'frontmatter', 'files'] as const)('rejects invalid Skill %s', async (field) => {
	const { reader, files, skill, metadata } = fixture();
	if (field === 'scope')
		files['skills/support/skill-metadata.json'] = { ...metadata, scope: 'project' };
	files['skills/support/skill.json'] = {
		snapshots: skill.snapshots.map((snapshot) => ({
			...snapshot,
			...(field === 'frontmatter' ? { frontmatter: [] } : {}),
			skill: {
				...snapshot.skill,
				...(field === 'files' ? { references: [{ path: '../guide.md', content: 'Guide' }] } : {}),
			},
		})),
	};
	await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow(
		field === 'scope'
			? 'skill-metadata.json failed schema validation'
			: 'skill.json failed schema validation',
	);
});

it('retains Preferences in the manifest for the complete package reader', async () => {
	const { manifest, reader } = fixture();
	manifest.preferences = [{ id: currentId, name: 'Rule', target: 'preferences/rule' }];
	expect((await parseSkillSnapshotPackage(reader)).manifest.preferences).toEqual([
		{ id: currentId, name: 'Rule', target: 'preferences/rule' },
	]);
});

it('validates the manifest before reading entity files', async () => {
	const { reader } = fixture();
	reader.readManifest.mockResolvedValue({ packageFormatVersion: '2' });
	await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow('manifest failed validation');
	expect(reader.readFile).not.toHaveBeenCalled();
});

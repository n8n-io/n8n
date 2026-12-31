import { mock } from 'vitest-mock-extended';

import { readSkillFiles } from '../../io/skill-files';
import type { PackageReader } from '../../io/package-reader';
import type { PackageManifest } from '../../spec/manifest.schema';
import type { SerializedVersionedSkill } from '../../spec/serialized/skill-snapshot.schema';
import type { SerializedVersionedAgent } from '../../spec/serialized/versioned-agent.schema';
import { N8nPackageParser } from '../n8n-package-parser';

const parser = new N8nPackageParser(mock(), mock(), mock(), mock());
const agentMetadata = { versionId: null, publishedVersionId: null };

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
		'agents/support/agent-metadata.json': agentMetadata,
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
		const { manifest, reader } = fixture();
		manifest.projects = [{ id: 'one', name: 'One', target: 'projects/one' }];
		manifest.skills![0].target = target;
		await expect(parser.getSkills(reader)).rejects.toThrow('Skill placement');
	},
);

it('rejects two projects that claim the same Skill directory', async () => {
	const { manifest, reader } = fixture();
	manifest.projects = ['one', 'two'].map((id) => ({ id, name: id, target: 'projects/shared' }));
	manifest.skills![0].target = 'projects/shared/skills/support';
	await expect(parser.getSkills(reader)).rejects.toThrow('Skill placement');
});

it('resolves shared pins and followers without changing their binding mode', async () => {
	const { manifest, skill, agent, reader, files } = fixture();
	manifest.agents?.push({ id: 'follower', name: 'Follower', target: 'agents/follower' });
	files['agents/follower/agent-metadata.json'] = agentMetadata;
	files['agents/follower/agent.json'] = {
		...agent,
		id: 'follower',
		config: { ...agent.config, skills: [{ type: 'skill', id: skill.id }] },
	};
	manifest.agents?.push({ id: 'shared-pin', name: 'Shared pin', target: 'agents/shared-pin' });
	files['agents/shared-pin/agent-metadata.json'] = agentMetadata;
	files['agents/shared-pin/agent.json'] = { ...agent, id: 'shared-pin' };
	const parsed = await parser.getAgentsAndSkills(reader, manifest);
	expect(parsed.skills).toEqual([{ ...skill, scope: 'project' }]);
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

it('asks for a new export when a Skill uses the old single-file format', async () => {
	const { reader, files, skill } = fixture();
	files['skills/support/skill.json'] = skill;
	delete files['skills/support/skill-metadata.json'];
	await expect(parser.getSkills(reader)).rejects.toThrow(
		'Missing file at skills/support/skill-metadata.json. Export the package again.',
	);
});

it('rejects a current snapshot absent from the content', async () => {
	const { reader, skill } = fixture();
	skill.snapshots.pop();
	await expect(parser.getSkills(reader)).rejects.toThrow('Inconsistent Skill');
});

it('accepts a historical-only export without the source current snapshot', async () => {
	const { skill, reader, metadata, manifest } = fixture();
	delete metadata.currentVersionId;
	delete skill.currentVersionId;
	skill.snapshots.pop();
	expect((await parser.getAgentsAndSkills(reader, manifest)).skills).toEqual([
		{ ...skill, scope: 'project' },
	]);
});

it('accepts a directly selected Skill with its current snapshot', async () => {
	const { manifest, skill, reader } = fixture();
	manifest.selectedSkillIds = [skill.id];
	delete manifest.agents;
	expect(await parser.getAgentsAndSkills(reader, manifest)).toEqual({
		skills: [{ ...skill, scope: 'project' }],
		agents: [],
	});
});

it('accepts an Agent without a draft config or Skill entries', async () => {
	const { manifest, agent, reader } = fixture();
	delete manifest.skills;
	agent.config = null;
	expect(await parser.getAgentsAndSkills(reader, manifest)).toEqual({
		skills: [],
		agents: [expect.objectContaining({ sourceAgentId: agent.id, config: null })],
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
	await expect(parser.getAgentsAndSkills(reader, manifest)).rejects.toThrow(message);
});

it('matches pins within their own Skill', async () => {
	const { skill, manifest, reader, files } = fixture();
	manifest.skills?.push({ id: 'other', name: 'Other', target: 'skills/other' });
	files['skills/other/skill.json'] = { snapshots: skill.snapshots };
	files['skills/other/skill-metadata.json'] = {
		id: 'other',
		currentVersionId: currentId,
	};
	expect((await parser.getAgentsAndSkills(reader, manifest)).skills.map(({ id }) => id)).toEqual([
		'support',
		'other',
	]);
	files['skills/support/skill.json'] = { snapshots: skill.snapshots.slice(1) };
	await expect(parser.getAgentsAndSkills(reader, manifest)).rejects.toThrow('missing snapshot');
});

it('rejects invalid metadata JSON and missing Skill content', async () => {
	const { reader, files } = fixture();
	reader.readFile.mockResolvedValueOnce(Buffer.from('{'));
	await expect(parser.getSkills(reader)).rejects.toThrow('not valid JSON');
	delete files['skills/support/skill.json'];
	await expect(parser.getSkills(reader)).rejects.toThrow(
		'Missing file at skills/support/skill.json',
	);
});

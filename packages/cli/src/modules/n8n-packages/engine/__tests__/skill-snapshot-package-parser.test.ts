import { mock } from 'vitest-mock-extended';

import type { PackageReader } from '../../io/package-reader';
import type { SnapshotPackageManifest } from '../../spec/manifest.schema';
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
	const skill: SerializedVersionedSkill = {
		id: 'support',
		scope: 'project',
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
	const manifest: SnapshotPackageManifest = {
		packageFormatVersion: '3',
		sourceId: 'source',
		sourceN8nVersion: '3.6.0',
		agents: [{ id: agent.id, name: agent.name, target: 'agents/support' }],
		skills: [{ id: skill.id, name: 'Support', target: 'skills/support' }],
	};
	const reader = mock<PackageReader>();
	reader.readManifest.mockImplementation(async () => manifest);
	const files: Record<string, unknown> = {
		'agents/support/agent.json': agent,
		'skills/support/skill.json': skill,
	};
	reader.readFile.mockImplementation(async (path) => {
		if (!(path in files)) throw new Error(`Missing file: ${path}`);
		return Buffer.from(JSON.stringify(files[path]));
	});
	return { manifest, skill, agent, reader, files };
}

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
	expect(parsed.skills).toEqual([skill]);
	expect(parsed.agents.map(({ config }) => config?.skills)).toEqual([
		agent.config?.skills,
		[{ type: 'skill', id: skill.id }],
		agent.config?.skills,
	]);
});

it('accepts a historical-only export without the source current snapshot', async () => {
	const { skill, reader } = fixture();
	delete skill.currentVersionId;
	skill.snapshots.pop();
	expect((await parseSkillSnapshotPackage(reader)).skills).toEqual([skill]);
});

it.each(['pin', 'follower', 'selected', 'skill'] as const)(
	'rejects a missing %s dependency',
	async (kind) => {
		const { skill, agent, manifest, reader } = fixture();
		if (kind === 'pin') skill.snapshots.shift();
		if (kind === 'follower') {
			agent.config!.skills![0].versionId = undefined;
			delete skill.currentVersionId;
		}
		if (kind === 'selected') {
			manifest.selectedSkillIds = [skill.id];
			delete skill.currentVersionId;
		}
		if (kind === 'skill') manifest.skills = [];
		await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow(/missing|no current/);
	},
);

it('matches pins within their own Skill', async () => {
	const { skill, manifest, reader, files } = fixture();
	manifest.skills?.push({ id: 'other', name: 'Other', target: 'skills/other' });
	files['skills/other/skill.json'] = { ...skill, id: 'other' };
	// Sharing a UUID across Skills is valid; it cannot satisfy the first Skill's pin.
	await expect(parseSkillSnapshotPackage(reader)).resolves.toBeDefined();
	skill.snapshots = skill.snapshots.slice(1);
	await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow('missing snapshot');
});

it.each(['skills/support/skill.json', 'agents/support/agent.json'])(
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

it('validates the manifest before reading entity files', async () => {
	const { reader } = fixture();
	reader.readManifest.mockResolvedValue({ packageFormatVersion: '2' });
	await expect(parseSkillSnapshotPackage(reader)).rejects.toThrow('manifest failed validation');
	expect(reader.readFile).not.toHaveBeenCalled();
});

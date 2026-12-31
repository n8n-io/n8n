import type { Logger } from '@n8n/backend-common';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import type { CredentialTypes } from '@/credential-types';
import type { NodeTypes } from '@/node-types';

import {
	fixtureFiles,
	looseAgentsFixture,
	projectAgentsFixture,
	writeAgentPackageFixture,
	type AgentPackageFixture,
} from '../../__tests__/fixtures/agent-package-fixtures';
import { streamToBuffer } from '../../__tests__/utils/tar-support';
import type { WorkflowSerializer } from '../../entities/workflow/workflow.serializer';
import { DirectoryPackageReader } from '../../io/directory/directory-package-reader';
import { DirectoryPackageWriter } from '../../io/directory/directory-package-writer';
import type { PackageReader } from '../../io/package-reader';
import { TarPackageReader } from '../../io/tar/tar-package-reader';
import { TarPackageWriter } from '../../io/tar/tar-package-writer';
import { PackageImportConfig } from '../../n8n-packages.config';
import type { SerializedAgent } from '../../spec/serialized/agent.schema';
import type { SerializedVersionedSkill } from '../../spec/serialized/skill-snapshot.schema';
import { N8nPackageParser } from '../n8n-package-parser';

const parser = new N8nPackageParser(
	mock<Logger>(),
	mock<NodeTypes>(),
	mock<WorkflowSerializer>(),
	mock<CredentialTypes>(),
);
const limits = new PackageImportConfig();
const agentTarget = 'agents/support';
const agentPath = `${agentTarget}/agent.json`;

function memoryReader(fixture: AgentPackageFixture): PackageReader {
	const files = fixtureFiles(fixture);
	return {
		readManifest: async () => fixture.manifest,
		readFile: async (filePath) => {
			if (!(filePath in files)) throw new Error(`Missing ${filePath}`);
			const content = files[filePath];
			return Buffer.from(typeof content === 'string' ? content : JSON.stringify(content));
		},
		listEntries: async () => Object.keys(files),
	};
}

describe('N8nPackageParser.getAgents', () => {
	let fixture: AgentPackageFixture;
	let agent: SerializedAgent;
	let directory: string | undefined;

	beforeEach(() => {
		fixture = looseAgentsFixture();
		agent = fixture.files[agentPath] as SerializedAgent;
		directory = undefined;
	});

	afterEach(async () => {
		if (directory) await rm(directory, { recursive: true, force: true });
	});

	async function readers(input: AgentPackageFixture): Promise<PackageReader[]> {
		directory = await mkdtemp(path.join(tmpdir(), 'n8n-agent-package-'));
		const tarWriter = new TarPackageWriter();
		await writeAgentPackageFixture(tarWriter, input);
		await writeAgentPackageFixture(new DirectoryPackageWriter(directory), input);
		const directoryReader = new DirectoryPackageReader(directory, limits);
		await directoryReader.listEntries();
		return [
			new TarPackageReader(await streamToBuffer(tarWriter.finalize()), limits),
			directoryReader,
		];
	}

	it('rejects unknown Skill reference fields', async () => {
		agent.config!.skills = [{ type: 'skill', id: 'shared' }];
		Object.assign(agent.config!.skills[0], { futureField: true });
		const parsed = parser.getAgents(memoryReader(fixture));

		await expect(parsed).rejects.toThrow(
			`Package Agent file at ${agentPath} failed schema validation.`,
		);
	});

	it('rejects format-1 Agents outside the declared package projects', async () => {
		const input = projectAgentsFixture();
		input.manifest.skills = [];
		delete input.manifest.projects;
		await expect(parser.getAgentsAndSkills(memoryReader(input), input.manifest)).rejects.toThrow(
			'An Agent is outside the package project scopes.',
		);
	});

	it('derives Agent placement from its folder path and rejects workflow folders', async () => {
		const nestedTarget = 'folders/team/agents/support';
		fixture.manifest.folders = [{ id: 'folder-1', name: 'Team', target: 'folders/team' }];
		fixture.manifest.agents = [{ id: agent.id, name: agent.name, target: nestedTarget }];
		fixture.files['folders/team/folder.json'] = {
			id: 'folder-1',
			name: 'Team',
			parentFolderId: null,
			resourceType: 'agent',
		};
		fixture.files[`${nestedTarget}/agent.json`] = agent;
		fixture.files[`${nestedTarget}/agent-metadata.json`] =
			fixture.files['agents/support/agent-metadata.json'];

		const [parsed] = await parser.getAgents(memoryReader(fixture));

		expect(parsed.parentFolderId).toBe('folder-1');
		fixture.files['folders/team/folder.json'] = {
			id: 'folder-1',
			name: 'Team',
			parentFolderId: null,
		};

		await expect(parser.getAgents(memoryReader(fixture))).rejects.toThrow('Agent folder');
	});

	it('scopes Agents by the requested package prefix', async () => {
		const input = projectAgentsFixture();
		delete input.manifest.projects;
		input.manifest.agents[1] = fixture.manifest.agents[1];
		Object.assign(input.files, fixture.files);

		for (const reader of await readers(input)) {
			expect((await parser.getAgents(reader)).map(({ sourceAgentId }) => sourceAgentId)).toEqual([
				'research_source',
			]);
			expect(
				(await parser.getAgents(reader, 'projects/operations/')).map(
					({ sourceAgentId }) => sourceAgentId,
				),
			).toEqual(['support_source']);
		}
	});

	it('validates manifest targets before reading Agent files in both readers', async () => {
		fixture.manifest.agents[0].target = 'agents/../other/entry';
		for (const fileName of ['agent.json', 'agent-metadata.json']) {
			fixture.files[`other/entry/${fileName}`] = fixture.files[`${agentTarget}/${fileName}`];
		}

		for (const reader of await readers(fixture)) {
			await expect(parser.getAgents(reader)).rejects.toThrow('Package manifest failed validation');
		}
	});

	it('accepts null draft configuration and version metadata with inline bodies', async () => {
		agent.config = null;
		fixture.files[`${agentTarget}/agent-metadata.json`] = {
			versionId: null,
			publishedVersionId: null,
		};

		const [parsed] = await parser.getAgents(memoryReader(fixture));
		expect(parsed).toMatchObject({
			config: null,
			availableInMCP: true,
			metadata: { versionId: null, publishedVersionId: null },
			tools: agent.tools,
		});
	});

	it.each(['agent.json', 'agent-metadata.json'])('rejects a missing %s file', async (fileName) => {
		const filePath = `${agentTarget}/${fileName}`;
		delete fixture.files[filePath];
		await expect(parser.getAgents(memoryReader(fixture))).rejects.toThrow(
			`missing Agent file at ${filePath}`,
		);
	});

	it('identifies invalid JSON by file', async () => {
		fixture.files[agentPath] = '{';
		await expect(parser.getAgents(memoryReader(fixture))).rejects.toThrow(
			`${agentPath} is not valid JSON`,
		);
	});

	const changeBody = (collection: 'tools' | 'tasks', fields: object) => () => {
		const [id, body] = Object.entries(agent[collection])[0];
		return { [collection]: { ...agent[collection], [id]: { ...body, ...fields } } };
	};
	const changeDescriptor = (fields: object) => () => {
		const { descriptor } = agent.tools.shared_tool;
		return changeBody('tools', { descriptor: { ...descriptor, ...fields } })();
	};
	const changeBodyId = (collection: 'tools' | 'tasks', id: string) => () => ({
		[collection]: { [id]: Object.values(agent[collection])[0] },
	});

	it.each<[string, 'agent.json' | 'agent-metadata.json', () => object]>([
		['a missing required field', 'agent.json', () => ({ availableInMCP: undefined })],
		[
			'a credential without a model',
			'agent.json',
			() => ({ config: { name: 'Draft', model: '', credential: 'cred-1', instructions: '' } }),
		],
		['Skill bodies in the Agent file', 'agent.json', () => ({ skills: {} })],
		['a tool without text code', 'agent.json', changeBody('tools', { code: 42 })],
		[
			'an incomplete tool descriptor',
			'agent.json',
			changeBody('tools', { descriptor: { name: 'Incomplete' } }),
		],
		[
			'a tool that claims trusted output',
			'agent.json',
			changeDescriptor({ outputTrust: 'trusted' }),
		],
		[
			'a tool input schema that is not an object',
			'agent.json',
			changeDescriptor({ inputSchema: [] }),
		],
		[
			'a tool output schema that is not an object',
			'agent.json',
			changeDescriptor({ outputSchema: false }),
		],
		[
			'a tool with a non-text instruction',
			'agent.json',
			changeDescriptor({ systemInstruction: 42 }),
		],
		['a tool with a text suspend flag', 'agent.json', changeDescriptor({ hasSuspend: 'true' })],
		[
			'a tool with an array of provider options',
			'agent.json',
			changeDescriptor({ providerOptions: [] }),
		],
		['runtime state in an Agent', 'agent.json', () => ({ createdAt: '2026-10-01' })],
		['runtime state in a tool descriptor', 'agent.json', changeDescriptor({ runtimeState: {} })],
		['a runtime field in a tool', 'agent.json', changeBody('tools', { createdAt: '2026-10-01' })],
		['an invalid tool ID', 'agent.json', changeBodyId('tools', 'invalid-id')],
		['an invalid task timezone', 'agent.json', changeBody('tasks', { timezone: 'Invalid/Zone' })],
		['a task without an objective', 'agent.json', changeBody('tasks', { objective: '' })],
		['a runtime field in a task', 'agent.json', changeBody('tasks', { createdAt: '2026-10-01' })],
		['a task ID that is too long', 'agent.json', changeBodyId('tasks', 'x'.repeat(33))],
		['missing version metadata', 'agent-metadata.json', () => ({ versionId: undefined })],
		['a runtime field in the metadata', 'agent-metadata.json', () => ({ createdAt: '2026-10-01' })],
	])('rejects %s', async (_case, fileName, change) => {
		const filePath = `${agentTarget}/${fileName}`;
		fixture.files[filePath] = { ...(fixture.files[filePath] as object), ...change() };
		await expect(parser.getAgents(memoryReader(fixture))).rejects.toThrow(
			`${filePath} failed schema validation`,
		);
	});

	it('rejects an Agent ID that does not match the manifest', async () => {
		agent.id = 'different_id';
		await expect(parser.getAgents(memoryReader(fixture))).rejects.toThrow(
			`${agentPath} declares id "different_id"`,
		);
	});

	it.each(['tools', 'tasks'] as const)('requires a body for disabled %s', async (collection) => {
		const missingId = Object.keys(agent[collection])[0];
		agent[collection] = {};
		await expect(parser.getAgents(memoryReader(fixture))).rejects.toMatchObject({
			meta: {
				issues: [
					{
						type: 'agent-invalid',
						sourceAgentId: agent.id,
						path: `${agentPath}#${collection}.${missingId}`,
					},
				],
			},
		});
	});

	it.each(['not a cron', '0 9 30 2 *'])(
		'uses the task cron validator for %s',
		async (cronExpression) => {
			agent.tasks.support_source_task.cronExpression = cronExpression;
			await expect(parser.getAgents(memoryReader(fixture))).rejects.toThrow(
				'Agent "support_source" task "support_source_task" has an invalid cron expression',
			);
		},
	);
});

describe('N8nPackageParser.getSkills', () => {
	const skillPath = 'skills/support_source_skill/skill.json';
	let fixture: AgentPackageFixture;

	beforeEach(() => {
		fixture = looseAgentsFixture();
	});

	it('reads every project skill with its scope and frontmatter', async () => {
		const skills = await parser.getSkills(memoryReader(projectAgentsFixture()));
		expect(skills.map(({ id }) => id)).toEqual(['support_source_skill', 'research_source_skill']);
		expect(skills[0]).toMatchObject({
			scope: 'project',
			snapshots: [{ skill: { name: 'Support reference' }, frontmatter: { license: 'MIT' } }],
		});
	});

	it.each([
		['an ID that differs from the manifest', { id: 'other_skill' }, 'does not match the manifest'],
		['the scope of one Agent', { scope: 'agent' }, 'failed schema validation'],
		['a skill that names an Agent', { agentId: 'support_source' }, 'failed schema validation'],
		[
			'invalid n8n Assistant availability',
			{ availableToAssistant: 'true' },
			'failed schema validation',
		],
	])('rejects %s', async (_case, fields, message) => {
		fixture.files[skillPath] = { ...(fixture.files[skillPath] as object), ...fields };
		await expect(parser.getSkills(memoryReader(fixture))).rejects.toThrow(message);
	});

	it.each([
		['a non-text instruction', { instructions: 42 }],
		['instructions without text', { instructions: '   ' }],
		['a reference outside the skill', { references: [{ path: '../guide.md', content: 'Guide' }] }],
		[
			'invalid binary content',
			{ references: [{ path: 'assets/icon.png', content: 'not base64', isBinary: true }] },
		],
		['binary data in a text file', { references: [{ path: 'guide.md', content: 'a\0b' }] }],
		[
			'duplicate references',
			{
				references: [
					{ path: 'guide.md', content: 'First' },
					{ path: 'guide.md', content: 'Second' },
				],
			},
		],
		['allowed tools', { allowedTools: ['lookup'] }],
		['a runtime field', { createdAt: '2026-10-01' }],
	])('rejects a skill body with %s', async (_case, fields) => {
		const file = fixture.files[skillPath] as SerializedVersionedSkill;
		const [snapshot] = file.snapshots;
		fixture.files[skillPath] = {
			...file,
			snapshots: [{ ...snapshot, skill: { ...snapshot.skill, ...fields } }],
		};
		await expect(parser.getSkills(memoryReader(fixture))).rejects.toThrow(
			`${skillPath} failed schema validation`,
		);
	});

	it('rejects an invalid skill ID', async () => {
		fixture.manifest.skills[0].id = 'invalid id';
		fixture.files[skillPath] = { ...(fixture.files[skillPath] as object), id: 'invalid id' };
		await expect(parser.getSkills(memoryReader(fixture))).rejects.toThrow(
			'skills/support_source_skill/skill-metadata.json failed schema validation',
		);
	});
});

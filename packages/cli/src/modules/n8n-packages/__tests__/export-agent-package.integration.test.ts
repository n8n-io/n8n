import { ModuleRegistry } from '@n8n/backend-common';
import { AgentJsonConfigSchema } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { ConflictError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import { registerSkillUsage } from '@/modules/agents/register-skill-usage';
import { AgentSkillDependency } from '@/modules/agents/entities/agent-skill-dependency.entity';
import { AgentVersionSkillDependency } from '@/modules/agents/entities/agent-version-skill-dependency.entity';
import type { Agent } from '@/modules/agents/entities/agent.entity';
import { AgentHistoryRepository } from '@/modules/agents/repositories/agent-history.repository';
import { AgentHistory } from '@/modules/agents/entities/agent-history.entity';
import { AgentTaskSnapshot } from '@/modules/agents/entities/agent-task-snapshot.entity';
import { AgentTaskSnapshotRepository } from '@/modules/agents/repositories/agent-task-snapshot.repository';
import { AgentTaskRepository } from '@/modules/agents/repositories/agent-task.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { AgentSkillRepository } from '@/modules/agents/repositories/agent-skill.repository';
import { fromAgentDocument } from '@/modules/agents/json-config/agent-document';
import {
	createSkill,
	createSkillVersion,
	deleteSkill,
	readSkillTables,
	toSkillContent,
} from '@n8n/backend-module-skills/testing';
import type { CredentialTypes } from '@/credential-types';
import { packagedModules } from '@/modules/modules.manifest';
import type { NodeTypes } from '@/node-types';
import { createAgent } from '@test-integration/db/agents';
import { saveCredential } from '@test-integration/db/credentials';
import { createOwner } from '@test-integration/db/users';

import { N8nPackageParser } from '../engine/n8n-package-parser';
import { AgentExporter } from '../entities/agent/agent.exporter';
import type { WorkflowSerializer } from '../entities/workflow/workflow.serializer';
import { DirectoryPackageReader } from '../io/directory/directory-package-reader';
import { DirectoryPackageWriter } from '../io/directory/directory-package-writer';
import { TarPackageReader } from '../io/tar/tar-package-reader';
import { TarPackageWriter } from '../io/tar/tar-package-writer';
import { CapturingWriter } from '../io/__tests__/utils/capturing-writer';
import { N8nPackagesService } from '../n8n-packages.service';
import { PackageImportConfig } from '../n8n-packages.config';
import { ExportVersionPolicy } from '../n8n-packages.types';
import type { ManifestEntry, PackageManifest } from '../spec/manifest.schema';
import { serializedAgentSchema, type SerializedAgent } from '../spec/serialized/agent.schema';
import {
	skillContentSchema,
	serializedVersionedSkillSchema,
} from '../spec/serialized/skill-snapshot.schema';
import { SkillExporter, type SkillExportRequest } from '../entities/skill/skill.exporter';
import { looseAgentsFixture } from './fixtures/agent-package-fixtures';
import { streamToBuffer } from './utils/tar-support';

const parser = new N8nPackageParser(
	mock<Logger>(),
	mock<NodeTypes>(),
	mock<WorkflowSerializer>(),
	mock<CredentialTypes>(),
);
const limits = new PackageImportConfig();
const sources: {
	agent: Agent;
	draft: SerializedAgent;
	published: SerializedAgent;
	draftSkillVersionId: string;
}[] = [];
let project: Project;
let owner: User;
let exporter: AgentExporter;
let agentRepository: AgentRepository;
let historyRepository: AgentHistoryRepository;
let taskRepository: AgentTaskRepository;
let taskSnapshotRepository: AgentTaskSnapshotRepository;
let directory: string;

async function readSourceRecords() {
	const { manager } = agentRepository;
	return await Promise.all([
		agentRepository.find({ order: { id: 'ASC' } }),
		Container.get(DataSource)
			.getRepository(AgentHistory)
			.find({ order: { versionId: 'ASC' } }),
		taskRepository.find({ order: { id: 'ASC' } }),
		Container.get(DataSource)
			.getRepository(AgentTaskSnapshot)
			.find({ order: { versionId: 'ASC', taskId: 'ASC' } }),
		// The skill rows of the agents, so an export that changes them fails too.
		readSkillTables(),
		manager.find(AgentSkillDependency, { order: { agentId: 'ASC', skillId: 'ASC' } }),
		manager.find(AgentVersionSkillDependency, {
			order: { agentVersionId: 'ASC', skillId: 'ASC' },
		}),
	]);
}

beforeAll(async () => {
	await testModules.loadModules(['skills', 'agents', 'n8n-packages'], packagedModules);
	await testDb.init();
	registerSkillUsage();
	Container.get(ModuleRegistry).settings.set('agents', { enabled: true });
	agentRepository = Container.get(AgentRepository);
	historyRepository = Container.get(AgentHistoryRepository);
	taskRepository = Container.get(AgentTaskRepository);
	taskSnapshotRepository = Container.get(AgentTaskSnapshotRepository);
	exporter = Container.get(AgentExporter);
	project = await createTeamProject('Operations');
	owner = await createOwner();
	const fixture = looseAgentsFixture();
	for (const entry of fixture.manifest.agents) {
		const draft = serializedAgentSchema.parse(fixture.files[`${entry.target}/agent.json`]);
		// A skill of a saved agent is a skill of the skills module: it has its own id, no
		// `enabled` flag on the ref, and no `allowedTools`.
		const skillId = `${draft.id}_skill`;
		const skillEntry = fixture.manifest.skills.find(({ id }) => id === skillId)!;
		const {
			snapshots: [{ skill: draftSkill, frontmatter }],
		} = serializedVersionedSkillSchema.parse(fixture.files[`${skillEntry.target}/skill.json`]);
		draft.config = {
			...AgentJsonConfigSchema.parse(draft.config),
			skills: [{ type: 'skill', id: skillId }],
		};
		const published = structuredClone(draft);
		published.config = {
			...AgentJsonConfigSchema.parse(published.config),
			instructions: 'Published configuration',
			integrations: [{ type: 'n8n_chat', credentialId: '' }],
		};
		const publishedSkill = { ...draftSkill, instructions: 'Published skill' };
		// v1 is the published text, v2 the text the draft follows.
		const { versionId: publishedSkillVersionId } = await createSkill({
			id: skillId,
			projectId: project.id,
			content: toSkillContent(publishedSkill, frontmatter),
		});
		published.config.skills = [{ type: 'skill', id: skillId, versionId: publishedSkillVersionId }];
		const { versionId: draftSkillVersionId } = await createSkillVersion(
			skillId,
			toSkillContent(draftSkill, frontmatter),
		);
		published.tools.shared_tool.code = 'throw new Error("Published tool must not run");';
		published.tasks[`${entry.id}_task`] = {
			name: 'Published schedule',
			objective: 'Published objective',
			cronExpression: '0 12 * * 1',
			timezone: 'Europe/Vienna',
		};
		const agent = await createAgent({
			id: draft.id,
			name: draft.name,
			projectId: project.id,
			schema: draft.config && fromAgentDocument(draft.config).config,
			tools: draft.tools,
			availableInMCP: draft.availableInMCP,
			integrations: [{ type: 'slack', credentialId: 'current-slack' }],
			versionId: `${draft.id}_draft`,
			activeVersionId: null,
			revision: 0,
		});
		await taskRepository.save(
			Object.entries(draft.tasks).map(([id, task]) => ({
				id,
				agentId: agent.id,
				...task,
			})),
		);
		const history = await historyRepository.saveVersion(
			{
				versionId: `${agent.id}_published`,
				agentId: agent.id,
				schema: fromAgentDocument(published.config).config,
				tools: published.tools,
				publishedBy: 'Package test',
			},
			{},
		);
		await Container.get(AgentSkillRepository).replaceDependencies(agent.id, [{ skillId }]);
		await Container.get(AgentSkillRepository).insertPins([
			{ agentVersionId: history.versionId, skillId, skillVersionId: publishedSkillVersionId },
		]);
		await taskSnapshotRepository.saveForVersion(
			Object.entries(published.tasks).map(([taskId, task]) => ({
				versionId: history.versionId,
				taskId,
				enabled: false,
				...task,
				timezone: task.timezone ?? null,
			})),
			{},
		);
		await agentRepository.setActiveVersionFenced(
			agent.id,
			agent.publicationRevision,
			history.versionId,
		);
		sources.push({
			agent: (await agentRepository.findById(agent.id))!,
			draft,
			published,
			draftSkillVersionId,
		});
	}
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	directory = await mkdtemp(path.join(tmpdir(), 'n8n-agent-export-'));
});

afterEach(async () => {
	delete process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS;
	await rm(directory, { recursive: true, force: true });
});

it.each([
	{ prefix: '', policy: ExportVersionPolicy.Latest, selected: 'draft' },
	{ prefix: '', policy: ExportVersionPolicy.PublishedStrict, selected: 'published' },
	{ prefix: 'projects/operations', policy: ExportVersionPolicy.Latest, selected: 'draft' },
	{
		prefix: 'projects/operations',
		policy: ExportVersionPolicy.PublishedStrict,
		selected: 'published',
	},
] as const)(
	'round-trips $selected definitions at "$prefix" without changing source records',
	async ({ prefix, policy, selected }) => {
		const before = await readSourceRecords();
		const archive = new TarPackageWriter();
		const loose = new DirectoryPackageWriter(directory);
		const entries: ManifestEntry[] = [];
		const skillUsers: SkillExportRequest['agents'] = [];
		for (const { agent } of sources) {
			const snapshot = (await exporter.prepare(agent, policy))!;
			expect(snapshot.projectId).toBe(project.id);
			const entry = await exporter.write(snapshot, archive, prefix);
			expect(await exporter.write(snapshot, loose, prefix)).toEqual(entry);
			entries.push(entry);
			skillUsers.push({
				projectId: project.id,
				skills: snapshot.content.config?.skills ?? [],
			});
		}
		const projectTargetsById = prefix ? new Map([[project.id, prefix]]) : undefined;
		const skillExporter = Container.get(SkillExporter);
		const skillExport = await skillExporter.export({
			user: owner,
			writer: archive,
			agents: skillUsers,
			projectTargetsById,
		});
		expect(
			await skillExporter.export({
				user: owner,
				writer: loose,
				agents: skillUsers,
				projectTargetsById,
			}),
		).toEqual(skillExport);
		const manifest: PackageManifest = {
			...looseAgentsFixture().manifest,
			agents: entries,
			skills: skillExport.entries,
			requirements: undefined,
			projects: prefix ? [{ id: project.id, name: project.name, target: prefix }] : undefined,
		};
		for (const writer of [archive, loose]) {
			await writer.writeFile('manifest.json', JSON.stringify(manifest));
			if (prefix)
				await writer.writeFile(
					`${prefix}/project.json`,
					JSON.stringify({ id: project.id, name: project.name }),
				);
		}
		const archiveReader = new TarPackageReader(await streamToBuffer(archive.finalize()), limits);
		const directoryReader = new DirectoryPackageReader(directory, limits);
		await directoryReader.listEntries();
		const basePrefix = prefix ? `${prefix}/` : '';
		const parsed = await parser.getAgents(archiveReader, basePrefix);
		expect(await parser.getAgents(directoryReader, basePrefix)).toEqual(parsed);
		expect(parsed).toHaveLength(2);
		for (const [index, source] of sources.entries()) {
			const { id, ...content } = source[selected];
			const integrations = [{ type: 'slack', credentialId: '' }];
			if (selected === 'published') integrations.push({ type: 'n8n_chat', credentialId: '' });
			expect(parsed[index]).toEqual({
				...content,
				sourceAgentId: id,
				parentFolderId: null,
				isArchived: false,
				config: { ...content.config, integrations },
				metadata: {
					versionId: selected === 'draft' ? source.agent.versionId : source.agent.activeVersionId,
					publishedVersionId: source.agent.activeVersionId,
				},
			});
		}
		const skills = await parser.getSkills(archiveReader);
		expect(await parser.getSkills(directoryReader)).toEqual(skills);
		expect(
			skillExport.entries.every(({ target }) => target.startsWith(`${basePrefix}skills/`)),
		).toBe(true);
		expect(skills).toEqual(
			sources.map(({ agent, published, draftSkillVersionId }) => ({
				id: `${agent.id}_skill`,
				scope: 'project',
				...(prefix ? { sourceProjectId: project.id } : {}),
				...(selected === 'draft' ? { currentVersionId: draftSkillVersionId } : {}),
				snapshots: [
					{
						versionId:
							selected === 'draft' ? draftSkillVersionId : published.config!.skills![0].versionId,
						skill: expect.objectContaining({
							instructions: selected === 'draft' ? 'Read references/guide.md.' : 'Published skill',
						}),
						frontmatter: { license: 'MIT' },
					},
				],
			})),
		);
		expect(await readSourceRecords()).toEqual(before);
	},
);

it('exports a skill whose ID contains hyphens', async () => {
	const body = { name: 'Release notes', description: 'Notes.', instructions: 'Write notes.' };
	await createSkill({
		id: 'release-notes',
		projectId: project.id,
		source: 'agent',
		content: toSkillContent(body),
	});
	const writer = new DirectoryPackageWriter(directory);
	const { entries } = await Container.get(SkillExporter).export({
		user: owner,
		writer,
		agents: [{ projectId: project.id, skills: [{ id: 'release-notes' }] }],
	});
	expect(entries).toEqual([
		{
			id: 'release-notes',
			name: 'Release notes',
			target: 'skills/release-notes-release-notes',
		},
	]);
	await deleteSkill('release-notes');
});

it('rejects a stale draft through the definition service', async () => {
	const agent = sources[0].agent;
	await expect(exporter.prepare({ ...agent, revision: agent.revision - 1 })).rejects.toThrow(
		ConflictError,
	);
});

it.each([
	{ versionPolicy: ExportVersionPolicy.Latest, preview: true, pinned: false },
	{ versionPolicy: ExportVersionPolicy.PublishedStrict, preview: true, pinned: true },
	{ versionPolicy: ExportVersionPolicy.PublishedStrict, preview: false, pinned: false },
])(
	'writes format 1 for $versionPolicy with preview $preview (pinned: $pinned)',
	async ({ versionPolicy, preview, pinned }) => {
		if (preview) process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS = 'true';
		const agent = sources[0].agent;
		const writer = new CapturingWriter();
		const { manifest } = await Container.get(N8nPackagesService).exportPackageToWriter(
			{ user: owner, agentIds: [agent.id], versionPolicy },
			writer,
		);

		// Without the preview flag, the published version follows the latest Skill version.
		expect(manifest.packageFormatVersion).toBe('1');
		expect(manifest.skills).toEqual([expect.objectContaining({ id: `${agent.id}_skill` })]);
		const skillFile = writer.files.find(({ path }) => path.endsWith('/skill.json'));
		const metadata = writer.files.find(({ path }) => path.endsWith('/skill-metadata.json'));
		const exportedSkill = skillContentSchema.parse(JSON.parse(skillFile!.content));
		const versionId = pinned
			? sources[0].published.config!.skills![0].versionId
			: sources[0].draftSkillVersionId;
		expect(exportedSkill.snapshots.map((snapshot) => snapshot.versionId)).toEqual([versionId]);
		expect(JSON.parse(metadata!.content)).toEqual({
			id: `${agent.id}_skill`,
			...(preview ? { availableToAssistant: false, availableToMCP: false } : {}),
			...(pinned ? {} : { currentVersionId: versionId }),
		});
		const agentFile = writer.files.find(({ path }) => path.endsWith('/agent.json'));
		const exportedAgent = serializedAgentSchema.parse(JSON.parse(agentFile!.content));
		expect(exportedAgent.config?.skills).toEqual([
			pinned
				? { type: 'skill', id: `${agent.id}_skill`, versionId }
				: { type: 'skill', id: `${agent.id}_skill` },
		]);
	},
);

it('exports channels without credential IDs and requires no channel-only credential', async () => {
	const model = await saveCredential(
		{ name: 'Model', type: 'openAiApi', data: { apiKey: 'key' } },
		{ project, role: 'credential:owner' },
	);
	const slack = await saveCredential(
		{ name: 'Slack', type: 'slackApi', data: { accessToken: 'token' } },
		{ project, role: 'credential:owner' },
	);
	const config = AgentJsonConfigSchema.parse({
		name: 'Channels',
		model: 'openai/gpt-4o',
		credential: model.id,
		instructions: '',
	});
	const agent = await createAgent({
		id: 'channels_agent',
		name: 'Channels',
		projectId: project.id,
		schema: fromAgentDocument(config).config,
		integrations: [{ type: 'slack', credentialId: slack.id }],
		versionId: 'channels_draft',
	});
	const writer = new CapturingWriter();

	const { manifest } = await Container.get(N8nPackagesService).exportPackageToWriter(
		{ user: owner, agentIds: [agent.id] },
		writer,
	);

	expect(manifest.requirements?.credentials?.map(({ id }) => id)).toEqual([model.id]);
	expect(manifest.credentials?.map(({ id }) => id)).toEqual([model.id]);
	expect(writer.files.filter(({ path }) => path.endsWith('/credential.json'))).toHaveLength(1);
	const content = serializedAgentSchema.parse(
		JSON.parse(writer.files.find(({ path }) => path.endsWith('/agent.json'))!.content),
	);
	expect(content.config?.integrations).toEqual([{ type: 'slack', credentialId: '' }]);
	await agentRepository.delete(agent.id);
});
it('skips an archived Agent in a project export unless the request includes archived entities', async () => {
	const archived = await createAgent({
		id: 'archived_agent',
		name: 'Archived',
		projectId: project.id,
		schema: null,
		versionId: 'archived_draft',
		isArchived: true,
	});
	const service = Container.get(N8nPackagesService);
	const exportedIds = async (request: { projectIds?: string[]; agentIds?: string[] }) => {
		const { manifest } = await service.exportPackageToWriter(
			{ user: owner, ...request },
			new CapturingWriter(),
		);
		return manifest.agents?.map(({ id }) => id) ?? [];
	};

	expect(await exportedIds({ projectIds: [project.id] })).not.toContain(archived.id);
	expect(await exportedIds({ agentIds: [archived.id] })).toEqual([archived.id]);

	const writer = new CapturingWriter();
	const { manifest } = await service.exportPackageToWriter(
		{ user: owner, projectIds: [project.id], includeArchived: true },
		writer,
	);
	const entry = manifest.agents?.find(({ id }) => id === archived.id);
	expect(
		JSON.parse(writer.files.find(({ path }) => path === `${entry?.target}/agent.json`)!.content),
	).toMatchObject({ isArchived: true });
	await agentRepository.delete(archived.id);
});

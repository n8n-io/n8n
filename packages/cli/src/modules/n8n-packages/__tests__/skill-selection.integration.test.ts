import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import {
	AiPreferenceService,
	InstanceWriteAccessService,
	TelemetryProxy,
} from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';

import { CredentialTypes } from '@/credential-types';
import { storedAgentConfig } from '@/modules/agents/__tests__/test-utils/stored-agent-config';
import { AgentSkillRefsService } from '@/modules/agents/agent-skill-refs.service';
import { AgentRuntimeCacheService } from '@/modules/agents/agent-runtime-cache.service';
import { AgentUpdateBroadcaster } from '@/modules/agents/agent-update-broadcaster';
import { AgentHistoryRepository } from '@/modules/agents/repositories/agent-history.repository';
import { AgentPublishHistoryRepository } from '@/modules/agents/repositories/agent-publish-history.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { registerSkillUsage } from '@/modules/agents/register-skill-usage';
import { SkillAccessService, SkillService, SkillSyncGate, getSkillHash } from '@/modules/skills';
import { ForbiddenError } from '@n8n/errors';
import {
	createSkill,
	createSkillVersion,
	deleteAllSkills,
	findSkill,
	findSkillIds,
	findLatestSkillVersion,
	linkSkill,
	readSkillTables,
} from '@/modules/skills/testing';
import { createMember, createOwner } from '@test-integration/db/users';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createAgent } from '@test-integration/db/agents';
import { LicenseMocker } from '@test-integration/license';
import { ProjectService } from '@/services/project.service.ee';
import { AiPreferenceSettingsService } from '@/services/ai-preference-settings.service';

import { importPackageRequest } from './fixtures/import-request';
import { streamToBuffer } from './utils/tar-support';
import { buildWorkflowCallingSubWorkflow } from './utils/test-builders';
import { SkillImporter } from '../entities/skill/skill-importer';
import { N8nPackagesService } from '../n8n-packages.service';
import { TarPackageReader } from '../io/tar/tar-package-reader';
import { TarPackageWriter } from '../io/tar/tar-package-writer';
import { N8nPackageParser } from '../engine/n8n-package-parser';
import { ImportOrchestrator } from '../engine/import-orchestrator';
import { PackageImportConfig } from '../n8n-packages.config';
import type { SerializedSkill } from '../spec/serialized/skill.schema';
import { parseSkillSnapshotPackage } from '../engine/skill-snapshot-package-parser';

mockInstance(TelemetryProxy);
mockInstance(AgentRuntimeCacheService);
mockInstance(AgentUpdateBroadcaster);
mockInstance(CredentialTypes).recognizes.mockReturnValue(true);
const license = new LicenseMocker();
let owner: User;
let destination: Project;
let service: N8nPackagesService;
const content = {
	name: 'Writing guide',
	description: 'Write clear text.',
	instructions: 'Read references/style.md.',
	frontmatter: { license: 'MIT', metadata: { audience: 'team' } },
	files: [{ path: 'references/style.md', content: '# Style\nUse short sentences.\n' }],
};
const agentSchema = storedAgentConfig({
	name: 'Test agent',
	model: 'openai/gpt-4.1-mini',
	instructions: 'Use the attached Skills.',
});

beforeAll(async () => {
	await testModules.loadModules(['skills', 'agents', 'n8n-packages']);
	await testDb.init();
	registerSkillUsage();
	license.mockLicenseState(Container.get(LicenseState));
	owner = await createOwner();
	destination = await createTeamProject('Destination', owner);
	service = Container.get(N8nPackagesService);
}, 60_000);

beforeEach(async () => {
	vi.restoreAllMocks();
	Container.get(ModuleRegistry).settings.set('agents', { enabled: true });
	Container.get(InstanceWriteAccessService).setReadOnly(false);
	await deleteAllSkills();
});

afterEach(() => {
	delete process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS;
});

afterAll(async () => {
	Container.get(InstanceWriteAccessService).setReadOnly(false);
	await testDb.terminate();
});

async function archive(skills: SerializedSkill[], version = '2', agentSkillIds?: string[]) {
	const writer = new TarPackageWriter();
	for (const skill of skills)
		writer.writeFile(`skills/${skill.id}/skill.json`, JSON.stringify(skill));
	if (agentSkillIds) {
		writer.writeFile(
			'agents/imported/agent-metadata.json',
			JSON.stringify({ versionId: 'draft', publishedVersionId: null }),
		);
		writer.writeFile(
			'agents/imported/agent.json',
			JSON.stringify({
				id: 'imported-agent',
				name: 'Imported agent',
				availableInMCP: false,
				config: {
					name: 'Imported agent',
					model: '',
					instructions: '',
					skills: agentSkillIds.map((id) => ({ type: 'skill', id })),
				},
				tools: {},
				tasks: {},
			}),
		);
	}
	writer.writeFile(
		'manifest.json',
		JSON.stringify({
			packageFormatVersion: version,
			sourceN8nVersion: '2.0.0',
			sourceId: 'source',
			skills: skills.map(({ id, skill }) => ({ id, name: skill.name, target: `skills/${id}` })),
			...(agentSkillIds
				? { agents: [{ id: 'imported-agent', name: 'Imported agent', target: 'agents/imported' }] }
				: {}),
			...(version === '2' ? { selectedSkillIds: skills.map(({ id }) => id) } : {}),
		}),
	);
	return await streamToBuffer(writer.finalize());
}

function packaged(id = 'skill_one', scope: 'project' | 'instance' = 'project'): SerializedSkill {
	return {
		id,
		scope,
		skill: {
			name: content.name,
			description: content.description,
			instructions: content.instructions,
			references: content.files,
		},
		frontmatter: content.frontmatter,
	};
}

async function importSkills(
	packageBuffer: Buffer,
	overrides: Partial<Parameters<typeof importPackageRequest>[0]> = {},
) {
	return await service.importPackage(
		importPackageRequest({
			user: owner,
			projectId: destination.id,
			conflictPolicy: 'new-version',
			packageBuffer,
			...overrides,
		}),
	);
}

it.each(['project', 'instance'] as const)(
	'round-trips a selected %s Skill into an empty destination',
	async (scope) => {
		const source = await createTeamProject('Source', owner);
		const { id } = await createSkill({
			projectId: scope === 'project' ? source.id : null,
			createdById: owner.id,
			content,
		});
		const exported = await service.exportPackage({ user: owner, skillIds: [id] });
		const packageBuffer = await streamToBuffer(exported.stream);
		expect(exported.counts.skills).toBe(1);
		const reader = new TarPackageReader(packageBuffer, new PackageImportConfig());
		// Without Agent pins, a Skill selection keeps format 2, so older destinations can read it.
		expect(await Container.get(N8nPackageParser).getManifest(reader)).toMatchObject({
			packageFormatVersion: '2',
			selectedSkillIds: [id],
		});
		await deleteAllSkills();
		const result = await importSkills(packageBuffer);
		expect(result.counts.skills).toMatchObject({ created: 1, updated: 0 });
		expect(await findSkill(id)).toMatchObject({
			projectId: scope === 'project' ? destination.id : null,
			source: 'import',
		});
		expect(await findLatestSkillVersion(id)).toMatchObject({ ...content, version: 1 });
		const repeated = await importSkills(packageBuffer);
		expect(repeated.counts.skills).toMatchObject({ created: 0, unchanged: 1 });
		expect(await findLatestSkillVersion(id)).toMatchObject({ version: 1 });
	},
);

it.each(['follower', 'selected', 'pins only', 'distinct pins'] as const)(
	'round-trips only required versions with %s and retains their transfer identities',
	async (mode) => {
		process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS = 'true';
		const source = await createTeamProject('Versioned Skills', owner);
		const { id } = await createSkill({ projectId: source.id, content });
		await createSkillVersion(id, { ...content, instructions: 'Version 2.' });
		const pinned = await createSkillVersion(id, {
			...content,
			instructions: 'Version 3.',
			frontmatter: { edition: 3 },
			files: [{ path: 'references/style.md', content: 'Version 3 file.' }],
		});
		await createSkillVersion(id, { ...content, instructions: 'Version 4.' });
		const current = await createSkillVersion(id, { ...content, instructions: 'Version 5.' });
		const refs = Container.get(AgentSkillRefsService);
		const agents = [];
		for (const name of [
			'Pinned',
			mode === 'distinct pins' ? 'Other pin' : 'Shared pin',
			...(mode === 'follower' ? ['Follower'] : []),
		]) {
			const agent = await createAgent({ projectId: source.id, name, schema: agentSchema });
			await refs.replaceDraftRefs(
				agent,
				[
					{
						type: 'skill',
						id,
						...(name === 'Follower'
							? {}
							: { versionId: name === 'Other pin' ? current.versionId : pinned.versionId }),
					},
				],
				{},
			);
			agents.push(agent);
		}
		const exported = await service.exportPackage({
			user: owner,
			agentIds: agents.map(({ id }) => id),
			...(mode === 'selected' ? { skillIds: [id] } : {}),
		});
		const buffer = await streamToBuffer(exported.stream);
		const parsed = await parseSkillSnapshotPackage(
			new TarPackageReader(buffer, new PackageImportConfig()),
		);
		expect(parsed.skills).toHaveLength(1);
		const skill = parsed.skills[0];
		expect(skill.currentVersionId).toBe(
			mode === 'pins only' || mode === 'distinct pins' ? undefined : current.versionId,
		);
		expect(skill.snapshots).toHaveLength(mode === 'pins only' ? 1 : 2);
		expect(skill.snapshots.find(({ versionId }) => versionId === pinned.versionId)).toEqual({
			versionId: pinned.versionId,
			skill: {
				name: content.name,
				description: content.description,
				instructions: 'Version 3.',
				references: [{ path: 'references/style.md', content: 'Version 3 file.' }],
			},
			frontmatter: { edition: 3 },
		});
		expect(parsed.agents.map(({ config }) => config!.skills)).toEqual([
			[{ type: 'skill', id, versionId: pinned.versionId }],
			[
				{
					type: 'skill',
					id,
					versionId: mode === 'distinct pins' ? current.versionId : pinned.versionId,
				},
			],
			...(mode === 'follower' ? [[{ type: 'skill', id }]] : []),
		]);
		await deleteAllSkills();
		await Container.get(AgentRepository).delete(agents.map(({ id }) => id));
		const imported = await importSkills(buffer);
		const skills = Container.get(SkillService);
		const firstVersion = await skills.getVersion(owner, id, 1);
		expect(firstVersion).toMatchObject({
			skill: {
				instructions: 'Version 3.',
				references: [{ path: 'references/style.md', content: 'Version 3 file.' }],
			},
		});
		expect(await findLatestSkillVersion(id)).toMatchObject({
			version: mode === 'pins only' ? 1 : 2,
			instructions: mode === 'pins only' ? 'Version 3.' : 'Version 5.',
		});
		const localPin = imported.agents[0].skillRefs![0].versionId;
		expect(localPin).toBe(firstVersion.id);
		expect(localPin).not.toBe(pinned.versionId);
		const secondPin =
			mode === 'distinct pins' ? (await skills.getVersion(owner, id, 2)).id : localPin;
		expect(imported.agents[1].skillRefs).toEqual([{ type: 'skill', id, versionId: secondPin }]);
		if (mode === 'follower') expect(imported.agents[2].skillRefs).toEqual([{ type: 'skill', id }]);
		const transferred = await service.exportPackage({
			user: owner,
			agentIds: imported.agents.map(({ localId }) => localId),
			...(mode === 'selected' ? { skillIds: [id] } : {}),
		});
		const transferredBuffer = await streamToBuffer(transferred.stream);
		const next = await parseSkillSnapshotPackage(
			new TarPackageReader(transferredBuffer, new PackageImportConfig()),
		);
		expect(next.skills).toEqual(parsed.skills);
		expect(next.agents.map(({ config }) => config!.skills)).toEqual(
			parsed.agents.map(({ config }) => config!.skills),
		);
		const repeated = await importSkills(transferredBuffer);
		expect(repeated.counts.skills).toMatchObject({ created: 0, updated: 0, unchanged: 1 });
	},
);

it('exports a pinned Agent as a follower of the latest version without the preview flag', async () => {
	const source = await createTeamProject('Pins without the preview flag', owner);
	const { id, versionId: pinnedVersionId } = await createSkill({ projectId: source.id, content });
	await createSkillVersion(id, { ...content, instructions: 'Version 2.' });
	const agent = await createAgent({ projectId: source.id, name: 'Pinned', schema: agentSchema });
	await Container.get(AgentSkillRefsService).replaceDraftRefs(
		agent,
		[{ type: 'skill', id, versionId: pinnedVersionId }],
		{},
	);

	const exported = await service.exportPackage({ user: owner, agentIds: [agent.id] });

	const reader = new TarPackageReader(
		await streamToBuffer(exported.stream),
		new PackageImportConfig(),
	);
	const parser = Container.get(N8nPackageParser);
	const manifest = await parser.getManifest(reader);
	expect(manifest.packageFormatVersion).toBe('1');
	expect(await parser.getSkills(reader, manifest)).toEqual([
		expect.objectContaining({ id, skill: expect.objectContaining({ instructions: 'Version 2.' }) }),
	]);
	const [exportedAgent] = await parser.getAgents(reader);
	expect(exportedAgent.config?.skills).toEqual([{ type: 'skill', id }]);
});

it.each([true, false])(
	'exports Skills from dependency projects with includeAgents=%s',
	async (includeAgents) => {
		const selected = await createTeamProject('Selected', owner);
		const dependency = await createTeamProject('Dependency', owner);
		const workflow = await createWorkflow(
			{ name: 'Dependency', nodes: [], connections: {} },
			dependency,
		);
		await buildWorkflowCallingSubWorkflow({
			name: 'Parent',
			project: selected,
			subWorkflowId: workflow.id,
		});
		const { id } = await createSkill({ projectId: dependency.id, content });
		const exported = await service.exportPackage({
			user: owner,
			projectIds: [selected.id],
			skillIds: [id],
			includeAgents,
			dependencyPolicy: 'include-in-package',
		});
		const reader = new TarPackageReader(
			await streamToBuffer(exported.stream),
			new PackageImportConfig(),
		);
		const manifest = await Container.get(N8nPackageParser).getManifest(reader);
		expect(manifest.packageFormatVersion).toBe('2');
		const target = manifest.projects!.find(({ id }) => id === dependency.id)!.target;
		expect(manifest.skills).toEqual([
			expect.objectContaining({ id, target: expect.stringMatching(`^${target}/skills/`) }),
		]);
	},
);

it.each([
	{ linked: true, pinned: false },
	{ linked: false, pinned: false },
	{ linked: true, pinned: true },
])(
	'exports saved source content (active link: $linked, pinned by an Agent: $pinned)',
	async ({ linked, pinned }) => {
		if (pinned) process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS = 'true';
		vi.spyOn(Container.get(SkillSyncGate), 'isEnabled', 'get').mockReturnValue(false);
		const source = await createTeamProject('Saved source content', owner);
		const { id, versionId } = await createSkill({
			projectId: source.id,
			source: 'github',
			content,
		});
		if (linked)
			await linkSkill(
				id,
				{ projectId: source.id, createdById: owner.id },
				{ pendingContentHash: 'pending' },
			);
		const agent = pinned
			? await createAgent({ projectId: source.id, name: 'Pinned', schema: agentSchema })
			: undefined;
		if (agent) {
			await Container.get(AgentSkillRefsService).replaceDraftRefs(
				agent,
				[{ type: 'skill', id, versionId }],
				{},
			);
		}
		const saved = {
			name: content.name,
			description: content.description,
			instructions: content.instructions,
			references: content.files,
		};
		const before = await readSkillTables();
		const exported = await service.exportPackage({
			user: owner,
			skillIds: [id],
			...(agent ? { agentIds: [agent.id] } : {}),
		});
		const buffer = await streamToBuffer(exported.stream);
		const reader = new TarPackageReader(buffer, new PackageImportConfig());
		// Only an Agent pin needs Skill snapshots. A Skill selection alone keeps format 2.
		if (pinned) {
			const parsed = await parseSkillSnapshotPackage(reader);
			expect(parsed.skills[0].snapshots).toEqual([
				{ versionId: expect.any(String), skill: saved, frontmatter: content.frontmatter },
			]);
			expect(Object.keys(parsed.skills[0]).sort()).toEqual([
				'currentVersionId',
				'id',
				'scope',
				'snapshots',
			]);
		} else {
			const parser = Container.get(N8nPackageParser);
			const [skill] = await parser.getSkills(reader, await parser.getManifest(reader));
			expect(skill).toMatchObject({ id, skill: saved, frontmatter: content.frontmatter });
			expect(Object.keys(skill).sort()).toEqual(['frontmatter', 'id', 'scope', 'skill']);
		}
		expect(await readSkillTables()).toEqual(before);
		await deleteAllSkills();
		if (agent) await Container.get(AgentRepository).delete(agent.id);
		await importSkills(buffer);
		expect(await findSkill(id)).toMatchObject({ source: 'import', projectId: destination.id });
		await Container.get(SkillService).update(owner, id, {
			name: 'Editable copy',
			baseSkillHash: getSkillHash(saved),
		});
		expect(await findLatestSkillVersion(id)).toMatchObject({ name: 'Editable copy' });
	},
);

it.each([false, true])(
	'checks Skill read access before including project Skills (allowed: %s)',
	async (allowed) => {
		const member = await createMember();
		const project = await createTeamProject('Export source', owner);
		const role = await createCustomRoleWithScopeSlugs(
			['project:export', ...(allowed ? ['projectSkill:read'] : [])],
			{ roleType: 'project' },
		);
		await linkUserToProject(member, project, role.slug);
		const { id } = await createSkill({ projectId: project.id, content });
		const findIds = vi.spyOn(Container.get(SkillService), 'findIdsInProjects');
		const exportPackage = service.exportPackage({
			user: member,
			projectIds: [project.id],
			includeSkills: true,
		});
		if (allowed) {
			const exported = await exportPackage;
			expect(exported.counts.skills).toBe(1);
			await streamToBuffer(exported.stream);
		} else {
			await expect(exportPackage).rejects.toThrow(
				'You do not have permission to export Skills from every selected project.',
			);
			expect(findIds).not.toHaveBeenCalled();
		}
		expect(await findSkill(id)).not.toBeNull();
	},
);

it.each([
	{ shape: 'loose', failPublish: false },
	{ shape: 'project', failPublish: false },
	{ shape: 'project', failPublish: true },
])(
	'keeps Skills and Preferences in a $shape package (publish fails: $failPublish)',
	async ({ shape, failPublish }) => {
		vi.spyOn(Container.get(AiPreferenceSettingsService), 'isEnabled', 'get').mockReturnValue(true);
		const source = await createTeamProject('Mixed content', owner);
		const projectId = shape === 'project' ? source.id : null;
		const { id } = await createSkill({ projectId, content });
		const preferences = Container.get(AiPreferenceService);
		const preference = await preferences.create(
			owner,
			projectId
				? { scope: 'project', projectId, content: 'Use short sentences.' }
				: { scope: 'instance', content: 'Use short sentences.' },
			'ui',
		);
		const exported = await service.exportPackage({
			user: owner,
			...(shape === 'project'
				? { projectIds: [source.id], includeSkills: true, includePreferences: true }
				: { skillIds: [id], preferenceIds: [preference.id] }),
		});
		const buffer = await streamToBuffer(exported.stream);
		const manifest = await Container.get(N8nPackageParser).getManifest(
			new TarPackageReader(buffer, new PackageImportConfig()),
		);
		expect(manifest).toMatchObject({
			packageFormatVersion: '2',
			selectedSkillIds: [id],
			preferences: [expect.objectContaining({ id: preference.id })],
		});
		await deleteAllSkills();
		await preferences.delete(owner, preference.id);
		if (failPublish) {
			vi.spyOn(Container.get(ImportOrchestrator), 'publishPackage').mockRejectedValueOnce(
				new Error('Publication failed'),
			);
			await expect(importSkills(buffer, { projectId: undefined })).rejects.toMatchObject({
				meta: {
					skills: [expect.objectContaining({ localId: id, status: 'created' })],
					preferences: [expect.objectContaining({ id: preference.id, status: 'created' })],
					counts: { skills: { created: 1 }, preferences: { created: 1 } },
				},
			});
			return;
		}
		const result = await importSkills(buffer, { projectId: undefined });
		expect(result.counts.skills?.created).toBe(1);
		expect(result.counts.preferences?.created).toBe(1);
		expect(result.skills).toEqual([expect.objectContaining({ localId: id, status: 'created' })]);
		expect(result.preferences).toEqual([
			expect.objectContaining({ id: preference.id, status: 'created' }),
		]);
	},
);

it('imports an instance Skill without selecting a destination project', async () => {
	const result = await importSkills(await archive([packaged('instance', 'instance')]), {
		projectId: undefined,
	});
	expect(result.skills?.[0]).toMatchObject({ projectId: null, status: 'created' });
});

it('updates content and names through a new local version', async () => {
	const skill = packaged();
	await importSkills(await archive([skill]));
	skill.skill.name = 'Updated guide';
	skill.skill.instructions = 'Use active voice.';
	const result = await importSkills(await archive([skill]));
	expect(result.counts.skills?.updated).toBe(1);
	expect(await findLatestSkillVersion(skill.id)).toMatchObject({
		version: 2,
		name: 'Updated guide',
		instructions: 'Use active voice.',
	});
});

it('normalizes names before comparing content and rejects blank names before writes', async () => {
	const skill = packaged();
	skill.skill.name = `  ${content.name}  `;
	const buffer = await archive([skill]);
	await importSkills(buffer);
	const repeated = await importSkills(buffer, { conflictPolicy: 'fail' });
	expect(repeated.counts.skills).toMatchObject({ unchanged: 1, updated: 0 });
	expect(await findLatestSkillVersion(skill.id)).toMatchObject({ name: content.name, version: 1 });
	const blank = packaged('blank');
	blank.skill.name = '   ';
	await expect(importSkills(await archive([packaged('new'), blank]))).rejects.toThrow();
	expect(await findSkillIds()).toEqual([skill.id]);
});

it('reports batch rename conflicts across scopes before applying the plan', async () => {
	const projectSkill = packaged('project-skill');
	const instanceSkill = packaged('instance-skill', 'instance');
	instanceSkill.skill.name = 'Instance guide';
	await importSkills(await archive([projectSkill, instanceSkill]));
	const follower = await createAgent({ projectId: destination.id, schema: agentSchema });
	await Container.get(AgentSkillRefsService).replaceDraftRefs(
		follower,
		[
			{ type: 'skill', id: projectSkill.id },
			{ type: 'skill', id: instanceSkill.id },
		],
		{},
	);
	projectSkill.skill.name = instanceSkill.skill.name = 'New guide';
	await expect(importSkills(await archive([projectSkill, instanceSkill]))).rejects.toMatchObject({
		meta: {
			issues: [expect.objectContaining({ type: 'skill-conflict', skillId: instanceSkill.id })],
		},
	});
	for (const { id } of [projectSkill, instanceSkill])
		expect(await findLatestSkillVersion(id)).toMatchObject({ version: 1 });
});

it('imports only the explicit selection and preserves unrelated Skills', async () => {
	await createSkill({
		id: 'unselected',
		projectId: destination.id,
		content: { name: 'Unselected' },
	});
	const a = packaged('a');
	const b = packaged('b');
	b.skill.name = 'Second guide';
	const result = await importSkills(await archive([a, b]), { skillIds: ['b'] });
	expect(result.skills?.map(({ localId }) => localId)).toEqual(['b']);
	expect(await findSkillIds()).toEqual(['b', 'unselected']);
});

it.each([
	[false, 'instance'],
	[true, 'instance'],
	[false, 'project'],
	[true, 'project'],
] as const)(
	'checks batch renames in save order (vacate name first: %s, scope: %s)',
	async (vacateFirst, scope) => {
		const projectSkill = packaged('project-skill');
		const instanceSkill = packaged('other-skill', scope);
		instanceSkill.skill.name = 'Instance guide';
		await importSkills(await archive([projectSkill, instanceSkill]));
		const follower = await createAgent({ projectId: destination.id, schema: agentSchema });
		await Container.get(AgentSkillRefsService).replaceDraftRefs(
			follower,
			[
				{ type: 'skill', id: projectSkill.id },
				{ type: 'skill', id: instanceSkill.id },
			],
			{},
		);
		projectSkill.skill.name = instanceSkill.skill.name;
		instanceSkill.skill.name = 'New instance guide';
		const skills = vacateFirst ? [instanceSkill, projectSkill] : [projectSkill, instanceSkill];
		if (vacateFirst) {
			vi.spyOn(Container.get(SkillService), 'refreshFollowingAgents').mockResolvedValue();
			await importSkills(await archive(skills));
			for (const skill of skills)
				expect(await findLatestSkillVersion(skill.id)).toMatchObject({
					version: 2,
					name: skill.skill.name,
				});
		} else {
			await expect(importSkills(await archive(skills))).rejects.toMatchObject({
				meta: {
					issues: [expect.objectContaining({ type: 'skill-conflict', skillId: projectSkill.id })],
				},
			});
			for (const skill of skills)
				expect(await findLatestSkillVersion(skill.id)).toMatchObject({ version: 1 });
		}
	},
);

it('reports name conflicts before creating any Skill', async () => {
	await expect(importSkills(await archive([packaged('a'), packaged('b')]))).rejects.toMatchObject({
		meta: { issues: [expect.objectContaining({ type: 'skill-conflict' })] },
	});
	expect(await findSkillIds()).toEqual([]);
});

it.each([false, true])(
	'uses selected Skill rename order when an imported Agent references the batch (both Skills: %s)',
	async (both) => {
		const projectSkill = packaged('project-skill');
		const instanceSkill = packaged('instance-skill', 'instance');
		instanceSkill.skill.name = 'Instance guide';
		await importSkills(await archive([projectSkill, instanceSkill]));
		const follower = await createAgent({ projectId: destination.id, schema: agentSchema });
		await Container.get(AgentSkillRefsService).replaceDraftRefs(
			follower,
			[
				{ type: 'skill', id: projectSkill.id },
				{ type: 'skill', id: instanceSkill.id },
			],
			{},
		);
		projectSkill.skill.name = instanceSkill.skill.name;
		instanceSkill.skill.name = 'New instance guide';
		vi.spyOn(Container.get(SkillService), 'refreshFollowingAgents').mockResolvedValue();
		const result = await importSkills(
			await archive(
				[instanceSkill, projectSkill],
				'2',
				both ? [projectSkill.id, instanceSkill.id] : [projectSkill.id],
			),
		);
		expect(result.counts.skills?.updated).toBe(2);
		for (const skill of [projectSkill, instanceSkill])
			expect(await findLatestSkillVersion(skill.id)).toMatchObject({
				version: 2,
				name: skill.skill.name,
			});
	},
);

it.each(['project', 'workflow'] as const)(
	'defers explicit Skill deletion until %s content is saved',
	async (shape) => {
		const project = await createTeamProject('Removal destination', owner);
		const workflow = await createWorkflow(
			{ name: 'Workflow', nodes: [], connections: {} },
			project,
		);
		const { id } = await createSkill({ projectId: project.id, content });
		const exported = await service.exportPackage({
			user: owner,
			...(shape === 'project'
				? { projectIds: [project.id], includeSkills: true }
				: { workflowIds: [workflow.id], skillIds: [id] }),
		});
		const packageBuffer = await streamToBuffer(exported.stream);
		const options = {
			projectId: shape === 'project' ? undefined : project.id,
			skillIds: [],
			deletedSkillIds: [id],
		};
		vi.spyOn(Container.get(ImportOrchestrator), 'apply').mockRejectedValueOnce(
			new Error('Content write failed'),
		);
		await expect(importSkills(packageBuffer, options)).rejects.toThrow('Content write failed');
		expect(await findSkill(id)).not.toBeNull();
		const result = await importSkills(packageBuffer, options);
		expect(result.skills).toEqual([expect.objectContaining({ localId: id, status: 'deleted' })]);
		expect(await findSkill(id)).toBeNull();
	},
);

it.each(['project', 'workflow'] as const)(
	'retries a %s import after Skill deletion succeeds and publishing fails',
	async (shape) => {
		const project = await createTeamProject('Retry destination', owner);
		const workflow = await createWorkflow(
			{ name: 'Workflow', nodes: [], connections: {} },
			project,
		);
		const { id } = await createSkill({ projectId: project.id, content });
		const exported = await service.exportPackage({
			user: owner,
			...(shape === 'project'
				? { projectIds: [project.id], includeSkills: true }
				: { workflowIds: [workflow.id], skillIds: [id] }),
		});
		const packageBuffer = await streamToBuffer(exported.stream);
		const options = {
			projectId: shape === 'project' ? undefined : project.id,
			skillIds: [],
			deletedSkillIds: [id],
		};
		vi.spyOn(Container.get(ImportOrchestrator), 'publishPackage').mockRejectedValueOnce(
			new Error('Publishing failed'),
		);
		await expect(importSkills(packageBuffer, options)).rejects.toMatchObject({
			meta: { skills: [expect.objectContaining({ localId: id, status: 'deleted' })] },
		});
		expect(await findSkill(id)).toBeNull();
		const result = await importSkills(packageBuffer, options);
		expect(result.skills).toEqual([]);
		expect(result.counts.skills?.deleted).toBe(0);
	},
);

it('rejects an identity in another scope', async () => {
	await createSkill({ id: 'skill_one', projectId: null, content });
	await expect(importSkills(await archive([packaged()]))).rejects.toThrow('Import blocked');
	expect(await findSkill('skill_one')).toMatchObject({ projectId: null });
});

it('requires the scope for each planned action', async () => {
	const buffer = await archive([packaged()]);
	await expect(importSkills(buffer, { apiKeyScopes: ['skill:import'] })).rejects.toThrow(
		'Forbidden',
	);
	await expect(
		importSkills(buffer, { apiKeyScopes: ['workflow:import', 'skill:create'] }),
	).rejects.toThrow('Forbidden');
	expect(await findSkillIds()).toEqual([]);
	await importSkills(buffer, { apiKeyScopes: ['skill:import', 'skill:create'] });
	await expect(
		importSkills(buffer, {
			skillIds: [],
			deletedSkillIds: ['skill_one'],
			apiKeyScopes: ['skill:import', 'skill:update'],
		}),
	).rejects.toThrow('Forbidden');
	expect(await findSkill('skill_one')).not.toBeNull();
});

it('reports missing resource permission as a plan issue', async () => {
	const member = await createMember();
	const plan = await Container.get(SkillImporter).planSelected(
		member,
		[{ skill: packaged('instance', 'instance'), projectId: null }],
		[],
		'new-version',
	);
	expect(plan.issues).toEqual([
		expect.objectContaining({ type: 'skill-conflict', skillId: 'instance' }),
	]);
	await expect(
		importSkills(await archive([packaged('instance', 'instance')]), {
			user: member,
			projectId: undefined,
		}),
	).rejects.toThrow('Import blocked');
	expect(await findSkillIds()).toEqual([]);
});

it('checks create access before reporting destination name conflicts', async () => {
	const member = await createMember();
	const importer = Container.get(SkillImporter);
	const selected = [{ skill: packaged('incoming'), projectId: destination.id }];
	const before = await importer.planSelected(member, selected, [], 'new-version');
	await createSkill({ id: 'existing', projectId: destination.id, content });
	const after = await importer.planSelected(member, selected, [], 'new-version');
	expect(after.issues).toEqual(before.issues);
	expect(after.issues).toEqual([
		{
			type: 'skill-conflict',
			skillId: 'incoming',
			message: 'You do not have permission to import this skill.',
		},
	]);
	expect(after.writes.shared).toEqual([]);
	expect(after.outcomes).toEqual([]);
	expect(await findSkillIds()).toEqual(['existing']);
});

it('returns the same import issue for missing and unreadable Skills when writes are denied', async () => {
	const member = await createMember();
	const importer = Container.get(SkillImporter);
	const selected = [{ skill: packaged('existing', 'instance'), projectId: null }];
	const before = await importer.planSelected(member, selected, [], 'new-version');
	await createSkill({ id: 'existing', projectId: destination.id, content });
	const after = await importer.planSelected(member, selected, [], 'new-version');
	expect(after.issues).toEqual(before.issues);
	expect(after.issues).toEqual([
		{
			type: 'skill-conflict',
			skillId: 'existing',
			message: 'You do not have permission to import this skill.',
		},
	]);
	expect(after.writes.shared).toEqual([]);
});

it('uses the same deletion result for missing and unreadable Skills', async () => {
	const member = await createMember();
	const importer = Container.get(SkillImporter);
	const options = { allowedProjectIds: new Set<string>() };
	const before = await importer.planSelected(member, [], ['existing'], 'new-version', options);
	await createSkill({ id: 'existing', projectId: destination.id, content });
	const after = await importer.planSelected(member, [], ['existing'], 'new-version', options);
	expect(after.issues).toEqual(before.issues);
	expect(after.issues).toEqual([]);
	expect(after.removals).toEqual([]);
	expect(after.outcomes).toEqual([]);
	expect(await importer.applySelected(member, after)).toEqual([]);
	expect(await findSkill('existing')).not.toBeNull();
});

it.each([false, true])(
	'checks update access before rename diagnostics (allowed: %s)',
	async (allowed) => {
		const user = allowed ? owner : await createMember();
		const skill = packaged('instance', 'instance');
		await importSkills(await archive([skill]));
		const other = await createSkill({
			projectId: destination.id,
			content: { name: 'Other guide' },
		});
		const agent = await createAgent({
			name: 'Private consumer',
			projectId: destination.id,
			schema: agentSchema,
		});
		await Container.get(AgentSkillRefsService).replaceDraftRefs(
			agent,
			[
				{ type: 'skill', id: skill.id },
				{ type: 'skill', id: other.id },
			],
			{},
		);
		skill.skill.name = 'Other guide';
		await expect(
			importSkills(await archive([skill]), {
				user,
				apiKeyScopes: ['skill:import', 'skill:update'],
			}),
		).rejects.toMatchObject({
			meta: {
				issues: [
					{
						type: 'skill-conflict',
						skillId: skill.id,
						message: allowed
							? 'The Skill name conflicts with another Skill used by an Agent.'
							: 'You do not have permission to import this skill.',
					},
				],
			},
		});
		expect(await findLatestSkillVersion(skill.id)).toMatchObject({
			name: content.name,
			version: 1,
		});
	},
);

it('reports a consumer name conflict added after planning without consumer details', async () => {
	const skill = packaged('instance', 'instance');
	await importSkills(await archive([skill]));
	skill.skill.name = 'Other guide';
	const importer = Container.get(SkillImporter);
	const plan = await importer.planSelected(owner, [{ skill, projectId: null }], [], 'new-version');
	expect(await importer.renameIssues(plan.writes.shared)).toEqual([]);
	const other = await createSkill({ projectId: destination.id, content: { name: 'Other guide' } });
	const agent = await createAgent({
		name: 'Private consumer',
		projectId: destination.id,
		schema: agentSchema,
	});
	await Container.get(AgentSkillRefsService).replaceDraftRefs(
		agent,
		[
			{ type: 'skill', id: skill.id },
			{ type: 'skill', id: other.id },
		],
		{},
	);
	await expect(importer.applySelected(owner, plan)).rejects.toMatchObject({
		message: 'The Skill name conflicts with another Skill used by an Agent.',
	});
	expect(await findLatestSkillVersion(skill.id)).toMatchObject({ name: content.name, version: 1 });
});

it.each(['project', 'instance'] as const)(
	'removes a %s Skill with the default destination',
	async (scope) => {
		const personalProject = await Container.get(ProjectService).getPersonalProject(owner);
		if (!personalProject) throw new Error('Expected a personal project');
		const { id } = await createSkill({
			projectId: scope === 'project' ? personalProject.id : null,
			content,
		});
		const result = await importSkills(await archive([]), {
			projectId: undefined,
			deletedSkillIds: [id],
		});
		expect(result.skills).toEqual([expect.objectContaining({ localId: id, status: 'deleted' })]);
		expect(await findSkill(id)).toBeNull();
	},
);

it('removes an instance Skill when the caller has no personal project', async () => {
	const { id } = await createSkill({ projectId: null, content });
	vi.spyOn(Container.get(ProjectService), 'getPersonalProject').mockResolvedValue(null);
	const result = await importSkills(await archive([]), {
		projectId: undefined,
		deletedSkillIds: [id],
	});
	expect(result.skills).toEqual([expect.objectContaining({ localId: id, status: 'deleted' })]);
	expect(await findSkill(id)).toBeNull();
});

it('removes only explicitly selected destination Skills', async () => {
	await importSkills(await archive([packaged()]));
	await createSkill({ id: 'keep', projectId: destination.id, content: { name: 'Keep' } });
	const result = await importSkills(await archive([]), {
		deletedSkillIds: ['skill_one'],
		apiKeyScopes: ['skill:import', 'skill:delete'],
	});
	expect(result.counts.skills?.deleted).toBe(1);
	expect(await findSkillIds()).toEqual(['keep']);
});

it('rechecks delete access before applying a reviewed plan', async () => {
	await importSkills(await archive([packaged()]));
	const importer = Container.get(SkillImporter);
	const plan = await importer.planSelected(owner, [], ['skill_one'], 'new-version');
	expect(plan.issues).toEqual([]);
	vi.spyOn(Container.get(SkillAccessService), 'requireAccess').mockRejectedValue(
		new ForbiddenError('Access changed'),
	);
	await expect(importer.applySelected(owner, plan)).rejects.toThrow('Access changed');
	expect(await findSkill('skill_one')).not.toBeNull();
});

it.each([
	{ status: 'unchanged', withAgent: false },
	{ status: 'skipped', withAgent: false },
	{ status: 'unchanged', withAgent: true },
	{ status: 'skipped', withAgent: true },
])('keeps a $status source-managed Skill (Agent: $withAgent)', async ({ status, withAgent }) => {
	const skill = packaged();
	await importSkills(await archive([skill]));
	vi.spyOn(Container.get(SkillService), 'isSourceManaged').mockResolvedValue(true);
	if (status === 'skipped') skill.skill.instructions = 'Skip this edit';
	const result = await importSkills(
		await archive([skill], '2', withAgent ? [skill.id] : undefined),
		{
			conflictPolicy: status === 'skipped' ? 'skip' : 'new-version',
		},
	);
	expect(result.skills).toEqual([expect.objectContaining({ localId: skill.id, status })]);
	expect(await findLatestSkillVersion(skill.id)).toMatchObject({
		version: 1,
		instructions: content.instructions,
	});
});

it.each([false, true])('rejects writes to source-managed Skills (Agent: %s)', async (withAgent) => {
	const skill = packaged();
	await importSkills(await archive([skill]));
	vi.spyOn(Container.get(SkillService), 'isSourceManaged').mockResolvedValue(true);
	skill.skill.instructions = 'New instructions';
	await expect(
		importSkills(await archive([skill], '2', withAgent ? [skill.id] : undefined)),
	).rejects.toThrow('Import blocked');
	expect(await findLatestSkillVersion(skill.id)).toMatchObject({ version: 1 });
});

it('detects edits between planning and applying', async () => {
	await importSkills(await archive([packaged()]));
	const importer = Container.get(SkillImporter);
	const skill = packaged();
	skill.skill.instructions = 'Reviewed instructions';
	const plan = await importer.planSelected(
		owner,
		[{ skill, projectId: destination.id }],
		[],
		'new-version',
	);
	await createSkillVersion(skill.id, { ...content, instructions: 'A later edit' });
	await expect(importer.applySelected(owner, plan)).rejects.toThrow('changed somewhere else');
	expect(await findLatestSkillVersion(skill.id)).toMatchObject({
		version: 2,
		instructions: 'A later edit',
	});
});

it.each(['unchanged', 'skipped'] as const)(
	'rechecks a %s Skill before applying the batch',
	async (status) => {
		const skill = packaged();
		await importSkills(await archive([skill]));
		if (status === 'skipped') skill.skill.instructions = 'Skip this change';
		const importer = Container.get(SkillImporter);
		const plan = await importer.planSelected(
			owner,
			[{ skill, projectId: destination.id }],
			[],
			'skip',
		);
		expect(plan.outcomes[0].status).toBe(status);
		await createSkillVersion(skill.id, { ...content, instructions: 'Later edit' });
		await expect(importer.applySelected(owner, plan)).rejects.toThrow('changed after planning');
		expect(await findLatestSkillVersion(skill.id)).toMatchObject({
			version: 2,
			instructions: 'Later edit',
		});
	},
);

it('rejects a source link added after planning', async () => {
	const skill = packaged();
	await importSkills(await archive([skill]));
	skill.skill.instructions = 'Reviewed edit';
	const importer = Container.get(SkillImporter);
	const plan = await importer.planSelected(
		owner,
		[{ skill, projectId: destination.id }],
		[],
		'new-version',
	);
	vi.spyOn(Container.get(SkillService), 'isSourceManaged').mockResolvedValue(true);
	await expect(importer.applySelected(owner, plan)).rejects.toThrow('now managed by a source');
	expect(await findLatestSkillVersion(skill.id)).toMatchObject({ version: 1 });
});

it('rejects package imports on a protected instance', async () => {
	const { id } = await createSkill({
		projectId: destination.id,
		content: { ...content, name: 'Existing guide' },
	});
	Container.get(InstanceWriteAccessService).setReadOnly(true);
	await expect(importSkills(await archive([packaged()]))).rejects.toMatchObject({
		meta: {
			issues: [expect.objectContaining({ message: expect.stringContaining('protected instance') })],
		},
	});
	expect(await findSkillIds()).toEqual([id]);
});

it('imports Skills on a protected instance only inside the Promotions unlock', async () => {
	process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS = 'true';
	const writeAccess = Container.get(InstanceWriteAccessService);
	writeAccess.setReadOnly(true);
	const skill = packaged();

	await writeAccess.runWithPromotionUnlock(async () => await importSkills(await archive([skill])));

	expect(await findSkillIds()).toEqual([skill.id]);
	const imported = await findLatestSkillVersion(skill.id);
	// The unlock closes when the Apply ends, so the next import is protected again.
	skill.skill.instructions = 'Changed after the Apply.';
	await expect(importSkills(await archive([skill]))).rejects.toMatchObject({
		meta: {
			issues: [expect.objectContaining({ message: expect.stringContaining('protected instance') })],
		},
	});
	expect(await findLatestSkillVersion(skill.id)).toEqual(imported);
});

it('keeps a protected instance locked inside the unlock without the preview flag', async () => {
	const writeAccess = Container.get(InstanceWriteAccessService);
	writeAccess.setReadOnly(true);

	await expect(
		writeAccess.runWithPromotionUnlock(async () => await importSkills(await archive([packaged()]))),
	).rejects.toMatchObject({
		meta: {
			issues: [expect.objectContaining({ message: expect.stringContaining('protected instance') })],
		},
	});
	expect(await findSkillIds()).toEqual([]);
});

it.each(['create', 'update', 'delete'] as const)(
	'rechecks instance write settings before applying a Skill %s',
	async (action) => {
		const skill = packaged();
		if (action !== 'create') await importSkills(await archive([skill]));
		const before = await findLatestSkillVersion(skill.id);
		skill.skill.instructions = 'Reviewed instructions';
		const importer = Container.get(SkillImporter);
		const plan = await importer.planSelected(
			owner,
			action === 'delete' ? [] : [{ skill, projectId: destination.id }],
			action === 'delete' ? [skill.id] : [],
			'new-version',
		);
		expect(plan.issues).toEqual([]);

		Container.get(InstanceWriteAccessService).setReadOnly(true);
		await expect(importer.applySelected(owner, plan)).rejects.toThrow('protected instance');
		expect(await findLatestSkillVersion(skill.id)).toEqual(before);
	},
);

it('reports unavailable Skills and rejects unsupported format versions', async () => {
	Container.get(ModuleRegistry).settings.set('agents', { enabled: false });
	await expect(importSkills(await archive([packaged()]))).rejects.toMatchObject({
		meta: {
			issues: [
				expect.objectContaining({
					type: 'skill-conflict',
					skillId: 'skill_one',
					message: expect.stringContaining('unavailable'),
				}),
			],
		},
	});
	Container.get(ModuleRegistry).settings.set('agents', { enabled: true });
	await expect(importSkills(await archive([packaged()], '99'))).rejects.toThrow(
		'Package format 99 is not supported. Update the destination n8n instance',
	);
	expect(await findSkillIds()).toEqual([]);
});

it.each([false, true])('checks availability for selected Skills only (%s)', async (selectSkill) => {
	const project = await createTeamProject('Selected resources', owner);
	const { id } = await createSkill({ projectId: project.id, content });
	const workflow = await createWorkflow({ name: 'Workflow', nodes: [], connections: {} }, project);
	const exported = await service.exportPackage({
		user: owner,
		projectIds: [project.id],
		includeSkills: true,
	});
	const packageBuffer = await streamToBuffer(exported.stream);
	const request = importPackageRequest({
		user: owner,
		packageBuffer,
		conflictPolicy: 'new-version',
	});
	const selection = {
		selectedProjectId: project.id,
		selectedWorkflowIds: [workflow.id],
		selectedSkillIds: selectSkill ? [id] : [],
	};
	Container.get(ModuleRegistry).settings.set('agents', { enabled: false });
	const plan = await service.planPackageSelection(
		request,
		new TarPackageReader(packageBuffer, new PackageImportConfig()),
		selection,
		'check',
	);
	if (selectSkill) {
		expect(plan.issues).toEqual([
			expect.objectContaining({
				type: 'skill-conflict',
				skillId: id,
				message: expect.stringContaining('unavailable'),
			}),
		]);
		await expect(service.importPackageSelection(request, selection)).rejects.toMatchObject({
			meta: { issues: plan.issues },
		});
	} else {
		expect(plan.issues).toEqual([]);
		const result = await service.importPackageSelection(request, selection);
		expect(result.workflows).toEqual([expect.objectContaining({ sourceWorkflowId: workflow.id })]);
		expect(result.skills).toBeUndefined();
	}
	expect(await findLatestSkillVersion(id)).toMatchObject({ version: 1 });
});

it('keeps published pins and updates only consumers that follow latest', async () => {
	const skill = packaged();
	await importSkills(await archive([skill]));
	const refs = Container.get(AgentSkillRefsService);
	const follower = await createAgent({ projectId: destination.id, schema: agentSchema });
	await refs.replaceDraftRefs(follower, [{ type: 'skill', id: skill.id }], {});
	const pins = await refs.versionSnapshot(follower, {});
	const version = await Container.get(AgentHistoryRepository).saveVersion(
		{
			versionId: 'published-skill-consumer',
			agentId: follower.id,
			savedBy: 'Test',
			schema: follower.schema,
			tools: null,
		},
		{},
	);
	await refs.pinVersion(version.versionId, pins, {});
	await Container.get(AgentPublishHistoryRepository).record(
		follower.id,
		version.versionId,
		'activated',
		owner,
		{},
	);
	const pinned = await createAgent({ projectId: destination.id, schema: agentSchema });
	await refs.replaceDraftRefs(
		pinned,
		[{ type: 'skill', id: skill.id, versionId: pins.get(skill.id)! }],
		{},
	);
	skill.skill.instructions = 'Use the new guide.';
	const importer = Container.get(SkillImporter);
	const plan = await importer.planSelected(
		owner,
		[{ skill, projectId: destination.id }],
		[],
		'new-version',
	);
	expect(plan.outcomes[0]).toMatchObject({ status: 'updated', followingAgentCount: 1 });
	expect(await findLatestSkillVersion(skill.id)).toMatchObject({ version: 1 });
	const refresh = vi
		.spyOn(Container.get(SkillService), 'refreshFollowingAgents')
		.mockResolvedValue();
	await importer.applySelected(owner, plan);
	expect(refresh).toHaveBeenCalledWith([follower.id]);
	expect((await refs.readDraft(follower, {})).skills[skill.id].instructions).toBe(
		'Use the new guide.',
	);
	expect((await refs.readDraft(pinned, {})).skills[skill.id].instructions).toBe(
		content.instructions,
	);
	expect((await refs.readVersion(version, {})).skills[skill.id].instructions).toBe(
		content.instructions,
	);
	await refs.replaceDraftRefs(follower, [], {});
	await refs.replaceDraftRefs(pinned, [], {});
	expect(await Container.get(SkillService).countFollowingAgents(skill.id)).toBe(0);
	await expect(
		importSkills(await archive([]), { deletedSkillIds: [skill.id] }),
	).rejects.toMatchObject({
		message: expect.stringContaining('Import blocked'),
		meta: { issues: [expect.objectContaining({ type: 'skill-conflict', skillId: skill.id })] },
	});
});

it('rechecks the destination scope before applying a reviewed plan', async () => {
	const skill = packaged();
	await importSkills(await archive([skill]));
	skill.skill.instructions = 'New instructions';
	const importer = Container.get(SkillImporter);
	const plan = await importer.planSelected(
		owner,
		[{ skill, projectId: destination.id }],
		[],
		'new-version',
	);
	await Container.get(SkillService).moveTrusted(
		skill.id,
		{ projectId: null },
		undefined,
		{},
		{ checkedSource: { projectId: destination.id } },
	);
	await expect(importer.applySelected(owner, plan)).rejects.toThrow('skill scope changed');
	expect(await findLatestSkillVersion(skill.id)).toMatchObject({ version: 1 });
});

it('reports saved changes if refreshing consumers fails', async () => {
	await importSkills(await archive([packaged()]));
	const skill = packaged();
	const follower = await createAgent({ projectId: destination.id, schema: agentSchema });
	await Container.get(AgentSkillRefsService).replaceDraftRefs(
		follower,
		[{ type: 'skill', id: skill.id }],
		{},
	);
	skill.skill.instructions = 'New instructions';
	vi.spyOn(Container.get(SkillService), 'refreshFollowingAgents').mockRejectedValue(
		new Error('Refresh failed'),
	);
	await expect(importSkills(await archive([skill]))).rejects.toMatchObject({
		meta: {
			counts: { skills: { updated: 1 } },
			skills: [expect.objectContaining({ status: 'updated' })],
		},
	});
	expect(await findLatestSkillVersion(skill.id)).toMatchObject({ version: 2 });
});

it('reports saved Skills if a later project content write fails', async () => {
	const project = await createTeamProject('Skill project', owner);
	const { id } = await createSkill({ projectId: project.id, content });
	const exported = await service.exportPackage({
		user: owner,
		projectIds: [project.id],
		includeSkills: true,
	});
	const packageBuffer = await streamToBuffer(exported.stream);
	await deleteAllSkills();
	vi.spyOn(Container.get(ImportOrchestrator), 'apply').mockRejectedValueOnce(
		new Error('Content write failed'),
	);
	await expect(importSkills(packageBuffer, { projectId: undefined })).rejects.toMatchObject({
		meta: {
			counts: { skills: { created: 1 } },
			skills: [expect.objectContaining({ localId: id, status: 'created' })],
		},
	});
	expect(await findSkill(id)).toMatchObject({ projectId: project.id });
});

it('reports both Skill phases when publishing fails', async () => {
	const project = await createTeamProject('Skill phases', owner);
	const created = await createSkill({ projectId: project.id, content });
	const removed = await createSkill({
		projectId: project.id,
		content: { ...content, name: 'Removed guide' },
	});
	const exported = await service.exportPackage({
		user: owner,
		projectIds: [project.id],
		includeSkills: true,
	});
	const packageBuffer = await streamToBuffer(exported.stream);
	await deleteAllSkills();
	await createSkill({
		id: removed.id,
		projectId: project.id,
		content: { ...content, name: 'Removed guide' },
	});
	vi.spyOn(Container.get(ImportOrchestrator), 'publishPackage').mockRejectedValueOnce(
		new Error('Publish failed'),
	);
	await expect(
		importSkills(packageBuffer, {
			projectId: undefined,
			skillIds: [created.id],
			deletedSkillIds: [removed.id],
		}),
	).rejects.toMatchObject({
		meta: {
			counts: { skills: { created: 1, deleted: 1 } },
			skills: [
				expect.objectContaining({ localId: created.id, status: 'created' }),
				expect.objectContaining({ localId: removed.id, status: 'deleted' }),
			],
		},
	});
	expect(await findSkill(created.id)).not.toBeNull();
	expect(await findSkill(removed.id)).toBeNull();
});

it('reports workflow and Skill conflicts together before writes', async () => {
	const source = await createTeamProject('Source', owner);
	const { id } = await createSkill({ projectId: source.id, content });
	const workflow = await createWorkflow(
		{ name: 'Source workflow', nodes: [], connections: {} },
		source,
	);
	const exported = await service.exportPackage({
		user: owner,
		workflowIds: [workflow.id],
		skillIds: [id],
	});
	const packageBuffer = await streamToBuffer(exported.stream);
	await deleteAllSkills();
	await createSkill({
		id,
		projectId: destination.id,
		content: { ...content, instructions: 'Keep this edit.' },
	});
	await expect(importSkills(packageBuffer, { conflictPolicy: 'fail' })).rejects.toMatchObject({
		meta: {
			issues: expect.arrayContaining([
				expect.objectContaining({ type: 'skill-conflict', skillId: id }),
				expect.objectContaining({ type: 'workflow-id-conflict', sourceWorkflowId: workflow.id }),
			]),
		},
	});
	expect(await findLatestSkillVersion(id)).toMatchObject({
		version: 1,
		instructions: 'Keep this edit.',
	});
});

it('reads legacy Skills collections without removing unselected destination Skills', async () => {
	const { id } = await createSkill({ projectId: destination.id, content: { name: 'Keep' } });
	const result = await importSkills(await archive([packaged()], '1'));
	expect(result.counts.skills?.created).toBe(1);
	expect(await findSkill(id)).not.toBeNull();
});

it('rejects invalid supporting file paths before creating Skills', async () => {
	const skill = packaged();
	skill.skill.references = [{ path: '../outside.md', content: '# Outside' }];
	await expect(importSkills(await archive([skill]))).rejects.toThrow();
	expect(await findSkillIds()).toEqual([]);
});

it('exports project Skills without Agents and retains an explicit empty collection', async () => {
	const project = await createTeamProject('Skill project', owner);
	const { id } = await createSkill({ projectId: project.id, content });
	const exported = await service.exportPackage({
		user: owner,
		projectIds: [project.id],
		includeSkills: true,
	});
	const packageBuffer = await streamToBuffer(exported.stream);
	await deleteAllSkills();
	const result = await importSkills(packageBuffer, { projectId: undefined });
	expect(result.counts.skills?.created).toBe(1);
	expect(await findSkill(id)).toMatchObject({ projectId: project.id });
	await deleteAllSkills();
	const empty = await service.exportPackage({
		user: owner,
		projectIds: [project.id],
		includeSkills: true,
	});
	const reader = new TarPackageReader(
		await streamToBuffer(empty.stream),
		new PackageImportConfig(),
	);
	expect(await Container.get(N8nPackageParser).getManifest(reader)).toMatchObject({
		packageFormatVersion: '2',
		skills: [],
		selectedSkillIds: [],
	});
});

it('previews a project Skill selection without changing unselected Skills', async () => {
	const project = await createTeamProject('Selected Skills', owner);
	const first = await createSkill({ projectId: project.id, content });
	const second = await createSkill({
		projectId: project.id,
		content: { ...content, name: 'Other' },
	});
	const exported = await service.exportPackage({
		user: owner,
		projectIds: [project.id],
		includeSkills: true,
	});
	const packageBuffer = await streamToBuffer(exported.stream);
	await createSkillVersion(first.id, { ...content, instructions: 'Destination edit' });
	await createSkillVersion(second.id, {
		...content,
		name: 'Other',
		instructions: 'Keep this edit',
	});
	const request = importPackageRequest({
		user: owner,
		packageBuffer,
		conflictPolicy: 'new-version',
	});
	const plan = await service.planPackageSelection(
		request,
		new TarPackageReader(packageBuffer, new PackageImportConfig()),
		{ selectedProjectId: project.id, selectedWorkflowIds: [], selectedSkillIds: [first.id] },
		'check',
	);
	expect(plan.issues).toEqual([]);
	expect(plan.skillPlan?.outcomes).toEqual([
		expect.objectContaining({ localId: first.id, status: 'updated' }),
	]);
	expect(await findLatestSkillVersion(first.id)).toMatchObject({ version: 2 });
	const result = await service.applyPackagePlan(plan);
	expect(result.counts.skills?.updated).toBe(1);
	expect(await findLatestSkillVersion(first.id)).toMatchObject({
		version: 3,
		instructions: content.instructions,
	});
	expect(await findLatestSkillVersion(second.id)).toMatchObject({
		version: 2,
		instructions: 'Keep this edit',
	});
});

it('rejects a removal when the package has no Skills collection', async () => {
	const project = await createTeamProject('No Skills collection', owner);
	const { id } = await createSkill({ projectId: project.id, content });
	const exported = await service.exportPackage({ user: owner, projectIds: [project.id] });
	await expect(
		importSkills(await streamToBuffer(exported.stream), { deletedSkillIds: [id] }),
	).rejects.toThrow('no Skills collection');
	expect(await findSkill(id)).not.toBeNull();
});

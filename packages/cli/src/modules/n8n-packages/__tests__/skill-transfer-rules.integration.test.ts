/**
 * The agreed transfer rules for Skills, run as real round trips: export from a source state,
 * remove the Agents and Skills, then import the package into another project.
 */
import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { InstanceWriteAccessService, TelemetryProxy } from '@n8n/backend-services';
import { createTeamProject, mockInstance, testDb, testModules } from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { CredentialTypes } from '@/credential-types';
import { storedAgentConfig } from '@/modules/agents/__tests__/test-utils/stored-agent-config';
import { AgentSkillRefsService } from '@/modules/agents/agent-skill-refs.service';
import { AgentUpdateBroadcaster } from '@/modules/agents/agent-update-broadcaster';
import { AgentHistory } from '@/modules/agents/entities/agent-history.entity';
import type { Agent } from '@/modules/agents/entities/agent.entity';
import { registerSkillUsage } from '@/modules/agents/register-skill-usage';
import { AgentHistoryRepository } from '@/modules/agents/repositories/agent-history.repository';
import { AgentSkillRepository } from '@/modules/agents/repositories/agent-skill.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import {
	createSkill,
	createSkillVersion,
	deleteAllSkills,
	findLatestSkillVersion,
	findSkillVersions,
	linkSkill,
} from '@/modules/skills/testing';
import { createAgent } from '@test-integration/db/agents';
import { createOwner } from '@test-integration/db/users';
import { LicenseMocker } from '@test-integration/license';

import { importPackageRequest } from './fixtures/import-request';
import { streamToBuffer } from './utils/tar-support';
import { N8nPackageParser } from '../engine/n8n-package-parser';
import { TarPackageReader } from '../io/tar/tar-package-reader';
import { PackageImportConfig } from '../n8n-packages.config';
import { N8nPackagesService } from '../n8n-packages.service';
import { ExportVersionPolicy, type ImportConflictPolicy } from '../n8n-packages.types';

mockInstance(TelemetryProxy);
mockInstance(AgentUpdateBroadcaster);
mockInstance(CredentialTypes).recognizes.mockReturnValue(true);
const license = new LicenseMocker();
let owner: User;
let source: Project;
let destination: Project;
let service: N8nPackagesService;

const content = (version: number) => ({
	name: 'Writing guide',
	description: 'Write clear text.',
	instructions: `Instructions ${version}.`,
});
const agentSchema = (name: string) =>
	storedAgentConfig({
		name,
		model: 'openai/gpt-4.1-mini',
		instructions: 'Use the attached Skills.',
	});

beforeAll(async () => {
	await testModules.loadModules(['skills', 'agents', 'n8n-packages']);
	await testDb.init();
	registerSkillUsage();
	license.mockLicenseState(Container.get(LicenseState));
	owner = await createOwner();
	source = await createTeamProject('Development', owner);
	destination = await createTeamProject('Production', owner);
	service = Container.get(N8nPackagesService);
}, 60_000);

beforeEach(async () => {
	// Drafts keep their Skill pins only with the preview enabled.
	process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS = 'true';
	Container.get(ModuleRegistry).settings.set('agents', { enabled: true });
	Container.get(InstanceWriteAccessService).setReadOnly(false);
	await clearAgentsAndSkills();
});

afterAll(async () => {
	delete process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS;
	await testDb.terminate();
});

async function deleteAgents() {
	await Container.get(DataSource).getRepository(AgentHistory).delete({});
	await Container.get(AgentRepository).delete({});
}

async function clearAgentsAndSkills() {
	await deleteAgents();
	await deleteAllSkills();
}

/** A source Skill with saved versions 1 to `count`. */
async function skillWithVersions(count: number) {
	const { id, versionId } = await createSkill({
		projectId: source.id,
		createdById: owner.id,
		content: content(1),
	});
	const versions = [versionId];
	for (let version = 2; version <= count; version++) {
		versions.push((await createSkillVersion(id, content(version), owner.id)).versionId);
	}
	return { id, versions };
}

async function useSkill(agent: Agent, skillId: string, versionId?: string) {
	await Container.get(AgentSkillRefsService).replaceDraftRefs(
		agent,
		[{ type: 'skill', id: skillId, ...(versionId ? { versionId } : {}) }],
		{},
	);
}

/** An Agent draft that follows the Skill, or pins one of its versions. */
async function agentUsing(name: string, skillId: string, versionId?: string) {
	const agent = await createAgent({ projectId: source.id, name, schema: agentSchema(name) });
	await useSkill(agent, skillId, versionId);
	return agent;
}

async function publishedAgentUsing(skillId: string, skillVersionId: string) {
	const agent = await agentUsing('Published', skillId);
	const published = await Container.get(AgentHistoryRepository).saveVersion(
		{
			versionId: `${agent.id}_published`,
			agentId: agent.id,
			schema: agentSchema('Published'),
			tools: {},
			publishedBy: 'Transfer test',
		},
		{},
	);
	await Container.get(AgentSkillRepository).insertPins([
		{ agentVersionId: published.versionId, skillId, skillVersionId },
	]);
	await Container.get(AgentRepository).setActiveVersionFenced(
		agent.id,
		agent.publicationRevision,
		published.versionId,
	);
	return agent;
}

async function exportAgents(agents: Agent[], versionPolicy?: ExportVersionPolicy) {
	const exported = await service.exportPackage({
		user: owner,
		agentIds: agents.map(({ id }) => id),
		...(versionPolicy ? { versionPolicy } : {}),
	});
	return await streamToBuffer(exported.stream);
}

async function readPackage(packageBuffer: Buffer) {
	const reader = new TarPackageReader(packageBuffer, new PackageImportConfig());
	const parser = Container.get(N8nPackageParser);
	const manifest = await parser.getManifest(reader);
	return { manifest, skills: await parser.getSkills(reader, manifest) };
}

async function importInto(
	packageBuffer: Buffer,
	conflictPolicy: ImportConflictPolicy = 'new-version',
) {
	return await service.importPackage(
		importPackageRequest({
			user: owner,
			projectId: destination.id,
			conflictPolicy,
			packageBuffer,
		}),
	);
}

async function refsOf(agentId: string) {
	return await Container.get(AgentSkillRefsService).refsForDraft({ id: agentId }, {});
}

async function pinnedInstructions(agentId: string, skillId: string) {
	const [ref] = await refsOf(agentId);
	const versions = await findSkillVersions(skillId);
	return versions.find(({ id }) => id === ref.versionId)?.instructions;
}

const history = async (skillId: string) =>
	(await findSkillVersions(skillId)).map(({ version, instructions }) => [version, instructions]);

/**
 * Three packages from one source: v1 to v5 with a pin on v3, then the pin moves to v4,
 * then the source saves v6. The destination imports the first one.
 */
async function transfers() {
	const skill = await skillWithVersions(5);
	const follower = await agentUsing('Follower', skill.id);
	const pinned = await agentUsing('Pinned', skill.id, skill.versions[2]);
	const first = await exportAgents([follower, pinned]);
	await useSkill(pinned, skill.id, skill.versions[3]);
	const movedPin = await exportAgents([follower, pinned]);
	await createSkillVersion(skill.id, content(6), owner.id);
	const newCurrent = await exportAgents([follower, pinned]);
	await clearAgentsAndSkills();
	await importInto(first);
	return { skill, follower, pinned, movedPin, newCurrent };
}

describe('Skills: only the versions that the selected Agents need travel', () => {
	it('writes only the current version when every Agent follows latest', async () => {
		const skill = await skillWithVersions(3);
		const follower = await agentUsing('Follower', skill.id);

		const { manifest, skills } = await readPackage(await exportAgents([follower]));

		expect(manifest.packageFormatVersion).toBe('1');
		expect(skills).toMatchObject([
			{
				id: skill.id,
				currentVersionId: skill.versions[2],
				snapshots: [{ versionId: skill.versions[2], skill: { instructions: 'Instructions 3.' } }],
			},
		]);
	});

	it('keeps the name and pin of an older Skill version without the preview', async () => {
		delete process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS;
		const { id, versionId } = await createSkill({
			projectId: source.id,
			createdById: owner.id,
			content: { ...content(1), name: '  Writing guide  ' },
		});
		const agent = await publishedAgentUsing(id, versionId);
		await createSkillVersion(id, content(2), owner.id);

		const packageBuffer = await exportAgents([agent], ExportVersionPolicy.PublishedStrict);
		await clearAgentsAndSkills();
		await importInto(packageBuffer);

		expect(await findLatestSkillVersion(id)).toMatchObject({
			version: 1,
			name: '  Writing guide  ',
			instructions: 'Instructions 1.',
		});
		expect(await pinnedInstructions(agent.id, id)).toBe('Instructions 1.');
	});

	it('keeps the published pin but not the draft pin under prefer-published without preview', async () => {
		delete process.env.N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS;
		const skill = await skillWithVersions(3);
		const draft = await agentUsing('Draft', skill.id, skill.versions[0]);
		const agent = await publishedAgentUsing(skill.id, skill.versions[1]);

		const packageBuffer = await exportAgents([agent, draft], ExportVersionPolicy.PreferPublished);

		const [file] = (await readPackage(packageBuffer)).skills;
		expect(file.currentVersionId).toBe(skill.versions[2]);
		expect(file.snapshots.map(({ versionId }) => versionId).sort()).toEqual(
			[skill.versions[1], skill.versions[2]].sort(),
		);
		await clearAgentsAndSkills();
		await importInto(packageBuffer);
		expect(await pinnedInstructions(agent.id, skill.id)).toBe('Instructions 2.');
		expect(await refsOf(draft.id)).toEqual([{ type: 'skill', id: skill.id }]);
		expect(await findLatestSkillVersion(skill.id)).toMatchObject({
			instructions: 'Instructions 3.',
		});
	});
});

describe('Version history and conflicts', () => {
	it('appends new versions without renumbering and keeps the highest version current', async () => {
		const { skill, follower, pinned, newCurrent } = await transfers();
		const before = await findSkillVersions(skill.id);

		await importInto(newCurrent);

		const after = await findSkillVersions(skill.id);
		expect(after.slice(0, 2)).toEqual(before);
		expect(await history(skill.id)).toEqual([
			[1, 'Instructions 3.'],
			[2, 'Instructions 5.'],
			[3, 'Instructions 4.'],
			[4, 'Instructions 6.'],
		]);
		expect(await findLatestSkillVersion(skill.id)).toMatchObject({
			version: 4,
			instructions: 'Instructions 6.',
		});
		expect(await pinnedInstructions(pinned.id, skill.id)).toBe('Instructions 4.');
		expect(await refsOf(follower.id)).toEqual([{ type: 'skill', id: skill.id }]);
	});

	it('appends a copy of the current content when a new pin lands above it', async () => {
		const { skill, pinned, movedPin } = await transfers();

		await importInto(movedPin);

		expect(await history(skill.id)).toEqual([
			[1, 'Instructions 3.'],
			[2, 'Instructions 5.'],
			[3, 'Instructions 4.'],
			[4, 'Instructions 5.'],
		]);
		const [, , , copy] = await findSkillVersions(skill.id);
		expect(copy.versionNote).toEqual({
			system: { type: 'import-kept-current', previousVersion: 2 },
		});
		expect(await pinnedInstructions(pinned.id, skill.id)).toBe('Instructions 4.');
	});

	describe('when the destination changed the Skill', () => {
		async function changedDestination() {
			const result = await transfers();
			await createSkillVersion(result.skill.id, content(99), owner.id);
			return result;
		}

		it('blocks the import until the user chooses the current content', async () => {
			const { skill, newCurrent } = await changedDestination();
			// `fail` also refuses existing Agents. Without them, only the Skill content conflicts.
			await deleteAgents();
			const before = await findSkillVersions(skill.id);

			await expect(importInto(newCurrent, 'fail')).rejects.toMatchObject({
				meta: {
					issues: expect.arrayContaining([
						expect.objectContaining({
							type: 'skill-conflict',
							message: 'Choose which current Skill content to keep.',
						}),
					]),
				},
			});
			expect(await findSkillVersions(skill.id)).toEqual(before);
		});

		it('keeps the destination content when the user skips the change', async () => {
			const { skill, pinned, newCurrent } = await changedDestination();
			const before = await findSkillVersions(skill.id);

			await importInto(newCurrent, 'skip');

			expect(await findSkillVersions(skill.id)).toEqual(before);
			expect(await findLatestSkillVersion(skill.id)).toMatchObject({
				instructions: 'Instructions 99.',
			});
			expect(await pinnedInstructions(pinned.id, skill.id)).toBe('Instructions 3.');
		});

		it('makes the package content current and keeps the destination change in history', async () => {
			const { skill, follower, newCurrent } = await changedDestination();

			await importInto(newCurrent, 'new-version');

			expect(await history(skill.id)).toEqual([
				[1, 'Instructions 3.'],
				[2, 'Instructions 5.'],
				[3, 'Instructions 99.'],
				[4, 'Instructions 4.'],
				[5, 'Instructions 6.'],
			]);
			expect(await findLatestSkillVersion(skill.id)).toMatchObject({
				instructions: 'Instructions 6.',
			});
			expect(await refsOf(follower.id)).toEqual([{ type: 'skill', id: skill.id }]);
		});
	});
});

describe('Synced Skills', () => {
	it('keeps the write protection of a synced destination Skill', async () => {
		const { skill, newCurrent } = await transfers();
		await linkSkill(skill.id, { projectId: destination.id, createdById: owner.id });
		const before = await findSkillVersions(skill.id);

		await expect(importInto(newCurrent)).rejects.toMatchObject({
			meta: {
				issues: expect.arrayContaining([
					expect.objectContaining({
						type: 'skill-conflict',
						message: 'The destination Skill is managed by a source.',
					}),
				]),
			},
		});
		expect(await findSkillVersions(skill.id)).toEqual(before);
	});
});

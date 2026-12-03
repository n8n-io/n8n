import { PostHogClient, InstanceWriteAccessService } from '@n8n/backend-services';
import {
	createTeamProject,
	getPersonalProject,
	mockInstance,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { TransactionRunner, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { ConflictError, ForbiddenError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { AgentHistory } from '@/modules/agents/entities/agent-history.entity';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { AgentSkillRepository } from '@/modules/agents/repositories/agent-skill.repository';

import { SkillVersion } from '../../database/entities/skill-version.entity';
import { SkillSourceConnection } from '../../database/entities/skill-source-connection.entity';
import { SkillRepository } from '../../database/repositories/skill.repository';
import { SkillService } from '../../services/skill.service';
import { SkillUsageProxy } from '../../services/skill-usage-proxy.service';
import { SkillRuntimeService } from '../../services/skill-runtime.service';
import { SkillSyncedError } from '../../errors/skill-synced.error';
import { createSkill, createSkillVersion, FakeSkillUsage, linkSkill } from '../../testing';
import { rowContent, toSkillContent } from '../../utils/skill-content';
import type { SkillImportSnapshot, SkillSnapshotImport } from '../../utils/skill-snapshot-import';

import { createOwner, createUser } from '@test-integration/db/users';
import { createAgent } from '@test-integration/db/agents';

const snapshot = (overrides: Partial<SkillImportSnapshot> = {}): SkillImportSnapshot => ({
	originVersionId: randomUUID(),
	skill: {
		name: 'Brand voice',
		description: 'Write in our voice',
		instructions: 'Imported instructions.',
		references: [
			{ path: 'guide.md', content: 'Read this guide.' },
			{ path: 'logo.png', content: 'AP8=', isBinary: true },
		],
	},
	frontmatter: { license: 'MIT', metadata: { tags: ['guide'] } },
	...overrides,
});

describe('Skill snapshot import', () => {
	mockInstance(PostHogClient);
	const usage = new FakeSkillUsage();
	let service: SkillService;
	let repository: SkillRepository;
	let txRunner: TransactionRunner;
	let owner: User;
	let member: User;

	beforeAll(async () => {
		await testModules.loadModules(['skills', 'agents']);
		await testDb.init();
		Container.get(SkillUsageProxy).register(usage);
		service = Container.get(SkillService);
		repository = Container.get(SkillRepository);
		txRunner = Container.get(TransactionRunner);
		owner = await createOwner();
		member = await createUser();
	});

	beforeEach(async () => await usage.seed({ agents: [], skills: [] }));
	afterEach(async () => {
		vi.restoreAllMocks();
		Container.get(InstanceWriteAccessService).setReadOnly(false);
		await Container.get(AgentRepository).delete({});
		await repository.deleteAll();
		await Container.get(DataSource).getRepository(SkillSourceConnection).delete({});
	});
	afterAll(async () => await testDb.terminate());

	async function batch(
		skillId: string,
		snapshots: SkillImportSnapshot[],
		current: SkillSnapshotImport['current'] = 'keep',
	): Promise<SkillSnapshotImport> {
		const latest = (await service.findLatest([skillId])).get(skillId);
		return {
			skillId,
			snapshots,
			current,
			target: latest?.target ?? { projectId: null },
			expectedVersionId: latest?.versionId ?? null,
		};
	}

	it('appends historical snapshots and one copy of v7, preserving content and exact pins', async () => {
		const original = snapshot();
		const content = toSkillContent(original.skill, original.frontmatter);
		const { id } = await createSkill({ source: 'github', content });
		for (let version = 2; version <= 7; version++) await createSkillVersion(id, content);
		const before = (await repository.findLatestSaved([id])).get(id)!;
		const project = await createTeamProject('Pinned Agent project');
		const agent = await createAgent({ projectId: project.id });
		const agentVersionId = randomUUID();
		await Container.get(DataSource).getRepository(AgentHistory).save({
			versionId: agentVersionId,
			agentId: agent.id,
			author: 'Test User',
		});
		const agentSkills = Container.get(AgentSkillRepository);
		await agentSkills.replaceDependencies(agent.id, [
			{ skillId: id, versionId: before.version.id },
		]);
		const pins = [{ skillId: id, skillVersionId: before.version.id }];
		await agentSkills.insertPins(pins.map((pin) => ({ ...pin, agentVersionId })));
		const draftRefs = await agentSkills.findBy({ agentId: agent.id });
		const historical = snapshot({
			skill: { ...original.skill, instructions: 'Older instructions.' },
		});
		const second = snapshot({ skill: { ...original.skill, instructions: 'Other instructions.' } });
		await usage.seed({
			agents: [{ key: 'follower', name: 'Follower', project: 'project' }],
			skills: [{ key: id, versions: [content.name] }],
			drafts: [{ agent: 'follower', skill: id }],
		});
		const refresh = vi.spyOn(usage, 'refreshAgents').mockImplementation(async () => {
			// A fresh read must see the committed final version when the refresh starts.
			expect((await repository.findLatestSaved([id])).get(id)?.version.version).toBe(10);
		});

		const result = await service.importSnapshots(owner, await batch(id, [historical, second]));
		const latest = (await repository.findLatestSaved([id])).get(id)!;
		expect(latest.version).toMatchObject({
			version: 10,
			originVersionId: null,
			versionNote: { type: 'import-kept-current', previousVersion: 7 },
		});
		expect(rowContent(latest)).toEqual(rowContent(before));
		expect(latest.version.contentHash).toBe(before.version.contentHash);
		expect(latest.version.id).not.toBe(before.version.id);
		expect(result.addedVersionIds).toHaveLength(3);
		expect(result.preservationVersionId).toBe(latest.version.id);
		const imported = await repository.findVersionByNumber(id, 8);
		expect(imported?.version).toMatchObject({
			originVersionId: historical.originVersionId,
			versionNote: { type: 'imported' },
		});
		expect(rowContent(imported!)).toEqual(toSkillContent(historical.skill, historical.frontmatter));
		expect(result.mappings.get(historical.originVersionId)?.versionId).toBe(imported?.version.id);
		expect(
			(await repository.findVersionsByIds([before.version.id])).get(before.version.id),
		).toMatchObject({ version: before.version, files: before.files });
		expect(await agentSkills.findBy({ agentId: agent.id })).toEqual(draftRefs);
		expect(await agentSkills.findPins(agentVersionId)).toEqual(pins);
		const pinned = await Container.get(SkillRuntimeService).resolveForAgentDraft([
			{ id, versionId: before.version.id },
		]);
		expect(pinned[id]).toEqual(original.skill);
		expect(refresh).toHaveBeenCalledExactlyOnceWith(['follower'], undefined);
	});

	it('creates only the required snapshots, with the selected current snapshot last', async () => {
		const older = snapshot();
		const chosen = snapshot({ skill: { ...older.skill, instructions: 'Chosen instructions.' } });
		const input = await batch('skill_new', [chosen, older], {
			originVersionId: chosen.originVersionId,
		});
		const first = await service.importSnapshots(owner, input);
		expect(first.mappings.get(older.originVersionId)?.version).toBe(1);
		expect(first.mappings.get(chosen.originVersionId)?.version).toBe(2);
		expect(first.currentVersionId).toBe(first.mappings.get(chosen.originVersionId)?.versionId);
		expect(first.currentVersionId).not.toBe(chosen.originVersionId);
		expect(first.preservationVersionId).toBeNull();
		const rows = await repository.findAllRows();
		const repeated = await service.importSnapshots(
			owner,
			await batch(input.skillId, input.snapshots, input.current),
		);
		expect(repeated.mappings).toEqual(first.mappings);
		expect(repeated.addedVersionIds).toEqual([]);
		expect(await repository.findAllRows()).toEqual(rows);
	});

	it('reuses mappings after native edits without adding another preservation copy on retry', async () => {
		const { id } = await createSkill();
		const imported = snapshot();
		const first = await service.importSnapshots(owner, await batch(id, [imported]));
		const native = await createSkillVersion(id, { instructions: 'A later native edit.' });
		expect((await repository.findLatestSaved([id])).get(id)?.version).toMatchObject({
			originVersionId: null,
			versionNote: null,
		});
		const rows = await repository.findAllRows();
		const retry = await service.importSnapshots(owner, await batch(id, [imported]));
		expect(retry.mappings).toEqual(first.mappings);
		expect(retry).toMatchObject({
			addedVersionIds: [],
			preservationVersionId: null,
			currentVersionId: native.versionId,
		});
		expect(await repository.findAllRows()).toEqual(rows);
	});

	it('keeps distinct identities with equal content and avoids an unnecessary preservation copy', async () => {
		const source = snapshot();
		const { id } = await createSkill({ content: toSkillContent(source.skill, source.frontmatter) });
		const other = { ...source, originVersionId: randomUUID() };
		const result = await service.importSnapshots(owner, await batch(id, [source, other]));
		expect(result.addedVersionIds).toHaveLength(2);
		expect(result.mappings.get(source.originVersionId)?.versionId).not.toBe(
			result.mappings.get(other.originVersionId)?.versionId,
		);
		expect(result.preservationVersionId).toBeNull();
	});

	it('matches a native UUID on return and scopes retained origins to the mapped Skill', async () => {
		const source = snapshot();
		const native = await createSkill({ content: toSkillContent(source.skill, source.frontmatter) });
		const returned = { ...source, originVersionId: native.versionId };
		const result = await service.importSnapshots(owner, await batch(native.id, [returned]));
		expect(result.addedVersionIds).toEqual([]);
		expect(result.mappings.get(native.versionId)?.versionId).toBe(native.versionId);
		const project = await createTeamProject('Destination');
		const copy = await createSkill({ projectId: project.id });
		const copied = await service.importSnapshots(owner, await batch(copy.id, [returned]));
		expect(copied.mappings.get(native.versionId)?.versionId).not.toBe(native.versionId);
		expect(
			await service.findImportSnapshots(copy.id, [native.versionId], { projectId: project.id }),
		).toEqual(copied.mappings);
		expect(
			await service.findImportSnapshots(copy.id, [randomUUID()], { projectId: project.id }),
		).toEqual(new Map());
		await expect(
			service.findImportSnapshots(copy.id, [native.versionId], { projectId: null }),
		).rejects.toThrow(ConflictError);
	});

	it('does not treat an imported local UUID as a native source identity', async () => {
		const source = snapshot();
		const input = await batch('skill_new', [source], { originVersionId: source.originVersionId });
		const result = await service.importSnapshots(owner, input);
		expect(
			await service.findImportSnapshots(input.skillId, [result.currentVersionId], input.target),
		).toEqual(new Map());
	});

	it('copies an already mapped snapshot when the user chooses its content as current', async () => {
		const { id } = await createSkill();
		const source = snapshot();
		const first = await service.importSnapshots(owner, await batch(id, [source]));
		const result = await service.importSnapshots(
			owner,
			await batch(id, [source], { originVersionId: source.originVersionId }),
		);
		expect(result.mappings).toEqual(first.mappings);
		expect(result.addedVersionIds).toHaveLength(1);
		expect((await repository.findLatestSaved([id])).get(id)?.version).toMatchObject({
			instructions: source.skill.instructions,
			originVersionId: null,
			versionNote: { type: 'import-kept-current', previousVersion: 2 },
		});
	});

	it('rejects changed content for an existing identity without changing any stored rows', async () => {
		const { id } = await createSkill();
		const source = snapshot();
		await service.importSnapshots(owner, await batch(id, [source]));
		const rows = await repository.findAllRows();
		const changed = {
			...source,
			skill: { ...source.skill, instructions: 'Different workflow bindings.' },
		};
		await expect(
			service.importSnapshots(owner, await batch(id, [snapshot(), changed])),
		).rejects.toThrow('differs from its saved mapping');
		expect(await repository.findAllRows()).toEqual(rows);
	});

	it.each(['existing', 'new'])(
		'rolls back every write and mapping after a file failure (%s Skill)',
		async (kind) => {
			const id = kind === 'existing' ? (await createSkill()).id : 'skill_new';
			const first = snapshot();
			const invalid = snapshot({
				skill: {
					...first.skill,
					references: [
						{ path: 'a.md', content: 'a' },
						{ path: 'a.md', content: 'b' },
					],
				},
			});
			const rows = await repository.findAllRows();
			const input = await batch(
				id,
				[first, invalid],
				kind === 'existing' ? 'keep' : { originVersionId: invalid.originVersionId },
			);
			await expect(service.importSnapshots(owner, input)).rejects.toThrow();
			expect(await repository.findAllRows()).toEqual(rows);
			expect(usage.refreshed).toEqual([]);
		},
	);

	it('defers refresh to an outer transaction and rolls back a completed batch with it', async () => {
		const { id } = await createSkill();
		const input = await batch(id, [snapshot()]);
		await usage.seed({
			agents: [{ key: 'follower', name: 'Follower', project: 'project' }],
			skills: [{ key: id, versions: ['Brand voice'] }],
			drafts: [{ agent: 'follower', skill: id }],
		});
		const rows = await repository.findAllRows();
		await expect(
			txRunner.run({}, async (ctx) => {
				const result = await service.importSnapshots(owner, input, ctx);
				expect(result.followingAgentIds).toEqual(['follower']);
				expect(usage.refreshed).toEqual([]);
				throw new Error('Abort outer transaction');
			}),
		).rejects.toThrow('Abort outer transaction');
		expect(await repository.findAllRows()).toEqual(rows);
		expect(usage.refreshed).toEqual([]);
	});

	it('serializes concurrent imports and reuses the committed mapping on retry', async () => {
		const { id } = await createSkill();
		const input = await batch(id, [snapshot()]);
		const results = await Promise.allSettled([
			service.importSnapshots(owner, input),
			service.importSnapshots(owner, input),
		]);
		expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
		const rejected = results.find((result) => result.status === 'rejected');
		expect(rejected?.reason).toBeInstanceOf(ConflictError);
		const retry = await service.importSnapshots(owner, await batch(id, input.snapshots));
		expect(retry.addedVersionIds).toEqual([]);
		expect(await repository.findVersionList(id)).toHaveLength(3);
	});

	it('rejects a stale version or changed scope before writing', async () => {
		const { id } = await createSkill();
		const input = await batch(id, [snapshot()]);
		await createSkillVersion(id, { instructions: 'New native edit.' });
		await expect(service.importSnapshots(owner, input)).rejects.toThrow(ConflictError);
		const fresh = await batch(id, input.snapshots);
		await expect(
			service.importSnapshots(owner, { ...fresh, target: { projectId: 'another-project' } }),
		).rejects.toThrow('scope changed');
		expect(await repository.findVersionList(id)).toHaveLength(2);
	});

	it('checks create and update permissions and protected instance settings', async () => {
		const { id } = await createSkill();
		const source = snapshot();
		const existing = await batch(id, [source]);
		const fresh = await batch('skill_new', [source], { originVersionId: source.originVersionId });
		for (const input of [existing, fresh]) {
			await expect(service.importSnapshots(member, input)).rejects.toThrow(ForbiddenError);
		}
		Container.get(InstanceWriteAccessService).setReadOnly(true);
		await expect(service.importSnapshots(owner, existing)).rejects.toThrow(ForbiddenError);
		expect(await repository.findVersionList(id)).toHaveLength(1);
	});

	it('refuses writes to a destination with a source link even when source checks are off', async () => {
		const { id } = await createSkill();
		await linkSkill(id, { projectId: null, createdById: owner.id });
		await expect(service.importSnapshots(owner, await batch(id, [snapshot()]))).rejects.toThrow(
			SkillSyncedError,
		);
		expect(await repository.findVersionList(id)).toHaveLength(1);
	});

	it.each(['existing', 'new'])(
		'checks project permissions in the caller transaction (%s Skill)',
		async (kind) => {
			const project = await getPersonalProject(member);
			const id =
				kind === 'existing' ? (await createSkill({ projectId: project.id })).id : 'skill_new';
			const source = snapshot();
			const input = await batch(id, [source], { originVersionId: source.originVersionId });
			input.target = { projectId: project.id };
			const result = await txRunner.run(
				{},
				async (ctx) => await service.importSnapshots(member, input, ctx),
			);
			expect(result.addedVersionIds).toHaveLength(1);
			expect((await repository.findLatestSaved([id])).get(id)?.version.id).toBe(
				result.currentVersionId,
			);
		},
	);

	it('rejects a final name that conflicts with another Skill of a following Agent', async () => {
		const { id } = await createSkill();
		const source = snapshot();
		const renamed = { ...source, skill: { ...source.skill, name: 'Other name' } };
		await usage.seed({
			agents: [{ key: 'follower', name: 'Follower', project: 'project' }],
			skills: [
				{ key: id, versions: ['Brand voice'] },
				{ key: 'other', versions: ['Other name'] },
			],
			drafts: [
				{ agent: 'follower', skill: id },
				{ agent: 'follower', skill: 'other' },
			],
		});
		await expect(
			service.importSnapshots(
				owner,
				await batch(id, [renamed], { originVersionId: renamed.originVersionId }),
			),
		).rejects.toThrow('Other name');
		expect(await repository.findVersionList(id)).toHaveLength(1);
	});

	it('checks final current names but allows a historical name used by another Skill', async () => {
		const { id } = await createSkill();
		const source = snapshot();
		const historical = { ...source, skill: { ...source.skill, name: 'Taken name' } };
		await createSkill({ content: { name: historical.skill.name } });
		await service.importSnapshots(owner, await batch(id, [historical]));
		await expect(
			service.importSnapshots(
				owner,
				await batch(id, [historical], { originVersionId: historical.originVersionId }),
			),
		).rejects.toThrow('That name is taken');
		expect(await repository.findVersionList(id)).toHaveLength(3);
	});

	it('refuses ambiguous stored identities instead of selecting one', async () => {
		const { id, versionId } = await createSkill();
		await repository.insertSavedVersion(
			id,
			2,
			toSkillContent(snapshot().skill),
			owner.id,
			{},
			null,
			{
				originVersionId: versionId,
				versionNote: { type: 'imported' },
			},
		);
		await expect(service.findImportSnapshots(id, [versionId], { projectId: null })).rejects.toThrow(
			'ambiguous',
		);
	});

	it('rejects missing current references, duplicate identities and missing destination Skills', async () => {
		const { id } = await createSkill();
		const source = snapshot();
		await expect(
			service.importSnapshots(owner, await batch(id, [source], { originVersionId: randomUUID() })),
		).rejects.toThrow('snapshot is missing');
		await expect(service.importSnapshots(owner, await batch(id, [source, source]))).rejects.toThrow(
			'must occur once',
		);
		await expect(
			service.importSnapshots(owner, await batch('skill_new', [source])),
		).rejects.toThrow('needs a current snapshot');
		const input = await batch(id, [source]);
		await repository.deleteSkill(id);
		await expect(service.importSnapshots(owner, input)).rejects.toThrow('Skill not found');
		expect(await Container.get(DataSource).getRepository(SkillVersion).count()).toBe(0);
	});
});

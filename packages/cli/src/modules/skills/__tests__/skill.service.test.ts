import {
	AGENT_SKILL_REFERENCE_MAX_COUNT,
	AGENT_SKILL_REFERENCES_TOTAL_MAX_LENGTH,
	SaveSkillDto,
	type ListSkillsQueryDto,
} from '@n8n/api-types';
import { Person, type User } from '@n8n/db';
import { ConflictError, ForbiddenError, NotFoundError, UserError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import {
	createSkillServices,
	PROJECT,
	TX_CTX,
	expectError,
	skillRow,
	versionRow,
	resetSkillMocks,
} from './test-utils/skill-services';
import type { SkillFile } from '../database/entities/skill-file.entity';
import type { SkillSourceLink } from '../database/entities/skill-source-link.entity';
import type { Skill } from '../database/entities/skill.entity';
import { SkillSyncedError } from '../errors/skill-synced.error';
import { toAgentSkill, type ResolvedSkillRow } from '../utils/skill-content';
import { getSkillHash } from '../utils/skill-hash';
import { SKILL_WORKFLOW_MENTION_HINT } from '../utils/skill-workflow-mention-hint';

vi.mock('@n8n/permissions', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/permissions')>()),
	hasGlobalScope: vi.fn(),
}));

// The rules (names, moves, the delete guard) have decision tables in skill.policy.test.ts.
// These tests cover how the service wires them: what it reads, under which lock and
// transaction, and what it writes or refuses. The agents come from `FakeSkillUsage`.
describe('SkillService', () => {
	const {
		logger,
		skills,
		usage,
		skillUsage,
		txRunner,
		projectScope,
		access,
		telemetry,
		users,
		links,
		skillSyncGate,
		workflowsInSkillsGate,
		sharedWorkflows,
		service,
	} = createSkillServices();
	const user = mock<User>({ id: 'user-1' });

	beforeEach(async () => await resetSkillMocks({ skills, usage, txRunner, links, skillSyncGate }));

	it('checks instance write settings before trusted Skill writes', async () => {
		const {
			service: protectedService,
			instanceWriteAccess,
			txRunner: protectedTxRunner,
		} = createSkillServices();
		instanceWriteAccess.setReadOnly(true);
		const target = { projectId: PROJECT };

		await expect(
			protectedService.createTrusted({
				target,
				skill: { name: 'Guide', description: 'A guide', instructions: 'Follow the guide.' },
				source: 'ui',
				createdById: user.id,
			}),
		).rejects.toThrow(ForbiddenError);
		await expect(
			protectedService.saveTrusted('skill_a', { baseSkillHash: 'hash' }, user.id),
		).rejects.toThrow(ForbiddenError);
		await expect(protectedService.moveTrusted('skill_a', target, undefined)).rejects.toThrow(
			ForbiddenError,
		);
		await expect(
			protectedService.setAssistantAvailability('skill_a', true, target),
		).rejects.toThrow(ForbiddenError);
		await expect(protectedService.setMcpAvailability('skill_a', true, target)).rejects.toThrow(
			ForbiddenError,
		);
		expect(protectedTxRunner.run).not.toHaveBeenCalled();
	});

	describe('createTrusted', () => {
		it('creates the skill with an id in the agent skill format', async () => {
			const id = await service.createTrusted({
				target: { projectId: PROJECT },
				skill: { name: 'n', description: 'd', instructions: 'i' },
				source: 'ui',
				createdById: user.id,
			});

			expect(id).toMatch(/^skill_[A-Za-z0-9]{16}$/);
			expect(skills.createSkill).toHaveBeenCalledWith(
				{ id, target: { projectId: PROJECT }, source: 'ui', createdById: user.id },
				expect.objectContaining({ name: 'n', frontmatter: null }),
				expect.anything(),
			);
		});

		it('stores every frontmatter key of v1', async () => {
			const frontmatter = { 'allowed-tools': ['Read'], license: 'MIT', metadata: { team: 'a' } };

			await service.createTrusted({
				target: { projectId: PROJECT },
				skill: { name: 'n', description: 'd', instructions: 'i' },
				frontmatter,
				source: 'github',
				createdById: user.id,
			});

			expect(skills.createSkill).toHaveBeenCalledWith(
				expect.objectContaining({ source: 'github' }),
				expect.objectContaining({ frontmatter }),
				expect.anything(),
			);
		});

		it('refuses blank instructions', async () => {
			await expect(
				service.createTrusted({
					target: { projectId: PROJECT },
					skill: { name: 'n', description: 'd', instructions: '  ' },
					source: 'ui',
					createdById: user.id,
				}),
			).rejects.toThrow(UserError);
			expect(skills.createSkill).not.toHaveBeenCalled();
		});

		it('refuses a name that the names of the target scope hold', async () => {
			skills.findLatestNamesInTarget.mockResolvedValue([
				{ skillId: 'skill_x', name: 'Brand voice' },
			]);

			await expect(
				service.createTrusted({
					target: { projectId: PROJECT },
					skill: { name: 'brand-voice', description: 'd', instructions: 'i' },
					source: 'ui',
					createdById: user.id,
					checkNameTaken: true,
				}),
			).rejects.toThrow('That name is taken, choose another');
			expect(skills.findLatestNamesInTarget).toHaveBeenCalledWith(
				{ projectId: PROJECT },
				expect.anything(),
			);
			expect(skills.createSkill).not.toHaveBeenCalled();
		});

		it('lets a copy keep the name of the skill it copies', async () => {
			skills.findLatestNamesInTarget.mockResolvedValue([
				{ skillId: 'skill_x', name: 'Brand voice' },
			]);

			await service.createTrusted({
				target: { projectId: PROJECT },
				skill: { name: 'Brand voice', description: 'd', instructions: 'i' },
				source: 'agent',
				createdById: user.id,
			});

			expect(skills.findLatestNamesInTarget).not.toHaveBeenCalled();
			expect(skills.createSkill).toHaveBeenCalled();
		});
	});

	describe('newName', () => {
		it('answers the next free name among the names of the target scope', async () => {
			const target = { projectId: PROJECT };
			vi.spyOn(access, 'resolveCreateTarget').mockResolvedValue(target);
			skills.findLatestNamesInTarget.mockResolvedValue([
				{ skillId: 'a', name: 'new-skill' },
				{ skillId: 'b', name: 'New skill 2' },
			]);

			const { name } = await service.newName(user, {
				name: 'New skill',
				scope: 'project',
				projectId: PROJECT,
			});

			expect(name).toBe('New skill 3');
			expect(skills.findLatestNamesInTarget).toHaveBeenCalledWith(target, {});
		});
	});

	describe('saveTrusted', () => {
		const skill = skillRow('skill_a', { projectId: PROJECT });

		/** Mocks the latest version and returns its hash, the base an editor sends back. */
		function givenLatest(latest: ResolvedSkillRow): string {
			skills.findLatestSaved.mockImplementation(async (ids) => {
				const rows = new Map<string, ResolvedSkillRow>();
				if (ids.includes('skill_a')) rows.set('skill_a', latest);
				return rows;
			});
			skills.nextVersionNumber.mockResolvedValue(3);
			skills.insertSavedVersion.mockResolvedValue('new-version-id');
			return getSkillHash(toAgentSkill(latest));
		}

		/** Two agents follow skill_a. Support bot also runs a skill named "Pricing". */
		async function givenFollowers() {
			await usage.seed({
				agents: [
					{ key: 'agent-1', name: 'Support bot', project: PROJECT },
					{ key: 'agent-2', name: 'Sales bot', project: PROJECT },
				],
				skills: [
					{ key: 'skill_a', versions: ['Brand voice'] },
					{ key: 'skill_b', versions: ['Pricing'] },
				],
				drafts: [
					{ agent: 'agent-1', skill: 'skill_a' },
					{ agent: 'agent-1', skill: 'skill_b' },
					{ agent: 'agent-2', skill: 'skill_a' },
				],
			});
		}

		it('creates nothing when the content matches the latest version', async () => {
			const baseSkillHash = givenLatest(versionRow(skill, 2));
			await givenFollowers();

			const result = await service.saveTrusted(
				'skill_a',
				{ baseSkillHash, instructions: 'Use short sentences.' },
				user.id,
			);

			expect(result).toMatchObject({ versionId: 'skill_a-v2', version: 2, created: false });
			expect(result.followingAgentIds).toEqual([]);
			expect(skills.insertSavedVersion).not.toHaveBeenCalled();
			expect(usage.refreshed).toEqual([]);
		});

		it('saves changed content as the next version under an edit lock', async () => {
			const baseSkillHash = givenLatest(versionRow(skill, 2));

			const result = await service.saveTrusted(
				'skill_a',
				{
					baseSkillHash,
					instructions: 'new',
					references: [{ path: 'references/a.md', content: 'a' }],
				},
				user.id,
			);

			expect(result).toMatchObject({ versionId: 'new-version-id', version: 3, created: true });
			expect(result.skill).toMatchObject({ name: 'Brand voice', instructions: 'new' });
			expect(skills.lockForEdit).toHaveBeenCalledWith(['skill_a'], TX_CTX);
			expect(skills.insertSavedVersion).toHaveBeenCalledWith(
				'skill_a',
				3,
				expect.objectContaining({
					name: 'Brand voice',
					instructions: 'new',
					files: [{ path: 'references/a.md', content: 'a' }],
				}),
				user.id,
				TX_CTX,
				undefined,
			);
		});

		it('checks a new name against the names of its own scope', async () => {
			const baseSkillHash = givenLatest(versionRow(skill, 2));
			skills.findLatestNamesInTarget.mockResolvedValue([
				{ skillId: 'skill_a', name: 'Brand voice' },
				{ skillId: 'skill_x', name: 'Code review' },
			]);

			await expect(
				service.saveTrusted('skill_a', { baseSkillHash, name: 'code-review' }, user.id),
			).rejects.toThrow('That name is taken, choose another');
			expect(skills.findLatestNamesInTarget).toHaveBeenCalledWith({ projectId: PROJECT }, TX_CTX);
			expect(skills.insertSavedVersion).not.toHaveBeenCalled();
		});

		it('trims a new name before it checks and stores it', async () => {
			const baseSkillHash = givenLatest(versionRow(skill, 2));

			const result = await service.saveTrusted(
				'skill_a',
				{ baseSkillHash, name: '  Renamed  ' },
				user.id,
			);

			expect(result.skill.name).toBe('Renamed');
			expect(skills.lockNames).toHaveBeenCalledWith(TX_CTX);
			expect(skills.insertSavedVersion).toHaveBeenCalledWith(
				'skill_a',
				3,
				expect.objectContaining({ name: 'Renamed' }),
				user.id,
				expect.anything(),
				undefined,
			);
		});

		it('refuses a new name of only spaces', async () => {
			const baseSkillHash = givenLatest(versionRow(skill, 2));

			await expect(
				service.saveTrusted('skill_a', { baseSkillHash, name: '   ' }, user.id),
			).rejects.toThrow('Skill name is required.');
			expect(skills.insertSavedVersion).not.toHaveBeenCalled();
		});

		it.each([
			['the skill left the checked scope', { checkedTarget: { projectId: null } }],
			['a newer version exists', { baseVersionId: 'skill_a-v1' }],
		])('refuses a save when %s', async (_case, guard) => {
			const baseSkillHash = givenLatest(versionRow(skill, 2));

			await expect(
				service.saveTrusted('skill_a', { baseSkillHash, instructions: 'new', ...guard }, user.id),
			).rejects.toThrow(ConflictError);
			expect(skills.insertSavedVersion).not.toHaveBeenCalled();
		});

		it('replaces the frontmatter when the update sets it', async () => {
			const baseSkillHash = givenLatest(versionRow(skill, 2, { frontmatter: { license: 'MIT' } }));

			await service.saveTrusted(
				'skill_a',
				{
					baseSkillHash,
					frontmatter: { license: 'Apache-2.0' },
					baseVersionId: 'skill_a-v2',
					checkedTarget: { projectId: PROJECT },
				},
				user.id,
			);

			expect(skills.insertSavedVersion).toHaveBeenCalledWith(
				'skill_a',
				3,
				expect.objectContaining({ frontmatter: { license: 'Apache-2.0' } }),
				user.id,
				TX_CTX,
				undefined,
			);
		});

		it.each([undefined, 'BRAND_VOICE'])(
			'does not lock or check an unchanged name key (%s)',
			async (name) => {
				const baseSkillHash = givenLatest(versionRow(skill, 2));

				await service.saveTrusted(
					'skill_a',
					{ baseSkillHash, ...(name === undefined ? {} : { name }), instructions: 'new' },
					user.id,
				);

				expect(skills.lockNames).not.toHaveBeenCalled();
				expect(skills.findLatestNamesInTarget).not.toHaveBeenCalled();
			},
		);

		it('removes references set to an empty list', async () => {
			const baseSkillHash = givenLatest(
				versionRow(skill, 2, {}, [{ path: 'references/a.md', content: 'a' }]),
			);

			const result = await service.saveTrusted(
				'skill_a',
				{ baseSkillHash, references: [] },
				user.id,
			);

			expect(result.skill).not.toHaveProperty('references');
		});

		it('ignores allowed tools in the update', async () => {
			const baseSkillHash = givenLatest(
				versionRow(skill, 2, { frontmatter: { 'allowed-tools': 'Read' } }),
			);

			const result = await service.saveTrusted(
				'skill_a',
				{ baseSkillHash, instructions: 'new', allowedTools: ['Bash'] },
				user.id,
			);

			expect(result.skill).not.toHaveProperty('allowedTools');
			expect(skills.insertSavedVersion).toHaveBeenCalledWith(
				'skill_a',
				3,
				expect.objectContaining({ frontmatter: { 'allowed-tools': 'Read' } }),
				user.id,
				TX_CTX,
				undefined,
			);
		});

		it('keeps frontmatter keys the editor does not know', async () => {
			const baseSkillHash = givenLatest(
				versionRow(skill, 2, { frontmatter: { license: 'MIT', 'allowed-tools': 'Read' } }),
			);

			await service.saveTrusted('skill_a', { baseSkillHash, instructions: 'new' }, user.id);

			expect(skills.insertSavedVersion).toHaveBeenCalledWith(
				'skill_a',
				3,
				expect.objectContaining({ frontmatter: { license: 'MIT', 'allowed-tools': 'Read' } }),
				user.id,
				TX_CTX,
				undefined,
			);
		});

		// The check runs under the edit lock, so two saves from the same base cannot both pass.
		it('refuses a stale base hash after taking the edit lock', async () => {
			givenLatest(versionRow(skill, 2));

			await expect(
				service.saveTrusted('skill_a', { instructions: 'new', baseSkillHash: 'stale' }, user.id),
			).rejects.toThrow(ConflictError);
			expect(skills.lockForEdit.mock.invocationCallOrder[0]).toBeLessThan(
				skills.findLatestSaved.mock.invocationCallOrder[0],
			);
			expect(skills.insertSavedVersion).not.toHaveBeenCalled();
		});

		describe('a synced skill', () => {
			const synced = mock<Skill>({
				id: 'skill_a',
				projectId: PROJECT,
				source: 'github',
			});

			// A link makes a skill synced, not its source value.
			beforeEach(() => links.isLinked.mockResolvedValue(true));

			it.each([
				{ case: 'new instructions', update: { instructions: 'new' } },
				{ case: 'a rename', update: { name: 'Tone' } },
				{
					case: 'a new reference',
					update: { references: [{ path: 'references/a.md', content: 'a' }] },
				},
				{
					case: 'new frontmatter',
					update: { frontmatter: { license: 'MIT' }, baseVersionId: 'skill_a-v2' },
				},
			])('refuses $case from every caller but Skill Sync', async ({ update }) => {
				const baseSkillHash = givenLatest(versionRow(synced, 2));

				await expectError(
					service.saveTrusted('skill_a', { baseSkillHash, ...update }, user.id),
					SkillSyncedError,
					'"Brand voice" is synced from GitHub, so it is read-only in n8n. Change it in GitHub.',
				);
				expect(skills.insertSavedVersion).not.toHaveBeenCalled();
			});

			it('lets a save with unchanged content pass', async () => {
				const baseSkillHash = givenLatest(versionRow(synced, 2));

				const result = await service.saveTrusted(
					'skill_a',
					{ baseSkillHash, instructions: 'Use short sentences.' },
					user.id,
				);

				expect(result).toMatchObject({ version: 2, created: false });
			});

			// Skill Sync sends every field, because a field that the update leaves out keeps its
			// stored value: `references: []` removes the files of the latest version.
			it('stores the full content from Skill Sync, frontmatter included, as the next version', async () => {
				const latest = versionRow(synced, 2, { frontmatter: { 'allowed-tools': 'Read' } }, [
					{ path: 'references/a.md', content: 'a' },
				]);
				const baseSkillHash = givenLatest(latest);
				const fetched = {
					name: 'Brand voice',
					description: 'Write in our voice',
					instructions: 'Use short sentences.',
					frontmatter: { 'allowed-tools': 'Read Bash' },
					files: [],
				};

				const result = await service.saveTrusted(
					'skill_a',
					{
						name: fetched.name,
						description: fetched.description,
						instructions: fetched.instructions,
						references: [],
						frontmatter: fetched.frontmatter,
						baseSkillHash,
						baseVersionId: latest.version.id,
					},
					user.id,
					{},
					{ allowSynced: true, sourceRevision: 'reviewed-revision' },
				);

				expect(result).toMatchObject({ version: 3, created: true });
				expect(skills.insertSavedVersion).toHaveBeenCalledWith(
					'skill_a',
					3,
					fetched,
					user.id,
					TX_CTX,
					'reviewed-revision',
				);
			});

			it('refuses content from Skill Sync that starts from an older version', async () => {
				const baseSkillHash = givenLatest(versionRow(synced, 2));

				await expect(
					service.saveTrusted(
						'skill_a',
						{ baseSkillHash, instructions: 'new', baseVersionId: 'skill_a-v1' },
						user.id,
						{},
						{ allowSynced: true },
					),
				).rejects.toThrow(ConflictError);
				expect(skills.insertSavedVersion).not.toHaveBeenCalled();
			});
		});

		it('keeps the stored frontmatter when the update leaves it out', async () => {
			const baseSkillHash = givenLatest(versionRow(skill, 2, { frontmatter: { license: 'MIT' } }));

			await service.saveTrusted('skill_a', { baseSkillHash, instructions: 'new' }, user.id);

			expect(skills.insertSavedVersion).toHaveBeenCalledWith(
				'skill_a',
				3,
				expect.objectContaining({ instructions: 'new', frontmatter: { license: 'MIT' } }),
				user.id,
				TX_CTX,
				undefined,
			);
		});

		it('refuses blank instructions', async () => {
			const baseSkillHash = givenLatest(versionRow(skill, 2));

			await expect(
				service.saveTrusted('skill_a', { baseSkillHash, instructions: ' ' }, user.id),
			).rejects.toThrow(UserError);
		});

		it('marks the following agents in the transaction and refreshes them after the commit', async () => {
			const baseSkillHash = givenLatest(versionRow(skill, 2));
			await givenFollowers();
			const findFollowingAgentIds = vi.spyOn(skillUsage, 'findFollowingAgentIds');

			const result = await service.saveTrusted(
				'skill_a',
				{ baseSkillHash, instructions: 'new' },
				user.id,
				{},
				{ pushRef: 'push-ref-1' },
			);

			expect(findFollowingAgentIds).toHaveBeenCalledWith('skill_a', TX_CTX);
			expect(result.followingAgentIds).toEqual(['agent-1', 'agent-2']);
			expect(usage.refreshed).toEqual([
				{ agentIds: ['agent-1', 'agent-2'], excludePushRef: 'push-ref-1' },
			]);
		});

		it("leaves the refresh to the caller when it runs in the caller's transaction", async () => {
			const baseSkillHash = givenLatest(versionRow(skill, 2));
			await givenFollowers();

			const result = await service.saveTrusted(
				'skill_a',
				{ baseSkillHash, instructions: 'new' },
				user.id,
				TX_CTX,
			);

			expect(result.followingAgentIds).toEqual(['agent-1', 'agent-2']);
			expect(usage.refreshed).toEqual([]);
		});

		it('refuses a rename that clashes on an agent that follows the skill', async () => {
			const baseSkillHash = givenLatest(versionRow(skill, 2));
			await givenFollowers();

			await expectError(
				service.saveTrusted('skill_a', { baseSkillHash, name: 'pricing' }, user.id),
				UserError,
				'Cannot rename to "pricing": Support bot already uses a skill with a name like that.',
			);
			expect(skills.insertSavedVersion).not.toHaveBeenCalled();
		});

		it('saves a rename that clashes on no agent', async () => {
			const baseSkillHash = givenLatest(versionRow(skill, 2));
			await givenFollowers();

			await expect(
				service.saveTrusted('skill_a', { baseSkillHash, name: 'Tone' }, user.id),
			).resolves.toMatchObject({ created: true });
		});

		it('throws NotFoundError for a missing skill', async () => {
			await expect(
				service.saveTrusted('skill_gone', { name: 'x', baseSkillHash: 'any' }, user.id),
			).rejects.toThrow(NotFoundError);
		});
	});

	describe('moveTrusted', () => {
		/** skill_a is used by Support bot and Sales bot in p1, and by Ops bot in p2. */
		async function givenUsers(...agentKeys: string[]) {
			await usage.seed({
				agents: [
					{ key: 'agent-1', name: 'Support bot', project: 'p1' },
					{ key: 'agent-2', name: 'Sales bot', project: 'p1' },
					{ key: 'agent-3', name: 'Ops bot', project: 'p2' },
				],
				skills: [{ key: 'skill_a', versions: ['Brand voice'] }],
				drafts: agentKeys.map((agent) => ({ agent, skill: 'skill_a' })),
			});
		}

		it('reads the agents that use the skill under the edit lock, then moves it', async () => {
			await givenUsers('agent-1', 'agent-2');
			const findUsingAgentIds = vi.spyOn(skillUsage, 'findUsingAgentIds');

			await service.moveTrusted('skill_a', { projectId: 'p1' }, undefined);

			expect(skills.lockForEdit).toHaveBeenCalledWith(['skill_a'], TX_CTX);
			expect(findUsingAgentIds).toHaveBeenCalledWith('skill_a', TX_CTX);
			expect(skills.lockForEdit.mock.invocationCallOrder[0]).toBeLessThan(
				findUsingAgentIds.mock.invocationCallOrder[0],
			);
			expect(skills.updateTarget).toHaveBeenCalledWith('skill_a', { projectId: 'p1' }, TX_CTX);
		});

		it('refuses a move that takes the skill away from agents, and names them', async () => {
			await givenUsers('agent-1', 'agent-2', 'agent-3');

			await expectError(
				service.moveTrusted('skill_a', { projectId: 'p2' }, undefined),
				ConflictError,
				'"Support bot", "Sales bot" would lose access to this skill. Choose a scope that includes those agents, or detach the skill from them first.',
			);
			expect(skills.updateTarget).not.toHaveBeenCalled();
		});

		it('names only the agents in the projects that the caller passes', async () => {
			await givenUsers('agent-1', 'agent-3');

			await expectError(
				service.moveTrusted(
					'skill_a',
					{ projectId: 'p9' },
					undefined,
					{},
					{ agentProjectIds: ['p2'] },
				),
				ConflictError,
				'"Ops bot", 1 agent in other projects would lose access to this skill. Choose a scope that includes those agents, or detach the skill from them first.',
			);
		});

		it('does not let the agent that asks for the move block it', async () => {
			await givenUsers('agent-1', 'agent-3');

			await service.moveTrusted('skill_a', { projectId: 'p2' }, 'agent-1');

			expect(skills.updateTarget).toHaveBeenCalled();
		});

		it('refuses to move a synced skill on its own, for every caller', async () => {
			await givenUsers();
			links.findLinkBySkillId.mockResolvedValue(mock<SkillSourceLink>({ sourceId: 'source-1' }));
			skills.findLatestSummaries.mockResolvedValue(
				new Map([['skill_a', { name: 'Brand voice', description: 'd', version: 1 }]]),
			);
			skills.findByIds.mockResolvedValue([mock<Skill>({ id: 'skill_a', source: 'github' })]);

			await expectError(
				service.moveTrusted('skill_a', { projectId: null }, undefined),
				SkillSyncedError,
				'"Brand voice" is synced from GitHub, so it moves only with its source. Stop syncing it to move it on its own.',
			);
			expect(links.findLinkBySkillId).toHaveBeenCalledWith('skill_a', TX_CTX);
			expect(skills.updateTarget).not.toHaveBeenCalled();
		});

		it('refuses to move a skill into a scope that holds a name like it', async () => {
			skills.findLatestSummaries.mockResolvedValue(
				new Map([['skill_a', { name: 'Brand voice', description: 'd', version: 1 }]]),
			);
			skills.findLatestNamesInTarget.mockResolvedValue([
				{ skillId: 'skill_x', name: 'brand_voice' },
			]);

			await expect(service.moveTrusted('skill_a', { projectId: null }, undefined)).rejects.toThrow(
				'That name is taken, choose another',
			);
			expect(skills.findLatestNamesInTarget).toHaveBeenCalledWith({ projectId: null }, TX_CTX);
			expect(skills.updateTarget).not.toHaveBeenCalled();
		});

		it('checks the name that a rename in the same request gives the skill', async () => {
			await service.moveTrusted(
				'skill_a',
				{ projectId: null },
				undefined,
				{},
				{ nameAfterMove: 'Fresh name' },
			);

			expect(skills.findLatestSummaries).not.toHaveBeenCalled();
			expect(skills.findLatestNamesInTarget).toHaveBeenCalledWith({ projectId: null }, TX_CTX);
			expect(skills.updateTarget).toHaveBeenCalled();
		});

		it('throws NotFoundError when the checked skill is gone under the lock', async () => {
			await expect(
				service.moveTrusted(
					'skill_gone',
					{ projectId: null },
					undefined,
					{},
					{ checkedSource: { projectId: PROJECT } },
				),
			).rejects.toThrow(NotFoundError);
			expect(skills.updateTarget).not.toHaveBeenCalled();
		});

		it('refuses the move when the skill left the scope that the permission check saw', async () => {
			// Another move put the skill in a project after `assertCanMove` checked the instance.
			skills.findByIds.mockResolvedValue([mock<Skill>({ projectId: 'p2' })]);

			await expect(
				service.moveTrusted(
					'skill_a',
					{ projectId: PROJECT },
					'agent-1',
					{},
					{ checkedSource: { projectId: null } },
				),
			).rejects.toThrow('The skill was moved somewhere else.');
			expect(skills.findByIds).toHaveBeenCalledWith(['skill_a'], TX_CTX);
			expect(skills.updateTarget).not.toHaveBeenCalled();
		});

		it('moves the skill when it is still in the scope that the permission check saw', async () => {
			skills.findByIds.mockResolvedValue([mock<Skill>({ projectId: null })]);

			await service.moveTrusted(
				'skill_a',
				{ projectId: 'p1' },
				undefined,
				{},
				{ checkedSource: { projectId: null } },
			);

			expect(skills.updateTarget).toHaveBeenCalled();
		});
	});

	describe('delete', () => {
		/** Support bot in PROJECT drafts skill_a. An agent in another project publishes it. */
		async function givenUsers() {
			await usage.seed({
				agents: [
					{ key: 'agent-1', name: 'Support bot', project: PROJECT },
					{ key: 'agent-9', name: 'Hidden bot', project: 'project-9' },
				],
				skills: [{ key: 'skill_a', versions: ['Brand voice'] }],
				drafts: [{ agent: 'agent-1', skill: 'skill_a' }],
				publishes: [{ agent: 'agent-9', pins: [{ skill: 'skill_a', version: 1 }] }],
			});
		}

		beforeEach(() => {
			vi.spyOn(access, 'requireAccess').mockResolvedValue(skillRow('skill_a'));
			skills.findByIds.mockResolvedValue([skillRow('skill_a')]);
		});

		it('reads the usage under the edit lock and deletes a skill nobody uses', async () => {
			projectScope.getProjectIds.mockResolvedValue(null);
			const findUsage = vi.spyOn(skillUsage, 'findUsage');

			await service.delete(user, 'skill_a');

			expect(skills.lockForEdit).toHaveBeenCalledWith(['skill_a'], TX_CTX);
			expect(findUsage).toHaveBeenCalledWith('skill_a', 'all', TX_CTX);
			expect(skills.lockForEdit.mock.invocationCallOrder[0]).toBeLessThan(
				findUsage.mock.invocationCallOrder[0],
			);
			expect(skills.deleteSkill).toHaveBeenCalledWith('skill_a', TX_CTX);
		});

		it('uses the transaction for every read after a deletion was authorized', async () => {
			skills.findLatestSaved.mockResolvedValue(
				new Map([['skill_a', versionRow(skillRow('skill_a'), 1)]]),
			);
			const checked = (await service.findLatest(['skill_a'])).get('skill_a')!;
			skills.findLatestSaved.mockClear();
			await service.deleteChecked(checked, TX_CTX);
			expect(access.requireAccess).not.toHaveBeenCalled();
			expect(skills.findLatestSaved).toHaveBeenCalledWith(['skill_a'], TX_CTX);
			expect(skills.findByIds).toHaveBeenCalledWith(['skill_a'], TX_CTX);
			expect(links.isLinked).toHaveBeenCalledWith('skill_a', TX_CTX);
			expect(skills.deleteSkill).toHaveBeenCalledWith('skill_a', TX_CTX);
		});

		it('refuses while agents use the skill, and names only the agents the user may read', async () => {
			await givenUsers();
			projectScope.getProjectIds.mockResolvedValue([PROJECT]);
			skills.findLatestSaved.mockResolvedValue(
				new Map([['skill_a', versionRow(skillRow('skill_a'), 2)]]),
			);

			await expectError(
				service.delete(user, 'skill_a'),
				ConflictError,
				'Skill "Brand voice" is used by Support bot (draft), 1 agent in other projects and cannot be deleted.',
			);
			expect(projectScope.getProjectIds).toHaveBeenCalledWith(user, ['agent:read']);
			expect(skills.deleteSkill).not.toHaveBeenCalled();
		});

		it('names the skill by its id when it has no saved version', async () => {
			await givenUsers();
			projectScope.getProjectIds.mockResolvedValue(null);

			await expectError(
				service.delete(user, 'skill_a'),
				ConflictError,
				'Skill "skill_a" is used by Support bot (draft), Hidden bot (published v1) and cannot be deleted.',
			);
		});

		it('throws NotFoundError for a skill that is gone under the lock', async () => {
			skills.findByIds.mockResolvedValue([]);

			await expect(service.delete(user, 'skill_gone')).rejects.toThrow(NotFoundError);
		});
	});

	describe('read models', () => {
		const date = new Date('2026-01-01T00:00:00.000Z');
		const listed = (
			id: string,
			target: Partial<Pick<Skill, 'projectId'>>,
			createdById: string | null = null,
		) =>
			Object.assign(skillRow(id, target), {
				createdById,
				source: 'ui',
				availableToAssistant: false,
				createdAt: date,
				updatedAt: date,
			});
		const summary = (name: string) => ({ name, description: `${name} description`, version: 1 });

		beforeEach(() => {
			projectScope.getProjectIds.mockResolvedValue(null);
			skills.findProjects.mockResolvedValue(new Map());
		});

		it('lists each skill with its project and creator, and leaves out one without a version', async () => {
			skills.findVisiblePage.mockResolvedValue({
				count: 4,
				skills: [
					listed('skill_project', { projectId: PROJECT }, 'user-1'),
					listed('skill_lost_project', { projectId: 'project-gone' }),
					listed('skill_instance', {}),
					listed('skill_unsaved', {}),
				],
			});
			await usage.seed({
				agents: [
					{ key: 'agent-1', name: 'Support bot', project: PROJECT },
					{ key: 'agent-2', name: 'Sales bot', project: PROJECT },
				],
				skills: [],
				drafts: [
					{ agent: 'agent-1', skill: 'skill_project' },
					{ agent: 'agent-2', skill: 'skill_project' },
				],
			});
			skills.findLatestSummaries.mockResolvedValue(
				new Map([
					['skill_project', summary('Project')],
					['skill_lost_project', summary('Lost project')],
					['skill_instance', summary('Instance')],
				]),
			);
			skills.findProjects.mockResolvedValue(
				new Map([
					[
						PROJECT,
						{ name: 'Marketing', type: 'team' as const, icon: { type: 'emoji', value: '🚀' } },
					],
				]),
			);
			users.findManyByIds.mockResolvedValue([
				Object.assign(new Person(), {
					id: 'user-1',
					email: null,
					firstName: null,
					lastName: null,
				}) as unknown as User,
			]);

			const { count, data } = await service.list(user, {} as ListSkillsQueryDto);

			expect(count).toBe(4);
			expect(users.findManyByIds).toHaveBeenCalledWith(['user-1']);
			expect(skills.findProjects).toHaveBeenCalledWith([PROJECT, 'project-gone']);
			expect(
				data.map(
					({
						id,
						scope,
						projectId,
						projectName,
						projectType,
						projectIcon,
						createdBy,
						usedByAgents,
					}) => ({
						id,
						scope,
						projectId,
						projectName,
						projectType,
						projectIcon,
						createdBy,
						usedByAgents,
					}),
				),
			).toEqual([
				{
					id: 'skill_project',
					scope: 'project',
					projectId: PROJECT,
					projectName: 'Marketing',
					projectType: 'team',
					projectIcon: { type: 'emoji', value: '🚀' },
					createdBy: { id: 'user-1', email: null, firstName: null, lastName: null },
					usedByAgents: 2,
				},
				{
					id: 'skill_lost_project',
					scope: 'project',
					projectId: 'project-gone',
					projectName: null,
					projectType: null,
					projectIcon: null,
					createdBy: null,
					usedByAgents: 0,
				},
				{
					id: 'skill_instance',
					scope: 'instance',
					projectId: null,
					projectName: null,
					projectType: null,
					projectIcon: null,
					createdBy: null,
					usedByAgents: 0,
				},
			]);
		});

		it('get throws NotFoundError for a skill without a saved version', async () => {
			vi.spyOn(access, 'requireAccess').mockResolvedValue(listed('skill_a', {}));
			skills.findLatestSummaries.mockResolvedValue(new Map([['skill_a', summary('A')]]));

			await expect(service.get(user, 'skill_a')).rejects.toThrow(NotFoundError);
		});

		it('create throws NotFoundError when the new skill is gone before the read', async () => {
			vi.spyOn(access, 'resolveCreateTarget').mockResolvedValue({
				projectId: PROJECT,
			});

			await expect(
				service.create(user, {
					scope: 'project',
					projectId: PROJECT,
					skill: { name: 'Brand voice', description: 'Write in our voice', instructions: 'Hi.' },
				}),
			).rejects.toThrow(NotFoundError);
			expect(telemetry.created).toHaveBeenCalled();
		});

		it('create checks the workflow mentions before it writes', async () => {
			vi.spyOn(access, 'resolveCreateTarget').mockResolvedValue({ projectId: PROJECT });
			const checkMentions = vi
				.spyOn(access, 'assertCanReadMentionedWorkflows')
				.mockRejectedValue(new UserError('No access'));
			const createTrusted = vi.spyOn(service, 'createTrusted');
			const skill = {
				name: 'Brand voice',
				description: 'Write in our voice',
				instructions: 'Use [A](n8n://workflow/a).',
			};

			await expect(
				service.create(user, { scope: 'project', projectId: PROJECT, skill }),
			).rejects.toThrow('No access');

			expect(checkMentions).toHaveBeenCalledWith(user, skill);
			expect(createTrusted).not.toHaveBeenCalled();
		});
	});

	describe('update', () => {
		it('reports a new version under the skill it read when only the availability changes', async () => {
			const skill = skillRow('skill_a', { projectId: PROJECT });
			vi.spyOn(access, 'requireAccess').mockResolvedValue(skill);
			projectScope.getProjectIds.mockResolvedValue(null);
			const setAvailability = vi
				.spyOn(service, 'setAssistantAvailability')
				.mockResolvedValue(undefined);
			const content = toAgentSkill(versionRow(skill, 2));
			vi.spyOn(service, 'saveTrusted').mockResolvedValue({
				created: true,
				versionId: 'skill_a-v2',
				version: 2,
				skill: content,
				followingAgentIds: [],
			});

			await service.update(user, 'skill_a', {
				availableToAssistant: true,
				instructions: 'New.',
				baseSkillHash: getSkillHash(content),
			});

			expect(setAvailability).toHaveBeenCalledWith('skill_a', true, skill, TX_CTX);
			expect(telemetry.updated).toHaveBeenCalledWith('user-1', skill, 'ui', 2, false);
		});

		it('checks the workflow mentions against the latest version before it saves', async () => {
			const skill = skillRow('skill_a', { projectId: PROJECT });
			const latest = versionRow(skill, 2, { instructions: 'Use [A](n8n://workflow/a).' });
			skills.findLatestSaved.mockResolvedValue(new Map([['skill_a', latest]]));
			vi.spyOn(access, 'requireAccess').mockResolvedValue(skill);
			const checkMentions = vi
				.spyOn(access, 'assertCanReadMentionedWorkflows')
				.mockRejectedValue(new UserError('No access'));
			const save = vi.spyOn(service, 'saveTrusted');

			await expect(
				service.update(user, 'skill_a', {
					instructions: 'Use [A](n8n://workflow/a) and [B](n8n://workflow/b).',
					baseSkillHash: getSkillHash(toAgentSkill(latest)),
				}),
			).rejects.toThrow('No access');

			expect(checkMentions).toHaveBeenCalledWith(
				user,
				{
					instructions: 'Use [A](n8n://workflow/a) and [B](n8n://workflow/b).',
					references: undefined,
				},
				toAgentSkill(latest),
			);
			expect(save).not.toHaveBeenCalled();
		});

		it('refuses a stale base with the conflict before the mention check and the save', async () => {
			const skill = skillRow('skill_a', { projectId: PROJECT });
			skills.findLatestSaved.mockResolvedValue(new Map([['skill_a', versionRow(skill, 2)]]));
			vi.spyOn(access, 'requireAccess').mockResolvedValue(skill);
			const checkMentions = vi.spyOn(access, 'assertCanReadMentionedWorkflows');
			const save = vi.spyOn(service, 'saveTrusted');

			await expect(
				service.update(user, 'skill_a', {
					instructions: 'Use [B](n8n://workflow/b).',
					baseSkillHash: 'stale',
				}),
			).rejects.toThrow(ConflictError);

			expect(checkMentions).not.toHaveBeenCalled();
			expect(save).not.toHaveBeenCalled();
		});

		it('does not check workflow mentions when the content stays the same', async () => {
			const skill = skillRow('skill_a', { projectId: PROJECT });
			vi.spyOn(access, 'requireAccess').mockResolvedValue(skill);
			const checkMentions = vi.spyOn(access, 'assertCanReadMentionedWorkflows');
			vi.spyOn(service, 'saveTrusted').mockResolvedValue({
				created: false,
				versionId: 'skill_a-v2',
				version: 2,
				skill: toAgentSkill(versionRow(skill, 2)),
				followingAgentIds: [],
			});

			await service.update(user, 'skill_a', { name: 'New name', baseSkillHash: 'hash' });

			expect(checkMentions).not.toHaveBeenCalled();
		});
	});

	describe('workflows only in project skills', () => {
		const withMention = 'Run [Report](n8n://workflow/wf1).';
		const instanceMessage =
			'Workflows can be added only to project scoped skills. Remove the workflows from this skill, or save it in a project.';

		function givenStored(projectId: string | null, instructions: string) {
			const skill = skillRow('skill_a', { projectId });
			const latest = versionRow(skill, 2, { instructions });
			skills.findByIds.mockResolvedValue([skill]);
			skills.findLatestSaved.mockResolvedValue(new Map([['skill_a', latest]]));
			skills.nextVersionNumber.mockResolvedValue(3);
			skills.insertSavedVersion.mockResolvedValue('new-version-id');
			return getSkillHash(toAgentSkill(latest));
		}

		beforeEach(() => workflowsInSkillsGate.isEnabled.mockResolvedValue(true));

		it('createTrusted refuses a workflow mention in an instance skill', async () => {
			await expectError(
				service.createTrusted({
					target: { projectId: null },
					skill: { name: 'n', description: 'd', instructions: withMention },
					source: 'ui',
					createdById: user.id,
				}),
				UserError,
				instanceMessage,
			);
			expect(skills.createSkill).not.toHaveBeenCalled();
		});

		it('createTrusted keeps a workflow mention in a project skill', async () => {
			await service.createTrusted({
				target: { projectId: PROJECT },
				skill: { name: 'n', description: 'd', instructions: withMention },
				source: 'ui',
				createdById: user.id,
			});

			expect(skills.createSkill).toHaveBeenCalled();
		});

		it('createTrusted keeps a workflow mention in an instance skill while the flag is off', async () => {
			workflowsInSkillsGate.isEnabled.mockResolvedValue(false);

			await service.createTrusted({
				target: { projectId: null },
				skill: { name: 'n', description: 'd', instructions: withMention },
				source: 'ui',
				createdById: user.id,
			});

			expect(skills.createSkill).toHaveBeenCalled();
		});

		it('saveTrusted refuses new content with a workflow mention in an instance skill', async () => {
			const baseSkillHash = givenStored(null, 'Use short sentences.');

			await expectError(
				service.saveTrusted('skill_a', { baseSkillHash, instructions: withMention }, user.id),
				UserError,
				instanceMessage,
			);
			expect(skills.insertSavedVersion).not.toHaveBeenCalled();
		});

		it('saveTrusted refuses a workflow mention in a reference file of an instance skill', async () => {
			const baseSkillHash = givenStored(null, 'Use short sentences.');

			await expectError(
				service.saveTrusted(
					'skill_a',
					{ baseSkillHash, references: [{ path: 'references/a.md', content: withMention }] },
					user.id,
				),
				UserError,
				instanceMessage,
			);
		});

		it('saveTrusted keeps a workflow mention in a project skill', async () => {
			const baseSkillHash = givenStored(PROJECT, 'Use short sentences.');

			const result = await service.saveTrusted(
				'skill_a',
				{ baseSkillHash, instructions: withMention },
				user.id,
			);

			expect(result.created).toBe(true);
		});

		it.each([
			[null, 'Remove the workflows from this skill to make it global.'],
			['p2', 'Remove the workflows from this skill to move it to another project.'],
		])(
			'moveTrusted refuses with a conflict to move a project skill with workflows to %s',
			async (targetProjectId, message) => {
				givenStored('p1', withMention);

				await expectError(
					service.moveTrusted('skill_a', { projectId: targetProjectId }, undefined),
					ConflictError,
					message,
				);
				expect(skills.updateTarget).not.toHaveBeenCalled();
			},
		);

		it('moveTrusted moves a skill when the target project owns every mentioned workflow', async () => {
			givenStored('p1', withMention);
			sharedWorkflows.isOwnerOfAllWorkflows.mockResolvedValue(true);

			await service.moveTrusted('skill_a', { projectId: 'p2' }, undefined);

			expect(sharedWorkflows.isOwnerOfAllWorkflows).toHaveBeenCalledWith('p2', ['wf1'], TX_CTX);
			expect(skills.updateTarget).toHaveBeenCalledWith('skill_a', { projectId: 'p2' }, TX_CTX);
		});

		it('moveTrusted refuses a move when the target project does not own every mentioned workflow', async () => {
			givenStored('p1', 'Use short sentences.');
			sharedWorkflows.isOwnerOfAllWorkflows.mockResolvedValue(false);

			await expectError(
				service.moveTrusted(
					'skill_a',
					{ projectId: 'p2' },
					undefined,
					{},
					{
						contentAfterMove: { instructions: `${withMention} Then [Other](n8n://workflow/wf2).` },
					},
				),
				ConflictError,
				'Remove the workflows from this skill to move it to another project.',
			);
			expect(sharedWorkflows.isOwnerOfAllWorkflows).toHaveBeenCalledWith(
				'p2',
				['wf1', 'wf2'],
				TX_CTX,
			);
			expect(skills.updateTarget).not.toHaveBeenCalled();
		});

		it('moveTrusted checks the content that the same request saves', async () => {
			givenStored('p1', withMention);

			await service.moveTrusted(
				'skill_a',
				{ projectId: null },
				undefined,
				{},
				{ contentAfterMove: { instructions: 'Use short sentences.' } },
			);

			expect(skills.updateTarget).toHaveBeenCalledWith('skill_a', { projectId: null }, TX_CTX);
		});

		it('moveTrusted refuses a move when the same request adds a workflow', async () => {
			givenStored('p1', 'Use short sentences.');

			await expectError(
				service.moveTrusted(
					'skill_a',
					{ projectId: null },
					undefined,
					{},
					{ contentAfterMove: { references: [{ path: 'references/a.md', content: withMention }] } },
				),
				ConflictError,
				'Remove the workflows from this skill to make it global.',
			);
		});

		it('moveTrusted lets an instance skill move into a project with new workflow mentions', async () => {
			givenStored(null, 'Use short sentences.');

			await service.moveTrusted(
				'skill_a',
				{ projectId: 'p1' },
				undefined,
				{},
				{
					contentAfterMove: { instructions: withMention },
				},
			);

			expect(skills.updateTarget).toHaveBeenCalledWith('skill_a', { projectId: 'p1' }, TX_CTX);
		});

		it('moveTrusted lets a project skill with workflows move while the flag is off', async () => {
			workflowsInSkillsGate.isEnabled.mockResolvedValue(false);
			givenStored('p1', withMention);

			await service.moveTrusted('skill_a', { projectId: null }, undefined);

			expect(skills.updateTarget).toHaveBeenCalled();
		});

		it('update passes the content of the save to the move', async () => {
			const skill = skillRow('skill_a', { projectId: PROJECT });
			vi.spyOn(access, 'requireAccess').mockResolvedValue(skill);
			vi.spyOn(access, 'resolveCreateTarget').mockResolvedValue({ projectId: null });
			vi.spyOn(access, 'assertCanMove').mockResolvedValue({ projectId: PROJECT });
			projectScope.getProjectIds.mockResolvedValue(null);
			const move = vi.spyOn(service, 'moveTrusted').mockResolvedValue(undefined);
			const content = toAgentSkill(versionRow(skill, 2));
			vi.spyOn(service, 'saveTrusted').mockResolvedValue({
				created: false,
				versionId: 'skill_a-v2',
				version: 2,
				skill: content,
				followingAgentIds: [],
			});

			await service.update(user, 'skill_a', {
				scope: 'instance',
				instructions: 'Plain.',
				baseSkillHash: getSkillHash(content),
			});

			expect(move).toHaveBeenCalledWith(
				'skill_a',
				{ projectId: null },
				undefined,
				TX_CTX,
				expect.objectContaining({
					contentAfterMove: { instructions: 'Plain.', references: undefined },
				}),
			);
		});
	});

	describe('update by a caller that reads no binary content', () => {
		const skill = skillRow('skill_a', { projectId: PROJECT });
		const stored = versionRow(skill, 2, {}, [
			{ path: 'assets/logo.png', content: 'AP8=', isBinary: true },
			{ path: 'assets/old.png', content: 'AP4=', isBinary: true },
			{ path: 'references/tone.md', content: 'Warm.' },
		]);
		let saveTrusted: ReturnType<typeof vi.spyOn>;

		beforeEach(() => {
			vi.spyOn(access, 'requireAccess').mockResolvedValue(skill);
			skills.findLatestSaved.mockResolvedValue(new Map([['skill_a', stored]]));
			saveTrusted = vi.spyOn(service, 'saveTrusted').mockResolvedValue({
				created: true,
				versionId: 'skill_a-v3',
				version: 3,
				skill: toAgentSkill(stored),
				followingAgentIds: [],
			});
		});

		it('keeps the binary files that the new references do not name', async () => {
			await service.update(
				user,
				'skill_a',
				{
					baseSkillHash: 'hash-2',
					references: [
						{ path: 'references/new.md', content: 'New.' },
						{ path: 'assets/old.png', content: 'Now text.' },
					],
				},
				'mcp',
				{ keepUnnamedBinaryFiles: true },
			);

			expect(saveTrusted.mock.calls[0][1]).toEqual({
				baseSkillHash: 'hash-2',
				references: [
					{ path: 'assets/logo.png', content: 'AP8=', isBinary: true },
					{ path: 'assets/old.png', content: 'Now text.' },
					{ path: 'references/new.md', content: 'New.' },
				],
			});
		});

		it('keeps the stored bytes of a binary file that the update names with empty content', async () => {
			await service.update(
				user,
				'skill_a',
				{
					baseSkillHash: 'hash-2',
					references: [{ path: 'assets/logo.png', content: '', isBinary: true }],
				},
				'mcp',
				{ keepUnnamedBinaryFiles: true },
			);

			expect(saveTrusted.mock.calls[0][1]).toEqual({
				baseSkillHash: 'hash-2',
				references: [
					{ path: 'assets/logo.png', content: 'AP8=', isBinary: true },
					{ path: 'assets/old.png', content: 'AP4=', isBinary: true },
				],
			});
		});

		it('reads no stored files when the update has no references', async () => {
			await service.update(
				user,
				'skill_a',
				{ baseSkillHash: 'hash-2', instructions: 'New.' },
				'mcp',
				{ keepUnnamedBinaryFiles: true },
			);

			expect(skills.findLatestSaved).not.toHaveBeenCalled();
			expect(saveTrusted.mock.calls[0][1]).toEqual({
				baseSkillHash: 'hash-2',
				instructions: 'New.',
			});
		});

		it.each([
			{
				limit: 'file count',
				references: Array.from({ length: AGENT_SKILL_REFERENCE_MAX_COUNT }, (_, i) => ({
					path: `guide-${i}.md`,
					content: 'Guide',
				})),
			},
			{
				limit: 'total size',
				references: ['a.md', 'b.md'].map((path) => ({
					path,
					content: 'x'.repeat(AGENT_SKILL_REFERENCES_TOTAL_MAX_LENGTH / 2),
				})),
			},
		])(
			'refuses a valid update if the preserved binaries put it over the $limit limit',
			async ({ references }) => {
				const update = SaveSkillDto.parse({
					baseSkillHash: getSkillHash(toAgentSkill(stored)),
					references,
				});
				await expect(
					service.update(user, 'skill_a', update, 'mcp', { keepUnnamedBinaryFiles: true }),
				).rejects.toThrow('Invalid skill files:');
				expect(saveTrusted).not.toHaveBeenCalled();
			},
		);

		it('replaces every file for the skill editor, which sends the binary files', async () => {
			await service.update(user, 'skill_a', { baseSkillHash: 'hash-2', references: [] });

			expect(saveTrusted.mock.calls[0][1]).toEqual({ baseSkillHash: 'hash-2', references: [] });
		});
	});

	describe('setAssistantAvailability', () => {
		it('throws NotFoundError for a skill that is gone under the lock', async () => {
			await expect(
				service.setAssistantAvailability('skill_gone', true, { projectId: PROJECT }),
			).rejects.toThrow(NotFoundError);
			expect(skills.setAssistantAvailability).not.toHaveBeenCalled();
		});

		it('refuses when the scope changed after the check', async () => {
			skills.findByIds.mockResolvedValue([skillRow('skill_a', { projectId: 'project-2' })]);

			await expect(
				service.setAssistantAvailability('skill_a', true, { projectId: PROJECT }),
			).rejects.toThrow(ConflictError);
			expect(skills.setAssistantAvailability).not.toHaveBeenCalled();
		});
	});

	describe('MCP reads', () => {
		const instanceSkill = versionRow(skillRow('skill-1'), 2, {}, [
			{ path: 'references/style.md', content: 'Be brief.' },
		]);
		const projectSkill = versionRow(skillRow('skill-2', { projectId: 'project-1' }), 1);
		const rows = [instanceSkill, projectSkill];

		beforeEach(() => {
			for (const row of rows) row.skill.availableToMCP = true;
			skills.findLatestSaved.mockImplementation(
				async (ids) =>
					new Map(
						rows.filter((row) => ids.includes(row.skill.id)).map((row) => [row.skill.id, row]),
					),
			);
			skills.findLatestVersionIds.mockImplementation(
				async (ids) =>
					new Map(
						rows
							.filter((row) => ids.includes(row.skill.id))
							.map((row) => [row.skill.id, row.version.id]),
					),
			);
			skills.findVersionsByIds.mockImplementation(
				async (ids) =>
					new Map(
						rows.filter((row) => ids.includes(row.version.id)).map((row) => [row.version.id, row]),
					),
			);
			skills.findByIds.mockImplementation(async (ids) =>
				rows.filter((row) => ids.includes(row.skill.id)).map((row) => row.skill),
			);
			projectScope.hasScopes.mockResolvedValue(true);
		});

		const mcpContent = (row: typeof instanceSkill) => ({
			id: row.skill.id,
			projectId: row.skill.projectId,
			versionId: row.version.id,
			skill: toAgentSkill(row),
		});

		it('lists one page of the project and instance skills that the user can list and that are available to MCP', async () => {
			projectScope.getProjectIds.mockResolvedValue(['project-1']);
			skills.findVisiblePage.mockResolvedValue({
				skills: [instanceSkill.skill, projectSkill.skill],
				count: 7,
			});

			const result = await service.listForMcp(user, 100, 50);

			expect(skills.findVisiblePage).toHaveBeenCalledWith(
				{ projectIds: ['project-1'] },
				{ skip: 100, take: 50, availableToMCP: true },
			);
			expect(result).toEqual({
				count: 7,
				skills: [instanceSkill, projectSkill].map((row) => ({
					id: row.skill.id,
					versionId: row.version.id,
					content: mcpContent(row),
				})),
			});
		});

		it('reads no content for a version that the caller knows', async () => {
			projectScope.getProjectIds.mockResolvedValue(['project-1']);
			skills.findVisiblePage.mockResolvedValue({
				skills: [instanceSkill.skill, projectSkill.skill],
				count: 2,
			});

			const result = await service.listForMcp(
				user,
				0,
				100,
				(versionId) => versionId === instanceSkill.version.id,
			);

			expect(skills.findVersionsByIds).toHaveBeenCalledWith([projectSkill.version.id]);
			expect(skills.findLatestSaved).not.toHaveBeenCalled();
			expect(result.skills).toEqual([
				{ id: 'skill-1', versionId: instanceSkill.version.id },
				{ id: 'skill-2', versionId: projectSkill.version.id, content: mcpContent(projectSkill) },
			]);
		});

		describe('one file', () => {
			const file = { path: 'references/style.md', content: 'Be brief.' };

			beforeEach(() => {
				skills.findLatestFile.mockImplementation(async (skillId, path) =>
					skillId === 'skill-1' && path === file.path
						? {
								name: instanceSkill.version.name,
								file: mock<SkillFile>({ ...file, isBinary: false }),
							}
						: null,
				);
			});

			it('reads one file of the latest version without the other files', async () => {
				expect(await service.readFileForMcp(user, 'skill-1', file.path)).toEqual({
					id: 'skill-1',
					projectId: null,
					name: instanceSkill.version.name,
					file,
				});
				expect(skills.findLatestSaved).not.toHaveBeenCalled();
				expect(skills.findVersionsByIds).not.toHaveBeenCalled();
			});

			it('marks a binary file', async () => {
				skills.findLatestFile.mockResolvedValue({
					name: 'Logo',
					file: mock<SkillFile>({ path: 'assets/logo.png', content: 'AP8=', isBinary: true }),
				});

				expect((await service.readFileForMcp(user, 'skill-1', 'assets/logo.png'))?.file).toEqual({
					path: 'assets/logo.png',
					content: 'AP8=',
					isBinary: true,
				});
			});

			it('does not read a file of a skill the user cannot read', async () => {
				projectScope.hasScopes.mockResolvedValue(false);

				expect(await service.readFileForMcp(user, 'skill-2', file.path)).toBeNull();
				expect(skills.findLatestFile).not.toHaveBeenCalled();
			});

			it('does not read a file of a skill that is not available to MCP', async () => {
				instanceSkill.skill.availableToMCP = false;

				expect(await service.readFileForMcp(user, 'skill-1', file.path)).toBeNull();
				expect(skills.findLatestFile).not.toHaveBeenCalled();
			});

			it('does not read a missing file', async () => {
				expect(await service.readFileForMcp(user, 'skill-1', 'references/none.md')).toBeNull();
			});
		});

		it('lists the skills of every project for a user with a global scope', async () => {
			projectScope.getProjectIds.mockResolvedValue(null);
			skills.findVisiblePage.mockResolvedValue({ skills: [], count: 0 });

			await service.listForMcp(user, 0, 100);

			expect(skills.findVisiblePage).toHaveBeenCalledWith(
				{ projectIds: 'all' },
				{ skip: 0, take: 100, availableToMCP: true },
			);
		});

		it('reads the latest version of a readable skill', async () => {
			expect(await service.readForMcp(user, 'skill-2')).toEqual({
				id: 'skill-2',
				projectId: 'project-1',
				versionId: projectSkill.version.id,
				skill: toAgentSkill(projectSkill),
			});
		});

		it('does not read a skill the user cannot read', async () => {
			projectScope.hasScopes.mockResolvedValue(false);

			expect(await service.readForMcp(user, 'skill-2')).toBeNull();
		});

		it('does not read a skill that is not available to MCP', async () => {
			projectSkill.skill.availableToMCP = false;

			expect(await service.readForMcp(user, 'skill-2')).toBeNull();
		});

		it('does not read a missing skill', async () => {
			expect(await service.readForMcp(user, 'missing')).toBeNull();
		});

		describe('a skill that mentions a workflow', () => {
			const mentioning = 'Run [Report](n8n://workflow/wf-1).';

			function useSkill(
				instructions: string,
				files: Array<{ path: string; content: string }> = [],
			) {
				const row = versionRow(
					skillRow('skill-4', { projectId: 'project-1' }),
					1,
					{ instructions },
					files,
				);
				row.skill.availableToMCP = true;
				projectScope.getProjectIds.mockResolvedValue(['project-1']);
				skills.findLatestSaved.mockResolvedValue(new Map([['skill-4', row]]));
				skills.findLatestVersionIds.mockResolvedValue(new Map([['skill-4', row.version.id]]));
				skills.findVersionsByIds.mockResolvedValue(new Map([[row.version.id, row]]));
				skills.findVisiblePage.mockResolvedValue({ skills: [row.skill], count: 1 });
			}

			it('adds the workflow hint to the instructions when the flag is on', async () => {
				workflowsInSkillsGate.isEnabled.mockResolvedValue(true);
				useSkill(mentioning);
				const expected = `${mentioning}\n\n${SKILL_WORKFLOW_MENTION_HINT}`;

				expect((await service.readForMcp(user, 'skill-4'))?.skill.instructions).toBe(expected);
				expect((await service.listForMcp(user, 0, 50)).skills[0].content?.skill.instructions).toBe(
					expected,
				);
			});

			it('keeps the instructions when the flag is off', async () => {
				workflowsInSkillsGate.isEnabled.mockResolvedValue(false);
				useSkill(mentioning);

				expect((await service.readForMcp(user, 'skill-4'))?.skill.instructions).toBe(mentioning);
				expect((await service.listForMcp(user, 0, 50)).skills[0].content?.skill.instructions).toBe(
					mentioning,
				);
			});

			it('adds the workflow hint to the instructions when only a reference mentions a workflow', async () => {
				workflowsInSkillsGate.isEnabled.mockResolvedValue(true);
				useSkill('Be brief.', [{ path: 'references/run.md', content: mentioning }]);

				const skill = (await service.listForMcp(user, 0, 50)).skills[0].content?.skill;

				expect(skill?.instructions).toBe(`Be brief.\n\n${SKILL_WORKFLOW_MENTION_HINT}`);
				expect(skill?.references).toEqual([{ path: 'references/run.md', content: mentioning }]);
			});
		});

		describe('the origin of a synced skill', () => {
			const syncedFrom = (credentialId: string | null) => ({
				sourceId: 'source-1',
				type: 'github' as const,
				locator: {},
				projectId: 'project-1',
				credentialId,
				remoteRef: {},
			});

			it('has no origin for a skill that Skill Sync did not import', async () => {
				const result = await service.readForMcp(user, 'skill-2');

				expect(links.findSyncedFrom).toHaveBeenCalledWith('skill-2');
				expect(result).not.toHaveProperty('origin');
			});

			it('reports a source read without a credential as public', async () => {
				links.findSyncedFrom.mockResolvedValue(syncedFrom(null));

				expect(await service.readForMcp(user, 'skill-2')).toEqual({
					id: 'skill-2',
					projectId: 'project-1',
					versionId: projectSkill.version.id,
					skill: toAgentSkill(projectSkill),
					origin: { provider: 'github', access: 'public' },
				});
			});

			it('reports a source read with a credential as credential', async () => {
				links.findSyncedFrom.mockResolvedValue(syncedFrom('credential-1'));

				expect(await service.readForMcp(user, 'skill-2')).toMatchObject({
					origin: { provider: 'github', access: 'credential' },
				});
			});

			it('still reads the skill when the source lookup fails', async () => {
				links.findSyncedFrom.mockRejectedValue(new Error('connection lost'));

				const result = await service.readForMcp(user, 'skill-2');

				expect(result).toEqual({
					id: 'skill-2',
					projectId: 'project-1',
					versionId: projectSkill.version.id,
					skill: toAgentSkill(projectSkill),
				});
				expect(logger.warn).toHaveBeenCalledWith('Could not find the source of a synced skill', {
					skillId: 'skill-2',
					error: 'connection lost',
				});
			});

			it('does not look up the source of a skill it does not read', async () => {
				expect(await service.readForMcp(user, 'skill-3')).toBeNull();
				expect(links.findSyncedFrom).not.toHaveBeenCalled();
			});
		});
	});

	describe('telemetry', () => {
		it('trackCreated passes its arguments to SkillsTelemetry.created in order', async () => {
			const refs = [{ id: 'skill_a', projectId: PROJECT }, 'skill_b'];

			await service.trackCreated(mock<User>({ id: 'user-1' }), refs, 'agent', 'upload');

			expect(telemetry.created).toHaveBeenCalledWith('user-1', refs, 'agent', 'upload', undefined);
		});

		it('trackUpdated passes its arguments to SkillsTelemetry.updated in order', async () => {
			const ref = { id: 'skill_a', projectId: PROJECT };

			await service.trackUpdated('user-1', ref, 'agent', 4, true);

			expect(telemetry.updated).toHaveBeenCalledWith('user-1', ref, 'agent', 4, true);
		});
	});
});

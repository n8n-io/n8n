import type { AgentDefinitionService } from '@/modules/agents/agent-definition.service';
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- async mock stubs and unbound-method references are acceptable test idioms */
import type { AgentJsonSkillConfig, AgentSkill } from '@n8n/api-types';
import type { EventService, ProjectScopeService } from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import { GLOBAL_MEMBER_ROLE, type TransactionRunner, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { ConflictError, ForbiddenError, NotFoundError, UserError } from '@n8n/errors';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { AgentModificationTelemetryService } from '../agent-modification-telemetry.service';
import { AgentRuntimeCacheService } from '../agent-runtime-cache.service';
import { AgentSaveCompletionService } from '../agent-save-completion.service';
import { AgentSkillsService } from '../agent-skills.service';
import type { AgentSkillVersionTelemetryService } from '../agent-skill-version-telemetry.service';
import type { AgentUpdateBroadcaster } from '../agent-update-broadcaster';
import type { ProjectAgent } from '../entities/agent.entity';
import { composeJsonConfig } from '../json-config/agent-config-composition';
import type { AgentRepository } from '../repositories/agent.repository';
import {
	SkillAccessService,
	type SkillSaveResult,
	type SkillService,
} from '@n8n/backend-module-skills';
import { getAgentConfigHash, getAgentSkillHash } from '../utils/agent-config-hash';
import {
	type AgentFixtureOverrides,
	type FakeAgentSkillRefsService,
	createAgentSkillRefsService,
} from './test-utils/stored-agent-config';

const agentId = 'agent-1';
const projectId = 'project-1';
const user = { id: 'user-1' } as never;
const context = { user, modifiedBy: 'user' as const, pushRef: 'push-ref-1' };
const versionId = 'v1';
const pinId = '0b2c6f1e-7d3a-4c1b-9f2e-5a6b7c8d9e0f';
const baseConfig = {
	name: 'Test Agent',
	model: 'anthropic/claude-sonnet-5-5',
	instructions: 'Be helpful',
};

const skill: AgentSkill = {
	name: 'Summarize Notes',
	description: 'Summarizes a meeting transcript',
	instructions: 'Extract decisions and action items.',
};

function makeAgent(overrides: AgentFixtureOverrides = {}): ProjectAgent {
	return {
		id: agentId,
		projectId,
		versionId,
		schema: null,
		activeVersionId: null,
		activeVersion: null,
		tools: {},
		updatedAt: new Date(),
		...overrides,
	} as unknown as ProjectAgent;
}

function saveResult(overrides: Partial<SkillSaveResult> = {}): SkillSaveResult {
	return {
		versionId: 'skill-version-2',
		version: 2,
		created: true,
		skill: { ...skill, instructions: 'New instructions.' },
		followingAgentIds: [],
		...overrides,
	};
}

describe('AgentSkillsService', () => {
	let service: AgentSkillsService;
	let agentRepository: Mocked<AgentRepository>;
	let skillService: Mocked<SkillService>;
	let skillAccess: Mocked<SkillAccessService>;
	let skillRefs: FakeAgentSkillRefsService;
	let transactionRunner: Mocked<TransactionRunner>;
	let runtimeCacheService: Mocked<AgentRuntimeCacheService>;
	let modificationTelemetry: Mocked<AgentModificationTelemetryService>;
	let agentUpdateBroadcaster: Mocked<AgentUpdateBroadcaster>;
	let projectScopeService: Mocked<ProjectScopeService>;
	let skillVersionTelemetry: Mocked<AgentSkillVersionTelemetryService>;

	function givenAgent(overrides: AgentFixtureOverrides = {}) {
		const agent = makeAgent(overrides);
		agentRepository.findByIdAndProjectId.mockResolvedValue(agent);
		return agent;
	}

	beforeEach(() => {
		vi.clearAllMocks();
		Container.reset();

		agentRepository = mock<AgentRepository>();
		skillService = mock<SkillService>();
		skillRefs = createAgentSkillRefsService();
		runtimeCacheService = mock<AgentRuntimeCacheService>();
		Container.set(AgentRuntimeCacheService, runtimeCacheService);
		agentRepository.saveDraftFenced.mockResolvedValue(true);
		modificationTelemetry = mock<AgentModificationTelemetryService>();
		agentUpdateBroadcaster = mock<AgentUpdateBroadcaster>();
		transactionRunner = mock<TransactionRunner>();
		transactionRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
		projectScopeService = mock<ProjectScopeService>();
		projectScopeService.hasScopes.mockResolvedValue(true);
		projectScopeService.getProjectIds.mockResolvedValue([projectId]);
		skillAccess = mock<SkillAccessService>();
		// The real rule, on top of the mocked permission checks.
		const realAccess = new SkillAccessService(mock(), projectScopeService, mock(), mock(), mock());
		skillAccess.canCreate.mockImplementation(
			async (...args) => await realAccess.canCreate(...args),
		);
		skillAccess.assertCanCreate.mockImplementation(
			async (...args) => await realAccess.assertCanCreate(...args),
		);
		skillVersionTelemetry = mock<AgentSkillVersionTelemetryService>();
		service = new AgentSkillsService(
			mockLogger(),
			agentRepository,
			new AgentSaveCompletionService(
				mock<EventService>(),
				agentUpdateBroadcaster,
				modificationTelemetry,
				skillVersionTelemetry,
			),
			skillRefs,
			skillService,
			skillAccess,
			transactionRunner,
			projectScopeService,
			mock<AgentDefinitionService>(),
			skillVersionTelemetry,
		);
	});

	describe('createAndAttachSkills', () => {
		beforeEach(() => {
			let next = 0;
			skillRefs.createSkills.mockImplementation(async (_agent, skills) =>
				skills.map(() => `skill_new${++next}`),
			);
		});

		it('creates skills in the agent project and attaches them in one transaction, in input order', async () => {
			skillRefs.bodies.existing = { ...skill, name: 'Existing' };
			const agent = givenAgent({
				schema: { ...baseConfig, skills: [{ type: 'skill', id: 'existing' }] },
			});
			const second = { ...skill, name: 'Second Skill' };

			const result = await service.createAndAttachSkills(
				agentId,
				projectId,
				[skill, second],
				context,
			);

			expect(result.skills.map(({ id, skill: body }) => [id, body.name])).toEqual([
				['skill_new1', 'Summarize Notes'],
				['skill_new2', 'Second Skill'],
			]);
			expect(skillRefs.createSkills).toHaveBeenCalledWith(
				agent,
				[skill, second],
				'user-1',
				'project',
				'agent',
				{},
			);
			expect(projectScopeService.hasScopes).toHaveBeenCalledWith(user, projectId, [
				'projectSkill:create',
			]);
			const refs: AgentJsonSkillConfig[] = [
				{ type: 'skill', id: 'existing' },
				{ type: 'skill', id: 'skill_new1' },
				{ type: 'skill', id: 'skill_new2' },
			];
			expect(skillRefs.replaceDraftRefs).toHaveBeenCalledWith(agent, refs, {});
			expect(transactionRunner.run).toHaveBeenCalledTimes(1);
			expect(agentRepository.saveDraftFenced).toHaveBeenCalledTimes(1);
			expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledTimes(1);
			expect(result.configHash).toBe(getAgentConfigHash(composeJsonConfig(agent, refs)));
		});

		it('reports a skill that a person made in the agent builder, with the method sent', async () => {
			givenAgent({ schema: baseConfig });
			const attribution = {
				navigation_source: 'agent_picker' as const,
				flow_id: 'b23b6134-b7a7-4912-a635-6d38cbbe0ae8',
				add_entry_point: 'agent_picker' as const,
				recommended_skill_id: 'research' as const,
			};
			await service.createAndAttachSkill(
				agentId,
				projectId,
				skill,
				context,
				'project',
				'upload',
				attribution,
			);

			expect(skillService.trackCreated).toHaveBeenCalledWith(
				user,
				['skill_new1'],
				'agent',
				'upload',
				attribution,
			);
		});

		it.each([
			['builder', 'agent'],
			['mcp', 'mcp'],
		] as const)('reports a skill that %s wrote as written with AI', async (modifiedBy, source) => {
			givenAgent({ schema: baseConfig });

			await service.createAndAttachSkills(agentId, projectId, [skill], { user, modifiedBy });

			expect(skillService.trackCreated).toHaveBeenCalledWith(
				user,
				['skill_new1'],
				source,
				'ai',
				undefined,
			);
		});

		it.each([
			['builder', 'agent'],
			['mcp', 'mcp'],
		] as const)('stores a skill that %s wrote with the %s source', async (modifiedBy, source) => {
			givenAgent({ schema: baseConfig });

			await service.createAndAttachSkills(agentId, projectId, [skill], { user, modifiedBy });

			expect(skillRefs.createSkills).toHaveBeenCalledWith(
				expect.anything(),
				[skill],
				'user-1',
				'project',
				source,
				{},
			);
		});

		it('drops allowed tools from the stored skill', async () => {
			givenAgent({ schema: baseConfig });

			const result = await service.createAndAttachSkill(
				agentId,
				projectId,
				{ ...skill, allowedTools: ['search'] },
				context,
			);

			expect(result.skill).toEqual(skill);
			expect(skillRefs.createSkills).toHaveBeenCalledWith(
				expect.anything(),
				[skill],
				'user-1',
				'project',
				'agent',
				{},
			);
		});

		it('refuses an instance skill without the global skill create permission', async () => {
			givenAgent({ schema: baseConfig });

			const member = mock<User>({ id: 'user-1', role: GLOBAL_MEMBER_ROLE });

			await expect(
				service.createAndAttachSkill(
					agentId,
					projectId,
					skill,
					{ ...context, user: member },
					'instance',
				),
			).rejects.toThrow('You are not allowed to create skills for the whole instance.');
			expect(skillRefs.createSkills).not.toHaveBeenCalled();
		});

		it('rejects the batch without writing when the agent has no config yet', async () => {
			givenAgent();

			await expect(
				service.createAndAttachSkills(agentId, projectId, [skill], context),
			).rejects.toThrow('Agent has no JSON config yet.');
			expect(skillRefs.createSkills).not.toHaveBeenCalled();
		});

		it('refuses a batch that mentions a workflow the user cannot read', async () => {
			givenAgent({ schema: baseConfig });
			skillAccess.assertCanReadMentionedWorkflows.mockRejectedValue(new UserError('No access'));
			const mentioning = { ...skill, instructions: 'Run [Report](n8n://workflow/wf1).' };

			await expect(
				service.createAndAttachSkills(agentId, projectId, [mentioning], context),
			).rejects.toThrow('No access');
			expect(skillAccess.assertCanReadMentionedWorkflows).toHaveBeenCalledWith(user, mentioning);
			expect(skillRefs.createSkills).not.toHaveBeenCalled();
		});

		it('rejects an empty batch before loading anything', async () => {
			await expect(service.createAndAttachSkills(agentId, projectId, [], context)).rejects.toThrow(
				'At least one skill is required.',
			);
			expect(agentRepository.findByIdAndProjectId).not.toHaveBeenCalled();
		});

		it('rejects a user who may not create skills in the project', async () => {
			givenAgent({ schema: baseConfig });
			projectScopeService.hasScopes.mockResolvedValue(false);

			await expect(
				service.createAndAttachSkills(agentId, projectId, [skill], context),
			).rejects.toThrow(ForbiddenError);
			expect(skillRefs.createSkills).not.toHaveBeenCalled();
		});

		it('rejects a name that is hard to tell apart from a skill of the agent', async () => {
			skillRefs.bodies.existing = skill;
			givenAgent({ schema: { ...baseConfig, skills: [{ type: 'skill', id: 'existing' }] } });

			await expect(
				service.createAndAttachSkills(
					agentId,
					projectId,
					[{ ...skill, name: ' summarize-notes ' }],
					context,
				),
			).rejects.toThrow('Agent already has a skill with a name like "summarize-notes".');
			expect(skillRefs.createSkills).not.toHaveBeenCalled();
			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
		});

		it('rejects two names in one batch that are hard to tell apart', async () => {
			givenAgent({ schema: baseConfig });

			await expect(
				service.createAndAttachSkills(
					agentId,
					projectId,
					[skill, { ...skill, name: 'summarize_notes' }],
					context,
				),
			).rejects.toThrow(
				'The new skills "Summarize Notes", "summarize_notes" are hard to tell apart.',
			);
			expect(skillRefs.createSkills).not.toHaveBeenCalled();
		});

		it('rejects the whole batch when one item is invalid', async () => {
			givenAgent({ schema: baseConfig });

			await expect(
				service.createAndAttachSkills(
					agentId,
					projectId,
					[skill, { ...skill, name: 'Other', instructions: '' }],
					context,
				),
			).rejects.toThrow('Invalid agent skill');
			expect(skillRefs.createSkills).not.toHaveBeenCalled();
		});
	});

	it('lists the skills the draft runs', async () => {
		skillRefs.bodies.skill_a = skill;
		givenAgent({ schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] } });

		await expect(service.listSkills(agentId, projectId)).resolves.toEqual({ skill_a: skill });
		await expect(service.getSkill(agentId, projectId, 'skill_a')).resolves.toEqual(skill);
		await expect(service.getSkill(agentId, projectId, 'toString')).rejects.toThrow(NotFoundError);
	});

	describe('updateSkill', () => {
		beforeEach(() => {
			skillRefs.bodies.skill_a = skill;
			skillService.saveTrusted.mockResolvedValue(saveResult());
		});

		it('rejects the update of an unpinned skill through an archived agent', async () => {
			givenAgent({
				schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] },
				skills: { skill_a: skill },
				isArchived: true,
			});

			await expect(
				service.updateSkill(agentId, projectId, 'skill_a', { name: 'Renamed' }, context),
			).rejects.toThrow('Cannot update an archived agent');
			expect(skillService.saveTrusted).not.toHaveBeenCalled();
		});

		it('changes where the skill can be added without saving a new version', async () => {
			const agent = givenAgent({
				schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] },
				skills: { skill_a: skill },
			});
			skillRefs.availabilityOf.mockResolvedValue('instance');
			skillAccess.assertCanMove.mockResolvedValue({ projectId: null });

			await service.updateSkill(
				agentId,
				projectId,
				'skill_a',
				{},
				context,
				undefined,
				undefined,
				'project',
			);

			expect(skillAccess.assertCanEdit).toHaveBeenCalledWith(user, ['skill_a']);
			expect(skillAccess.assertCanMove).toHaveBeenCalledWith(user, 'skill_a');
			expect(skillRefs.setAvailability).toHaveBeenCalledWith(
				agent,
				'skill_a',
				'project',
				{},
				// A refused move names only the agents in projects the user may read.
				{ checkedSource: { projectId: null }, agentProjectIds: [projectId] },
			);
			expect(skillService.saveTrusted).not.toHaveBeenCalled();
		});

		it('checks the content of the same save when it moves the skill', async () => {
			const agent = givenAgent({
				schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] },
				skills: { skill_a: skill },
			});
			skillRefs.availabilityOf.mockResolvedValue('instance');
			skillAccess.assertCanMove.mockResolvedValue({ projectId: null });

			await service.updateSkill(
				agentId,
				projectId,
				'skill_a',
				{ instructions: 'Plain.' },
				context,
				undefined,
				undefined,
				'project',
			);

			expect(skillRefs.setAvailability).toHaveBeenCalledWith(
				agent,
				'skill_a',
				'project',
				expect.anything(),
				expect.objectContaining({
					contentAfterMove: { instructions: 'Plain.', references: [] },
				}),
			);
		});

		it('refuses to change where the skill can be added without the delete permission', async () => {
			givenAgent({
				schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] },
				skills: { skill_a: skill },
			});
			skillRefs.availabilityOf.mockResolvedValue('project');
			skillAccess.assertCanMove.mockRejectedValue(
				new ForbiddenError('You are not allowed to move this skill out of its scope.'),
			);

			await expect(
				service.updateSkill(
					agentId,
					projectId,
					'skill_a',
					{},
					context,
					undefined,
					undefined,
					'instance',
				),
			).rejects.toThrow('You are not allowed to move this skill out of its scope.');
			expect(skillRefs.setAvailability).not.toHaveBeenCalled();
			expect(skillService.saveTrusted).not.toHaveBeenCalled();
		});

		it('writes nothing when the skill keeps where it can be added', async () => {
			givenAgent({ schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] } });
			skillRefs.availabilityOf.mockResolvedValue('instance');

			await service.updateSkill(
				agentId,
				projectId,
				'skill_a',
				{},
				context,
				undefined,
				undefined,
				'instance',
			);

			expect(skillRefs.setAvailability).not.toHaveBeenCalled();
			expect(skillService.saveTrusted).not.toHaveBeenCalled();
		});

		describe('files of an update', () => {
			const guide = { path: 'references/guide.md', content: 'Old.' };
			const script = { path: 'scripts/run.py', content: 'print(1)' };
			const logo = { path: 'assets/logo.png', content: 'AP8=', isBinary: true as const };
			const newGuide = { ...guide, content: 'New.' };

			// A model reads no binary content, and the builder prompt says to send Markdown only.
			it.each([
				['builder', [logo, newGuide, script]],
				['mcp', [logo, newGuide]],
				['user', [newGuide]],
			] as const)('from %s saves the files %j', async (modifiedBy, references) => {
				const stored = { ...skill, references: [logo, guide, script] };
				skillRefs.bodies.skill_a = stored;
				givenAgent({
					schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] },
					skills: { skill_a: stored },
				});

				await service.updateSkill(
					agentId,
					projectId,
					'skill_a',
					{ references: [newGuide] },
					{ user, modifiedBy },
				);

				expect(skillService.saveTrusted).toHaveBeenCalledWith(
					'skill_a',
					expect.objectContaining({ references }),
					'user-1',
					{},
				);
			});

			it('keeps the files that are not Markdown when the builder sends no files', async () => {
				const stored = { ...skill, references: [logo, guide, script] };
				skillRefs.bodies.skill_a = stored;
				givenAgent({
					schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] },
					skills: { skill_a: stored },
				});

				await service.updateSkill(
					agentId,
					projectId,
					'skill_a',
					{ references: undefined },
					{ user, modifiedBy: 'builder' },
				);

				expect(skillService.saveTrusted).toHaveBeenCalledWith(
					'skill_a',
					expect.objectContaining({ references: [logo, script] }),
					'user-1',
					{},
				);
			});

			it.each([
				['builder', [guide]],
				['mcp', [guide, script]],
			] as const)(
				'does not unpin a pinned skill on a no-op %s update that omits binary or non-Markdown files',
				async (modifiedBy, sentReferences) => {
					const pinId = 'skill-version-1';
					// Stored references are in path order: assets/logo.png < references/guide.md < scripts/run.py.
					const stored = { ...skill, references: [logo, guide, script] };
					skillRefs.bodies.skill_a = stored;
					givenAgent({
						schema: {
							...baseConfig,
							skills: [{ type: 'skill', id: 'skill_a', versionId: pinId }],
						},
						skills: { skill_a: stored },
					});

					const result = await service.updateSkill(
						agentId,
						projectId,
						'skill_a',
						{ references: [...sentReferences] },
						{ user, modifiedBy },
					);

					expect(result.skill).toEqual(stored);
					expect(skillRefs.unpinDraftRef).not.toHaveBeenCalled();
					expect(skillService.saveTrusted).not.toHaveBeenCalled();
				},
			);
		});

		it('saves the next version with the skill edit permission, then refreshes the agents that follow it', async () => {
			const agent = givenAgent({
				schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] },
				skills: { skill_a: skill },
			});
			const fresh = {
				...agent,
				versionId: 'v2',
				schema: { ...agent.schema, instructions: 'Saved by a concurrent config edit.' },
			} as ProjectAgent;
			agentRepository.findByIdAndProjectId
				.mockResolvedValueOnce(agent)
				.mockResolvedValueOnce(fresh);
			skillService.saveTrusted.mockResolvedValue(
				saveResult({ followingAgentIds: [agentId, 'agent-2'] }),
			);

			const result = await service.updateSkill(
				agentId,
				projectId,
				'skill_a',
				{ instructions: 'New instructions.', allowedTools: ['search'] },
				context,
				getAgentSkillHash(skill),
			);

			expect(skillAccess.assertCanEdit).toHaveBeenCalledWith(user, ['skill_a']);
			expect(skillService.trackUpdated).toHaveBeenCalledWith(
				'user-1',
				'skill_a',
				'agent',
				2,
				false,
			);
			expect(skillService.saveTrusted).toHaveBeenCalledWith(
				'skill_a',
				{
					name: skill.name,
					description: skill.description,
					instructions: 'New instructions.',
					references: [],
					baseSkillHash: getAgentSkillHash(skill),
				},
				'user-1',
				{},
			);
			// The other agents get a refresh after the commit. This agent gets the save completion.
			expect(skillService.refreshFollowingAgents).toHaveBeenCalledWith(['agent-2'], 'push-ref-1');
			expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledWith(agentId);
			expect(agentUpdateBroadcaster.notify).toHaveBeenCalledWith(
				{ projectId, agentId, source: 'user' },
				'push-ref-1',
			);
			expect(modificationTelemetry.record).toHaveBeenCalledWith(
				expect.objectContaining({
					agent: fresh,
					config: expect.objectContaining({ instructions: 'Saved by a concurrent config edit.' }),
					changedParts: ['skills'],
				}),
			);
			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
			expect(result).toEqual({
				id: 'skill_a',
				skill: { ...skill, instructions: 'New instructions.' },
				skillHash: getAgentSkillHash({ ...skill, instructions: 'New instructions.' }),
				versionId: 'v2',
			});
		});

		it('reports nothing for a save that stored no new version', async () => {
			givenAgent({
				schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] },
				skills: { skill_a: skill },
			});
			skillService.saveTrusted.mockResolvedValue(saveResult({ created: false }));

			await service.updateSkill(
				agentId,
				projectId,
				'skill_a',
				{ instructions: 'New instructions.' },
				{ user, modifiedBy: 'mcp' },
			);

			expect(skillService.trackUpdated).not.toHaveBeenCalled();
		});

		it('clears the pin of this agent when the pin is the latest version', async () => {
			const agent = givenAgent({
				schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a', versionId: pinId }] },
			});
			const draftPinState = {
				draft_skill_count: 1,
				draft_pinned_skill_count: 0,
				draft_outdated_pinned_skill_count: 0,
			};
			skillVersionTelemetry.recordVersionChanges.mockResolvedValueOnce(draftPinState);

			await service.updateSkill(
				agentId,
				projectId,
				'skill_a',
				{ instructions: 'New instructions.' },
				context,
				getAgentSkillHash(skill),
			);

			expect(agentRepository.saveDraftFenced).toHaveBeenCalledWith(agent, {}, undefined, {
				allowArchivedUpdate: false,
			});
			expect(skillRefs.unpinDraftRef).toHaveBeenCalledWith(agent, 'skill_a', {});
			await expect(skillRefs.refsForDraft(agent, {})).resolves.toEqual([
				{ type: 'skill', id: 'skill_a' },
			]);
			expect(skillService.saveTrusted).toHaveBeenCalledWith(
				'skill_a',
				expect.objectContaining({ baseSkillHash: getAgentSkillHash(skill) }),
				'user-1',
				{},
			);
			expect(skillVersionTelemetry.recordVersionChanges).toHaveBeenCalledWith({
				agentId,
				projectId,
				userId: 'user-1',
				surface: 'user',
				origin: 'skill_edit_unpin',
				previousSkillRefs: [{ type: 'skill', id: 'skill_a', versionId: pinId }],
				nextSkillRefs: [{ type: 'skill', id: 'skill_a' }],
			});
			expect(skillVersionTelemetry.collectDraftSkillPinState).not.toHaveBeenCalled();
			expect(modificationTelemetry.record).toHaveBeenCalledWith(
				expect.objectContaining({ draftSkillPinState: draftPinState }),
			);
		});

		it('refuses to edit a pin to an older version', async () => {
			givenAgent({
				schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a', versionId: pinId }] },
			});
			const olderSkill = { ...skill, instructions: 'Older instructions.' };
			skillRefs.skillsForRefs.mockResolvedValueOnce({ skill_a: olderSkill });

			await expect(
				service.updateSkill(
					agentId,
					projectId,
					'skill_a',
					{ instructions: 'New instructions.' },
					context,
					getAgentSkillHash(olderSkill),
				),
			).rejects.toThrow(
				'This agent uses an older version of this skill. Use the latest version first, then edit the skill. To use the latest version, remove versionId from the skill ref in the agent config.',
			);
			expect(skillRefs.unpinDraftRef).not.toHaveBeenCalled();
			expect(skillService.saveTrusted).not.toHaveBeenCalled();
			expect(skillVersionTelemetry.recordVersionChanges).not.toHaveBeenCalled();
		});

		it('rejects a stale base hash without saving', async () => {
			givenAgent({ schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] } });

			await expect(
				service.updateSkill(
					agentId,
					projectId,
					'skill_a',
					{ instructions: 'New instructions.' },
					context,
					'stale',
				),
			).rejects.toThrow(ConflictError);
			expect(skillService.saveTrusted).not.toHaveBeenCalled();
		});

		it('rejects a user who may use but not edit the skill', async () => {
			givenAgent({ schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] } });
			skillAccess.assertCanEdit.mockRejectedValue(new ForbiddenError('You can use but not edit'));

			await expect(
				service.updateSkill(agentId, projectId, 'skill_a', { instructions: 'New.' }, context),
			).rejects.toThrow(ForbiddenError);
			expect(skillService.saveTrusted).not.toHaveBeenCalled();
		});

		it('refuses a save that mentions a workflow the user cannot read, and checks it against the shown version', async () => {
			givenAgent({ schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] } });
			skillAccess.assertCanReadMentionedWorkflows.mockRejectedValue(new UserError('No access'));
			const instructions = 'Use [A](n8n://workflow/a).';

			await expect(
				service.updateSkill(agentId, projectId, 'skill_a', { instructions }, context),
			).rejects.toThrow('No access');
			expect(skillAccess.assertCanReadMentionedWorkflows).toHaveBeenCalledWith(
				user,
				{ ...skill, instructions },
				skill,
			);
			expect(skillService.saveTrusted).not.toHaveBeenCalled();
		});

		it('rejects a skill that is not attached to the agent', async () => {
			givenAgent({ schema: baseConfig });

			await expect(
				service.updateSkill(agentId, projectId, 'skill_a', { instructions: 'New.' }, context),
			).rejects.toThrow(NotFoundError);
		});

		it('saves nothing when the update does not change the skill', async () => {
			givenAgent({ schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] } });

			const result = await service.updateSkill(
				agentId,
				projectId,
				'skill_a',
				{ name: skill.name },
				context,
			);

			expect(result).toEqual({
				id: 'skill_a',
				skill,
				skillHash: getAgentSkillHash(skill),
				versionId,
			});
			expect(skillAccess.assertCanEdit).not.toHaveBeenCalled();
			expect(skillService.saveTrusted).not.toHaveBeenCalled();
			expect(modificationTelemetry.record).not.toHaveBeenCalled();
		});

		it('applies instruction edits to the version this agent shows', async () => {
			givenAgent({ schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] } });

			await service.updateSkill(
				agentId,
				projectId,
				'skill_a',
				{},
				context,
				getAgentSkillHash(skill),
				[{ oldText: 'action items', newText: 'owners' }],
			);

			expect(skillService.saveTrusted).toHaveBeenCalledWith(
				'skill_a',
				expect.objectContaining({ instructions: 'Extract decisions and owners.' }),
				'user-1',
				{},
			);
		});

		it('removes the references when an update clears them', async () => {
			skillRefs.bodies.skill_a = {
				...skill,
				references: [{ path: 'references/a.md', content: 'A' }],
			};
			givenAgent({ schema: { ...baseConfig, skills: [{ type: 'skill', id: 'skill_a' }] } });

			await service.updateSkill(agentId, projectId, 'skill_a', { references: [] }, context);

			expect(skillService.saveTrusted).toHaveBeenCalledWith(
				'skill_a',
				expect.objectContaining({ references: [] }),
				'user-1',
				{},
			);
		});
	});

	describe('deleteSkill', () => {
		it('detaches the skill and keeps the skill', async () => {
			const agent = givenAgent({
				schema: {
					...baseConfig,
					skills: [
						{ type: 'skill', id: 'skill_a' },
						{ type: 'skill', id: 'skill_b' },
					],
				},
			});

			await service.deleteSkill(agentId, projectId, 'skill_a', context);

			expect(skillRefs.replaceDraftRefs).toHaveBeenCalledWith(
				agent,
				[{ type: 'skill', id: 'skill_b' }],
				{},
			);
			expect(agentRepository.saveDraftFenced).toHaveBeenCalledWith(agent, {}, undefined, {
				allowArchivedUpdate: false,
			});
			expect(skillService.delete).not.toHaveBeenCalled();
			expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledWith(agentId);
		});

		it('rejects a skill that is not attached to the agent', async () => {
			givenAgent({ schema: baseConfig });

			await expect(service.deleteSkill(agentId, projectId, 'skill_a', context)).rejects.toThrow(
				NotFoundError,
			);
			expect(agentRepository.saveDraftFenced).not.toHaveBeenCalled();
		});
	});
});

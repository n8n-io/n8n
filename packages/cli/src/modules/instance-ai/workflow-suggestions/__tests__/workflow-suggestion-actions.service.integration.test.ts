import type {
	WorkflowSuggestionAppliedVersion,
	WorkflowSuggestionProposalDetail,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import {
	createTeamProject,
	createWorkflowWithHistory,
	mockInstance,
} from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import {
	ProjectRepository,
	ProjectRelationRepository,
	SharedWorkflowRepository,
	UserRepository,
	WorkflowEntity,
	WorkflowHistoryRepository,
	WorkflowPublicationTriggerStatusRepository,
	WorkflowPublicationOutboxRepository,
	WorkflowPublishHistoryRepository,
	WorkflowRepository,
	postgresMigrations,
	sqliteMigrations,
	wrapMigration,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { ConflictError } from '@n8n/errors';
import { DataSource, type MigrationInterface } from '@n8n/typeorm';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { calculateWorkflowChecksum } from 'n8n-workflow';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { CollaborationService } from '@/collaboration/collaboration.service';
import { ExternalHooks } from '@/external-hooks';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { WorkflowValidationService } from '@/workflows/workflow-validation.service';
import { WorkflowService } from '@/workflows/workflow.service';
import { WorkflowPublicationNotifier } from '@/workflows/publication/workflow-publication-notifier';
import {
	EventService,
	WorkflowMutationHooksProxy,
	WorkflowPublishGuardProxy,
} from '@n8n/backend-services';
import { createAdmin, createUser } from '@test-integration/db/users';
import { initNodeTypes, setupTestServer } from '@test-integration/utils';

import { createResult } from '../../self-healing/__tests__/support/result';
import { WorkflowSuggestionActivity } from '../database/workflow-suggestion-activity.entity';
import { WorkflowSuggestion } from '../database/workflow-suggestion.entity';
import { WorkflowSuggestionRepository } from '../database/workflow-suggestion.repository';
import { WorkflowSuggestionActionsService } from '../workflow-suggestion-actions.service';
import { WorkflowSuggestionEventRelay } from '../workflow-suggestion-event-relay.service';
import { WorkflowSuggestionService } from '../workflow-suggestion.service';

mockInstance(ActiveWorkflowManager);
mockInstance(WorkflowPublicationNotifier);
const validation = mockInstance(WorkflowValidationService);

setupTestServer({
	modules: ['instance-ai'],
	setupTimeout: 30_000,
});

let actions: WorkflowSuggestionActionsService;
let suggestions: WorkflowSuggestionRepository;
let suggestionService: WorkflowSuggestionService;
let workflows: WorkflowRepository;
let history: WorkflowHistoryRepository;
let workflowService: WorkflowService;

beforeAll(async () => {
	await initNodeTypes();
	actions = Container.get(WorkflowSuggestionActionsService);
	suggestions = Container.get(WorkflowSuggestionRepository);
	suggestionService = Container.get(WorkflowSuggestionService);
	workflows = Container.get(WorkflowRepository);
	history = Container.get(WorkflowHistoryRepository);
	workflowService = Container.get(WorkflowService);
});

beforeEach(() => {
	Container.get(GlobalConfig).workflows.useWorkflowPublicationService = true;
	validation.validateTriggerNodeIds.mockReturnValue({ isValid: true });
	validation.validateForActivation.mockResolvedValue({ isValid: true });
	validation.validateDynamicCredentials.mockResolvedValue({ isValid: true });
	validation.validatePublisherCredentialAccess.mockResolvedValue({ isValid: true });
	validation.validateSubWorkflowReferences.mockResolvedValue({ isValid: true });
	validation.validateCredentialNodeRestrictions.mockReturnValue({ isValid: true });
});

afterEach(async () => {
	vi.restoreAllMocks();
	await suggestions.createQueryBuilder().delete().execute();
});

async function prepareFixture(resultKind: 'fix_ready' | 'needs_you' = 'fix_ready') {
	const user = await createUser();
	const workflow = await createWorkflowWithHistory({}, user);
	await workflows.update(workflow.id, { activeVersionId: workflow.versionId, active: true });
	await Container.get(WorkflowPublicationTriggerStatusRepository).replaceForWorkflow(workflow.id, [
		{
			nodeId: workflow.nodes[0].id,
			versionId: workflow.versionId,
			status: 'activated',
			triggerKind: 'persisted',
			errorMessage: null,
		},
	]);
	const original = await workflows.findOneByOrFail({ id: workflow.id });
	const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(user.id);
	const baseline = await suggestionService.captureBaseline(workflow.id, user.id);
	const graph = {
		nodes: original.nodes.map((node) => ({ ...node, position: [100, 100] as [number, number] })),
		connections: original.connections,
	};
	const prepared = await suggestionService.prepareSuggestion(baseline, {
		graph,
		explanation: 'Update the workflow graph.',
		resultKind,
	});
	return { user, workflow, original, project, graph, prepared };
}

async function fixture(resultKind: 'fix_ready' | 'needs_you' = 'fix_ready') {
	const { user, workflow, original, project, graph, prepared } = await prepareFixture(resultKind);
	const { id: resultId } = await createResult(prepared.baseline, resultKind);
	const suggestion = await suggestionService.createSuggestion(prepared, resultId);
	const act = async (
		action: WorkflowSuggestionAppliedVersion['action'] | 'discard',
		actor = user,
	): Promise<
		WorkflowSuggestionProposalDetail &
			Awaited<ReturnType<WorkflowSuggestionActionsService['apply']>>
	> => {
		const publication =
			action === 'discard'
				? await actions.discardPending(actor, project.id, [suggestion]).then(() => ({}))
				: await actions.apply(actor, project.id, [suggestion], action);
		const proposal = await suggestionService.getProposal(
			actor,
			project.id,
			workflow.id,
			suggestion.id,
		);
		return { ...proposal, ...publication };
	};
	return { user, workflow, original, project, graph, suggestion, act };
}

it('saves the applied version without changing the published version', async () => {
	const { user, original, project, graph, suggestion, act } = await fixture();
	const beforeHistory = await history.countBy({ workflowId: original.id });
	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		appliedVersionId: null,
		appliedChecksum: null,
		appliedAction: null,
		appliedActorId: null,
	});
	expect(
		await suggestionService.getProposal(user, project.id, original.id, suggestion.id),
	).toMatchObject({ appliedVersion: null });

	const detail = await act('apply');

	const saved = await workflows.findOneByOrFail({ id: original.id });
	expect(saved.nodes).toEqual(graph.nodes);
	expect(saved.connections).toEqual(graph.connections);
	expect(saved.versionId).not.toBe(original.versionId);
	expect(saved.activeVersionId).toBe(original.activeVersionId);
	expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory + 1);
	expect(detail).toMatchObject({ state: 'closed', closedReason: 'applied' });
	const checksum = await calculateWorkflowChecksum(saved);
	expect(detail.appliedVersion).toEqual({
		versionId: saved.versionId,
		checksum,
		action: 'apply',
		actorId: user.id,
	});
	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		appliedVersionId: saved.versionId,
		appliedChecksum: checksum,
		appliedAction: 'apply',
		appliedActorId: user.id,
		payload: suggestion.payload,
	});
});

it('rejects a repeated apply without changing the workflow', async () => {
	const { original, suggestion, act } = await fixture();
	const notify = vi.spyOn(Container.get(CollaborationService), 'broadcastWorkflowUpdate');
	await act('apply');
	const saved = await workflows.findOneByOrFail({ id: original.id });
	const beforeHistory = await history.countBy({ workflowId: original.id });
	const beforeActivity = await suggestions.getActivity(suggestion.id);

	await expect(act('apply')).rejects.toBeInstanceOf(ConflictError);

	expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(saved);
	expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory);
	expect(await suggestions.getActivity(suggestion.id)).toEqual(beforeActivity);
	expect(notify).toHaveBeenCalledOnce();
});

it.each([
	['apply', 'applied'],
	['approve-and-publish', 'applied'],
	['apply', 'discarded'],
	['approve-and-publish', 'discarded'],
	['apply', 'outdated'],
	['approve-and-publish', 'outdated'],
] as const)('handles %s on a proposal closed as %s', async (action, closedReason) => {
	const { original, act } = await fixture();
	if (closedReason === 'applied') await act('apply');
	else if (closedReason === 'discarded') await act('discard');
	else await workflows.update(original.id, { settings: { executionTimeout: 60 } });
	const saved = await workflows.findOneByOrFail({ id: original.id });
	const beforeHistory = await history.countBy({ workflowId: original.id });
	const publish = vi.spyOn(workflowService, 'activateWorkflow');
	const repeated = act(action);

	if (closedReason === 'outdated') {
		expect(await repeated).toMatchObject({ closedReason, appliedVersion: null });
	} else {
		await expect(repeated).rejects.toBeInstanceOf(ConflictError);
	}

	expect(publish).not.toHaveBeenCalled();
	expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(saved);
	expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory);
});

it('saves one version when two requests apply the same proposal at once', async () => {
	const { original, suggestion, act } = await fixture();
	const beforeHistory = await history.countBy({ workflowId: original.id });

	const results = await Promise.allSettled([act('apply'), act('apply')]);
	const saved = await workflows.findOneByOrFail({ id: original.id });

	expect(results.some(({ status }) => status === 'fulfilled')).toBe(true);
	for (const result of results) {
		if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(ConflictError);
		else expect(result.value.appliedVersion?.versionId).toBe(saved.versionId);
	}
	expect(saved.versionId).not.toBe(original.versionId);
	expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory + 1);
	expect(
		(await suggestions.getActivity(suggestion.id)).filter(({ action }) => action === 'applied'),
	).toHaveLength(1);
});

it('publishes the committed application once when an after-update hook fails', async () => {
	const { original, suggestion, act } = await fixture();
	const beforeHistory = await history.countBy({ workflowId: original.id });
	const publish = vi.spyOn(workflowService, 'activateWorkflow');
	let appliedVersionAtHook: string | null | undefined;
	vi.spyOn(Container.get(ExternalHooks), 'run').mockImplementation(async (name) => {
		if (name === 'workflow.afterUpdate') {
			const committed = await suggestions.findOneByOrFail({ id: suggestion.id });
			appliedVersionAtHook = committed.appliedVersionId;
			throw new Error('After-update hook failed.');
		}
	});

	const detail = await act('approve-and-publish');

	expect(detail).toMatchObject({ state: 'closed', closedReason: 'applied' });
	expect(publish).toHaveBeenCalledOnce();
	expect(detail.publishError).toBeUndefined();
	expect(appliedVersionAtHook).toBe(detail.appliedVersion?.versionId);
	expect(appliedVersionAtHook).toBeDefined();
	expect(detail.appliedVersion?.versionId).toBe(
		(await workflows.findOneByOrFail({ id: original.id })).versionId,
	);
	await expect(act('approve-and-publish')).rejects.toBeInstanceOf(ConflictError);
	expect(publish).toHaveBeenCalledOnce();
	expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory + 1);
});

it('applies a Needs attention proposal to the draft without publishing', async () => {
	const { original, suggestion, act } = await fixture('needs_you');
	const beforeHistory = await history.countBy({ workflowId: original.id });
	const publish = vi.spyOn(workflowService, 'activateWorkflow');

	const applied = await act('apply');

	expect(applied).toMatchObject({
		closedReason: 'applied',
		appliedVersion: { action: 'apply' },
	});
	expect((await workflows.findOneByOrFail({ id: original.id })).activeVersionId).toBe(
		original.activeVersionId,
	);
	expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory + 1);
	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		state: 'closed',
		closedReason: 'applied',
	});
	expect(publish).not.toHaveBeenCalled();
});

it('rejects approving and publishing a Needs attention proposal', async () => {
	const { original, suggestion, act } = await fixture('needs_you');

	await expect(act('approve-and-publish')).rejects.toThrow(
		'Only a Fix ready suggestion can be approved and published.',
	);

	expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(original);
	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		state: 'pending',
	});
});

it('discards a proposal without saving its graph or changing its stored content', async () => {
	const { user, original, suggestion, act } = await fixture();
	const beforeHistory = await history.countBy({ workflowId: original.id });

	expect((await act('discard')).appliedVersion).toBeNull();
	const activity = await suggestions.getActivity(suggestion.id);
	await act('discard');

	expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(original);
	expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory);
	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		state: 'closed',
		closedReason: 'discarded',
		appliedVersionId: null,
		appliedChecksum: null,
		appliedAction: null,
		appliedActorId: null,
		payload: suggestion.payload,
	});
	expect(await suggestions.getActivity(suggestion.id)).toEqual(activity);
	expect(activity).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ action: 'submitted', author: 'assistant', actorId: null }),
			expect.objectContaining({ action: 'discarded', author: 'human', actorId: user.id }),
		]),
	);
	expect(activity).toHaveLength(2);
});

it('rolls back discard when its activity cannot be saved', async () => {
	const { original, project, suggestion, act } = await fixture();
	const beforeActivity = await suggestions.getActivity(suggestion.id);
	const scope = { workflowId: original.id, projectId: project.id };
	const beforeSuggestion = await suggestions.getSuggestion(suggestion.id, scope);
	vi.spyOn(suggestions, 'appendActivity').mockRejectedValueOnce(new Error('Activity unavailable.'));

	await expect(act('discard')).rejects.toThrow('Activity unavailable.');

	expect(await suggestions.getSuggestion(suggestion.id, scope)).toEqual(beforeSuggestion);
	expect(await suggestions.getActivity(suggestion.id)).toEqual(beforeActivity);
});

it('keeps a moved proposal outdated when discard rejects the old project', async () => {
	const { user, original, project, suggestion } = await fixture();
	const destination = await createTeamProject(undefined, user);
	await Container.get(SharedWorkflowRepository).update(
		{ workflowId: original.id, projectId: project.id },
		{ projectId: destination.id },
	);

	expect(await actions.discardPending(user, project.id, [suggestion])).toBe('unavailable');

	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		state: 'closed',
		closedReason: 'outdated',
		appliedVersionId: null,
	});
	expect((await suggestions.getActivity(suggestion.id)).map(({ action }) => action)).toEqual([
		'submitted',
		'outdated',
	]);
	expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(original);
});

describe.each(['apply', 'approve-and-publish', 'discard'] as const)('%s permissions', (action) => {
	it.each(['disabled', 'unrelated'] as const)('rejects a %s user', async (access) => {
		const { user, original, project, suggestion, act } = await fixture();
		const actor = access === 'disabled' ? user : await createUser();
		if (access === 'disabled') {
			await Container.get(UserRepository).update(actor.id, { disabled: true });
		}
		const scope = { workflowId: original.id, projectId: project.id };
		const beforeSuggestion = await suggestions.getSuggestion(suggestion.id, scope);
		const beforeActivity = await suggestions.getActivity(suggestion.id);

		await expect(act(action, actor)).rejects.toThrow('edit access');

		expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(original);
		expect(await suggestions.getSuggestion(suggestion.id, scope)).toEqual(beforeSuggestion);
		expect(await suggestions.getActivity(suggestion.id)).toEqual(beforeActivity);
	});
});

it.each(['apply', 'approve-and-publish'] as const)(
	'closes a proposal as outdated on %s after settings change without a new version',
	async (action) => {
		const { original, act } = await fixture();
		await workflows.update(original.id, { settings: { executionTimeout: 45 } });
		const before = await workflows.findOneByOrFail({ id: original.id });
		const beforeHistory = await history.countBy({ workflowId: original.id });
		const publish = vi.spyOn(workflowService, 'activateWorkflow');

		const detail = await act(action);

		expect(detail).toMatchObject({
			state: 'closed',
			closedReason: 'outdated',
			appliedVersion: null,
		});
		expect(publish).not.toHaveBeenCalled();
		expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(before);
		expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory);
	},
);

it('closes a proposal after publication changes even if the original version is live again', async () => {
	const { user, original, act } = await fixture();
	const publications = Container.get(WorkflowPublishHistoryRepository);
	for (const event of ['deactivated', 'activated'] as const) {
		await publications.addRecord({
			workflowId: original.id,
			versionId: original.versionId,
			event,
			userId: user.id,
		});
	}

	const detail = await act('apply');

	expect(detail).toMatchObject({ state: 'closed', closedReason: 'outdated' });
	expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(original);
});

it('keeps the workflow, history, and proposal unchanged when save policy rejects the graph', async () => {
	const { original, suggestion, act } = await fixture();
	const beforeHistory = await history.countBy({ workflowId: original.id });
	vi.spyOn(Container.get(PolicyEnforcementService), 'enforceWorkflowSave').mockRejectedValueOnce(
		new Error('The workflow does not meet the save policy.'),
	);

	await expect(act('apply')).rejects.toThrow('save policy');

	expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(original);
	expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory);
	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		state: 'pending',
	});
	expect(await suggestions.getActivity(suggestion.id)).toHaveLength(1);
});

it.each(['nodes', 'staticData'] as const)(
	'rejects save preparation that changes the reviewed %s',
	async (field) => {
		const { original, suggestion, act } = await fixture();
		const beforeHistory = await history.countBy({ workflowId: original.id });
		vi.spyOn(Container.get(ExternalHooks), 'run').mockImplementation(async (name, parameters) => {
			if (name !== 'workflow.update') return;
			const update = parameters?.[0] as WorkflowEntity;
			if (field === 'nodes') {
				update.nodes[0].position = [900, 900];
			} else {
				update.staticData = { global: { lastId: 'changed-by-hook' } };
			}
		});

		await expect(act('apply')).rejects.toThrow('save preparation');

		expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(original);
		expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory);
		expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
			state: 'pending',
			appliedVersionId: null,
		});
	},
);

it('leaves the proposal pending when another editor holds the write lock', async () => {
	const { original, suggestion, act } = await fixture();
	const beforeHistory = await history.countBy({ workflowId: original.id });
	vi.spyOn(Container.get(CollaborationService), 'validateWriteLock').mockRejectedValueOnce(
		new Error('The workflow is locked by another editor.'),
	);

	await expect(act('apply')).rejects.toThrow('locked');

	expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(original);
	expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory);
	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		state: 'pending',
	});
});

it.each(['disabled user', 'removed membership'] as const)(
	'rechecks edit access after preparation for a %s',
	async (access) => {
		const { user, original, project, suggestion, act } = await fixture();
		const beforeHistory = await history.countBy({ workflowId: original.id });
		const beforeActivity = await suggestions.getActivity(suggestion.id);
		vi.spyOn(Container.get(ExternalHooks), 'run').mockImplementation(async (name) => {
			if (name !== 'workflow.update') return;
			if (access === 'disabled user') {
				await Container.get(UserRepository).update(user.id, { disabled: true });
			} else {
				await Container.get(ProjectRelationRepository).delete({
					userId: user.id,
					projectId: project.id,
				});
			}
		});

		await expect(act('apply')).rejects.toThrow('edit access');

		expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(original);
		expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory);
		expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toEqual(suggestion);
		expect(await suggestions.getActivity(suggestion.id)).toEqual(beforeActivity);
	},
);

it('keeps the workflow and suggestion unchanged when history cannot be saved', async () => {
	const { original, suggestion, act } = await fixture();
	const beforeHistory = await history.countBy({ workflowId: original.id });
	const error = new Error('History unavailable.');
	vi.spyOn(history, 'insertVersion').mockRejectedValueOnce(error);

	await expect(act('apply')).rejects.toBe(error);

	expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(original);
	expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory);
	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toEqual(suggestion);
	expect((await suggestions.getActivity(suggestion.id)).map(({ action }) => action)).toEqual([
		'submitted',
	]);
});

it('rolls back the graph and history when the action activity cannot be saved', async () => {
	const { original, suggestion, act } = await fixture();
	const beforeHistory = await history.countBy({ workflowId: original.id });
	vi.spyOn(suggestions, 'appendActivity').mockRejectedValueOnce(new Error('Activity unavailable.'));

	await expect(act('apply')).rejects.toThrow('Activity unavailable.');

	expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(original);
	expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory);
	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		state: 'pending',
		appliedVersionId: null,
		appliedChecksum: null,
		appliedAction: null,
		appliedActorId: null,
	});
	expect(await suggestions.getActivity(suggestion.id)).toHaveLength(1);
});

it('resolves concurrent apply and discard actions to one terminal state', async () => {
	const { original, graph, suggestion, act } = await fixture();
	const beforeHistory = await history.countBy({ workflowId: original.id });

	const outcomes = await Promise.allSettled([act('apply'), act('discard')]);
	const stored = await suggestions.findOneByOrFail({ id: suggestion.id });
	const saved = await workflows.findOneByOrFail({ id: original.id });
	expect(stored.state).toBe('closed');
	expect(['applied', 'discarded']).toContain(stored.closedReason);
	expect(outcomes[1].status).toBe('fulfilled');
	for (const outcome of outcomes) {
		if (outcome.status === 'rejected') expect(outcome.reason).toBeInstanceOf(ConflictError);
		else expect(outcome.value.closedReason).toBe(stored.closedReason);
	}
	expect((await suggestions.getActivity(suggestion.id)).map(({ action }) => action)).toEqual([
		'submitted',
		stored.closedReason,
	]);
	expect(saved.nodes).toEqual(stored.closedReason === 'applied' ? graph.nodes : original.nodes);
	expect(await history.countBy({ workflowId: original.id })).toBe(
		beforeHistory + (stored.closedReason === 'applied' ? 1 : 0),
	);
	expect(saved.activeVersionId).toBe(original.activeVersionId);
});

it.skipIf(process.env.DB_TYPE !== 'postgresdb')(
	'rolls back Apply when another connection discards the suggestion before it closes',
	async () => {
		const { original, suggestion, user, act } = await fixture();
		const beforeHistory = await history.countBy({ workflowId: original.id });
		const peer = await new DataSource({
			...Container.get(DataSource).options,
			synchronize: false,
			migrationsRun: false,
			dropSchema: false,
		}).initialize();
		const closePending = suggestions.closePending.bind(suggestions);
		vi.spyOn(suggestions, 'closePending').mockImplementationOnce(async (...args) => {
			await peer.transaction(async (manager) => {
				await manager.query("SET LOCAL lock_timeout = '250ms'");
				await manager.update(
					WorkflowSuggestion,
					{ id: suggestion.id, state: 'pending' },
					{
						state: 'closed',
						closedReason: 'discarded',
						closedAt: new Date(),
					},
				);
				await manager.save(
					manager.create(WorkflowSuggestionActivity, {
						suggestionId: suggestion.id,
						action: 'discarded',
						author: 'human',
						actorId: user.id,
					}),
				);
			});
			return await closePending(...args);
		});
		try {
			await expect(act('apply')).rejects.toThrow('The suggestion has already closed.');
			expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
				closedReason: 'discarded',
				appliedVersionId: null,
			});
			expect(await workflows.findOneByOrFail({ id: original.id })).toEqual(original);
			expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory);
			expect((await suggestions.getActivity(suggestion.id)).map(({ action }) => action)).toEqual([
				'submitted',
				'discarded',
			]);
		} finally {
			await peer.destroy();
		}
	},
);

it('rejects an intervening edit and closes the suggestion on the next action', async () => {
	const { user, original, graph, suggestion, act } = await fixture();
	const editorNodes = original.nodes.map((node) => ({
		...node,
		position: [300, 300] as [number, number],
	}));
	const prepared = createDeferredPromise();
	const resume = createDeferredPromise();
	vi.spyOn(Container.get(ExternalHooks), 'run').mockImplementation(async (name, parameters) => {
		if (name !== 'workflow.update') return;
		const update = parameters?.[0] as WorkflowEntity;
		if (update.nodes[0].position[0] !== graph.nodes[0].position[0]) return;
		prepared.resolve();
		await resume.promise;
	});
	const beforeHistory = await history.countBy({ workflowId: original.id });
	const apply = act('apply');
	const rejected = expect(apply).rejects.toThrow('no longer matches');
	await prepared.promise;
	try {
		const editorSave = await workflowService.update(
			user,
			Object.assign(new WorkflowEntity(), {
				nodes: editorNodes,
				connections: original.connections,
			}),
			original.id,
			{ expectedChecksum: await calculateWorkflowChecksum(original) },
		);
		resume.resolve();
		await rejected;

		const saved = await workflows.findOneByOrFail({ id: original.id });
		expect(saved.nodes).toEqual(editorNodes);
		expect(saved.versionId).toBe(editorSave.versionId);
		expect(saved.activeVersionId).toBe(original.activeVersionId);
		expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory + 1);
		expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
			state: 'pending',
			appliedVersionId: null,
		});
		expect((await suggestions.getActivity(suggestion.id)).map(({ action }) => action)).toEqual([
			'submitted',
		]);
		expect(await act('apply')).toMatchObject({
			state: 'closed',
			closedReason: 'outdated',
		});
		expect(
			(await suggestions.getActivity(suggestion.id)).map(({ action }) => action).sort(),
		).toEqual(['outdated', 'submitted']);
	} finally {
		resume.resolve();
	}
});

it('requests normal publication of the applied version and does not repeat it', async () => {
	const { user, original, suggestion, act } = await fixture();
	const publish = vi.spyOn(workflowService, 'activateWorkflow');
	let notifiedWorkflow: WorkflowEntity | undefined;
	const notify = vi
		.spyOn(Container.get(CollaborationService), 'broadcastWorkflowUpdate')
		.mockImplementation(async (workflowId) => {
			notifiedWorkflow = await workflows.findOneByOrFail({ id: workflowId });
		});
	const detail = await act('approve-and-publish');
	const saved = await workflows.findOneByOrFail({ id: original.id });
	const beforeHistory = await history.countBy({ workflowId: original.id });

	expect(detail).toMatchObject({
		closedReason: 'applied',
		appliedVersion: { versionId: saved.versionId, action: 'approve-and-publish', actorId: user.id },
	});
	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		appliedVersionId: saved.versionId,
		appliedChecksum: detail.appliedVersion?.checksum,
		appliedAction: 'approve-and-publish',
		appliedActorId: user.id,
	});
	expect(detail.publishError).toBeUndefined();
	expect(publish).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ id: user.id }),
		original.id,
		{
			versionId: saved.versionId,
			expectedChecksum: detail.appliedVersion?.checksum,
			source: 'n8n-ai',
		},
	);
	expect(
		await Container.get(WorkflowPublicationOutboxRepository).findInFlightByWorkflowId(original.id),
	).toMatchObject({ publishedVersionId: saved.versionId });
	expect(saved.activeVersionId).toBe(saved.versionId);
	expect(notifiedWorkflow).toMatchObject({
		versionId: saved.versionId,
		activeVersionId: saved.versionId,
	});
	expect(notify).toHaveBeenCalledExactlyOnceWith(original.id, user.id);
	expect(detail).not.toHaveProperty('publication');

	await expect(act('approve-and-publish')).rejects.toBeInstanceOf(ConflictError);
	expect(publish).toHaveBeenCalledTimes(1);
	expect(notify).toHaveBeenCalledTimes(1);
	expect(await history.countBy({ workflowId: original.id })).toBe(beforeHistory);
	expect((await suggestions.getActivity(suggestion.id)).map(({ action }) => action)).toEqual([
		'submitted',
		'applied',
	]);
});

it('keeps the fix applied when the normal publication guard rejects it', async () => {
	const { user, original, suggestion, act } = await fixture();
	const publish = vi.spyOn(workflowService, 'activateWorkflow');
	const notify = vi.spyOn(Container.get(CollaborationService), 'broadcastWorkflowUpdate');
	vi.spyOn(Container.get(WorkflowPublishGuardProxy), 'assertCanPublish').mockRejectedValueOnce(
		new Error('An open review blocks publication.'),
	);

	const detail = await act('approve-and-publish');
	const saved = await workflows.findOneByOrFail({ id: original.id });
	expect(detail).toMatchObject({
		closedReason: 'applied',
		publishError: 'An open review blocks publication.',
	});
	expect(detail).not.toHaveProperty('restorationError');
	expect(saved.versionId).toBe(detail.appliedVersion?.versionId);
	expect(saved.activeVersionId).toBe(original.activeVersionId);
	expect(notify).toHaveBeenCalledExactlyOnceWith(original.id, user.id);
	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		closedReason: 'applied',
	});
	await expect(act('approve-and-publish')).rejects.toBeInstanceOf(ConflictError);
	expect(publish).toHaveBeenCalledTimes(1);
});

it('returns the applied fix and request error when publication was already queued', async () => {
	const { original, act } = await fixture();
	const activate = workflowService.activateWorkflow.bind(workflowService);
	const publish = vi
		.spyOn(workflowService, 'activateWorkflow')
		.mockImplementationOnce(async (...args) => {
			await activate(...args);
			throw new Error('Response unavailable.');
		});

	const detail = await act('approve-and-publish');
	expect(detail).toMatchObject({
		closedReason: 'applied',
		publishError: 'Response unavailable.',
	});
	expect(
		await Container.get(WorkflowPublicationOutboxRepository).findInFlightByWorkflowId(original.id),
	).toMatchObject({ publishedVersionId: detail.appliedVersion?.versionId });
	await expect(act('approve-and-publish')).rejects.toBeInstanceOf(ConflictError);
	expect(publish).toHaveBeenCalledTimes(1);
});

it('starts publication only from the request that applies the fix', async () => {
	const { original, act } = await fixture();
	const publish = vi
		.spyOn(workflowService, 'activateWorkflow')
		.mockResolvedValue(new WorkflowEntity());
	const results = await Promise.allSettled([
		act('approve-and-publish'),
		act('approve-and-publish'),
	]);
	const saved = await workflows.findOneByOrFail({ id: original.id });
	expect(results.some(({ status }) => status === 'fulfilled')).toBe(true);
	for (const result of results) {
		if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(ConflictError);
		else expect(result.value.appliedVersion?.versionId).toBe(saved.versionId);
	}
	expect(publish).toHaveBeenCalledTimes(1);
});

it('returns the applied fix when the editor notification fails after publication', async () => {
	const { original, act } = await fixture();
	const publish = vi.spyOn(workflowService, 'activateWorkflow');
	vi.spyOn(Container.get(CollaborationService), 'broadcastWorkflowUpdate').mockRejectedValueOnce(
		new Error('Editor notification unavailable.'),
	);

	const detail = await act('approve-and-publish');
	expect(detail).toMatchObject({
		closedReason: 'applied',
	});
	expect(detail.publishError).toBeUndefined();
	expect(
		await Container.get(WorkflowPublicationOutboxRepository).findInFlightByWorkflowId(original.id),
	).toMatchObject({ publishedVersionId: detail.appliedVersion?.versionId });
	expect(publish).toHaveBeenCalledTimes(1);
});

it('reverts and reapplies the review schema before suggestions are created', async () => {
	const db = Container.get(DataSource);
	[...postgresMigrations, ...sqliteMigrations].forEach(wrapMigration);
	const migration = db.migrations.find(
		({ constructor }) => constructor.name === 'AddWorkflowSuggestionReviewState1791374893870',
	);
	if (!migration) throw new Error('The workflow suggestion review migration is not registered.');
	const runMigration = async (target: MigrationInterface, direction: 'up' | 'down') => {
		const migrationRunner = db.createQueryRunner();
		let beforeMigrationCalled = false;
		let transactionStarted = false;
		try {
			if (direction === 'up' || target.withFKsDisabled === true) {
				await migrationRunner.beforeMigration();
				beforeMigrationCalled = true;
			}
			await migrationRunner.startTransaction();
			transactionStarted = true;
			await target[direction](migrationRunner);
			await migrationRunner.commitTransaction();
			transactionStarted = false;
			if (beforeMigrationCalled) {
				await migrationRunner.afterMigration();
				beforeMigrationCalled = false;
			}
		} catch (error) {
			if (transactionStarted && migrationRunner.isTransactionActive) {
				try {
					await migrationRunner.rollbackTransaction();
				} catch {}
			}
			if (beforeMigrationCalled) {
				try {
					await migrationRunner.afterMigration();
				} catch {}
			}
			throw error;
		} finally {
			await migrationRunner.release();
		}
	};
	const runner = db.createQueryRunner();
	const columns = [
		'resultKind',
		'appliedVersionId',
		'appliedChecksum',
		'appliedAction',
		'appliedActorId',
	];
	try {
		await runMigration(migration, 'down');
		try {
			for (const column of columns) {
				expect(await runner.hasColumn(suggestions.metadata.tablePath, column)).toBe(false);
			}
		} finally {
			await runMigration(migration, 'up');
		}
		for (const column of columns) {
			expect(await runner.hasColumn(suggestions.metadata.tablePath, column)).toBe(true);
		}
		expect(await runner.hasColumn(suggestions.metadata.tablePath, 'appliedVersion')).toBe(false);
	} finally {
		await runner.release();
	}

	const { suggestion } = await fixture();
	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		resultKind: 'fix_ready',
		appliedVersionId: null,
		appliedChecksum: null,
		appliedAction: null,
		appliedActorId: null,
	});
	await expect(
		suggestions.update(suggestion.id, { resultKind: 'invalid' as never }),
	).rejects.toThrow();
	await expect(suggestions.update(suggestion.id, { resultKind: null as never })).rejects.toThrow();
	await expect(
		suggestions.update(suggestion.id, { appliedAction: 'invalid' as never }),
	).rejects.toThrow();
});

it('keeps the applied receipt after its actor and workflow history are deleted', async () => {
	const { user, original, project, suggestion, act } = await fixture();
	const actor = await createAdmin();
	const detail = await act('apply', actor);
	const saved = await workflows.findOneByOrFail({ id: original.id });
	await workflowService.update(
		user,
		Object.assign(new WorkflowEntity(), { nodes: original.nodes }),
		original.id,
		{ expectedChecksum: await calculateWorkflowChecksum(saved) },
	);

	await Container.get(UserRepository).delete(actor.id);
	await history.delete({ versionId: saved.versionId });

	expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
		appliedVersionId: saved.versionId,
		appliedActorId: actor.id,
	});
	expect(
		(await suggestionService.getProposal(user, project.id, original.id, suggestion.id))
			.appliedVersion,
	).toEqual(detail.appliedVersion);
	expect(await suggestions.getActivity(suggestion.id)).toContainEqual(
		expect.objectContaining({ action: 'applied', author: 'human', actorId: null }),
	);
});

it('keeps human activity when its actor is deleted', async () => {
	const { suggestion } = await fixture();
	const actor = await createUser();
	const activity = Container.get(DataSource).getRepository(WorkflowSuggestionActivity);
	await activity.save(
		activity.create({
			suggestionId: suggestion.id,
			action: 'discarded',
			author: 'human',
			actorId: actor.id,
		}),
	);

	await Container.get(UserRepository).delete(actor.id);

	expect(
		await activity.findOneByOrFail({ suggestionId: suggestion.id, action: 'discarded' }),
	).toMatchObject({
		author: 'human',
		actorId: null,
	});
	expect(await suggestions.findOneBy({ id: suggestion.id })).not.toBeNull();
});

describe('workflow mutation hooks', () => {
	beforeAll(() => {
		// Isolate the hooks so an event listener cannot hide a missing hook call.
		const relay = new WorkflowSuggestionEventRelay(
			new EventService(),
			suggestionService,
			Container.get(Logger),
		);
		Container.get(WorkflowMutationHooksProxy).registerProvider(relay);
	});

	it.each([
		{ action: 'publish', useOutbox: true },
		{ action: 'publish', useOutbox: false },
		{ action: 'archive', useOutbox: true },
		{ action: 'archive', useOutbox: false },
	])(
		'closes a pending suggestion before $action returns (outbox: $useOutbox)',
		async ({ action, useOutbox }) => {
			const { user, original, suggestion } = await fixture();
			Container.get(GlobalConfig).workflows.useWorkflowPublicationService = useOutbox;

			if (action === 'publish') {
				await workflowService.activateWorkflow(user, original.id);
			} else {
				await workflowService.archive(user, original.id);
			}

			expect(await suggestions.findOneByOrFail({ id: suggestion.id })).toMatchObject({
				state: 'closed',
				closedReason: 'outdated',
			});
			expect((await suggestions.getActivity(suggestion.id)).map(({ action }) => action)).toEqual([
				'submitted',
				'outdated',
			]);
		},
	);
});

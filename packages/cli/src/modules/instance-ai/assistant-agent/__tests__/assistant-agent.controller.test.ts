import {
	AssistantAgentFeedbackRequestDto,
	AssistantAgentTargetRequestDto,
	AssistantDismissContextKeyRequestDto,
	AssistantPreferenceCardEditRequestDto,
	AssistantPreferenceCardUndoRequestDto,
	AssistantSetupCredentialMetadataRequestDto,
	AssistantThreadTabsRequestDto,
	type AiPreferenceDto,
	type AssistantPreferenceCard,
	InstanceAiPersistPendingAgentRequest,
	type AssistantAgentTargetsState,
	type AssistantThreadTabsState,
} from '@n8n/api-types';
import type { AuthenticatedRequest, User } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import type { SystemAgentThreadMetadataService } from '@/modules/agents/system-agents/system-agent-thread-metadata.service';

import { AssistantAgentController } from '../assistant-agent.controller';
import type { AssistantAgentFeedbackService } from '../assistant-agent-feedback.service';
import type { AssistantAgentTargetsService } from '../assistant-agent-targets.service';
import type { AssistantPreferenceCardsService } from '../assistant-preference-cards.service';
import type { AssistantThreadCreditsService } from '../assistant-thread-credits.service';
import type { AssistantThreadTabsService } from '../assistant-thread-tabs.service';

const THREAD_ID = 'thread-1';

describe('AssistantAgentController', () => {
	const threadTabs = mock<AssistantThreadTabsService>();
	const threadCredits = mock<AssistantThreadCreditsService>();
	const agentTargets = mock<AssistantAgentTargetsService>();
	const preferenceCards = mock<AssistantPreferenceCardsService>();
	const feedback = mock<AssistantAgentFeedbackService>();
	const threadMetadata = mock<SystemAgentThreadMetadataService>();
	const controller = new AssistantAgentController(
		threadTabs,
		threadCredits,
		agentTargets,
		preferenceCards,
		feedback,
		threadMetadata,
	);

	const user = mock<User>({ id: 'user-1' });
	const req = mock<AuthenticatedRequest>({ user });
	const res = mock<Response>();

	const state: AssistantThreadTabsState = {
		tabs: [{ type: 'workflow', id: 'wf-1', name: 'Sync' }],
		closedTabs: [],
		activeTab: { type: 'workflow', id: 'wf-1' },
		previewOpen: true,
	};

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('serves the routes under /assistant with the instanceAi:message scope', () => {
		const registry = Container.get(ControllerRegistryMetadata);
		const metadata = registry.getControllerMetadata(
			AssistantAgentController as unknown as Parameters<typeof registry.getControllerMetadata>[0],
		);

		expect(metadata.basePath).toBe('/assistant');
		const paths = {
			getThreadTabs: '/threads/:threadId/tabs',
			saveThreadTabs: '/threads/:threadId/tabs',
			getAgentTargets: '/threads/:threadId/agent-targets',
			bindAgentTarget: '/threads/:threadId/agent-target',
			persistPendingAgent: '/threads/:threadId/agent',
			getPreferenceCards: '/threads/:threadId/preference-cards',
			undoPreference: '/threads/:threadId/preferences/:preferenceId/undo',
			editPreference: '/threads/:threadId/preferences/:preferenceId/edit',
			submitFeedback: '/threads/:threadId/feedback',
			dismissContextKey: '/threads/:threadId/dismissed-context-keys',
		};
		for (const [handler, path] of Object.entries(paths)) {
			expect(metadata.routes.get(handler)?.path).toBe(path);
			expect(metadata.routes.get(handler)?.accessScope).toEqual({
				scope: 'instanceAi:message',
				globalOnly: true,
			});
		}
		expect(metadata.routes.get('getThreadCredits')?.path).toBe('/threads/:threadId/credits');
		expect(metadata.routes.get('getThreadCredits')?.accessScope).toEqual({
			scope: 'instanceAi:message',
			globalOnly: true,
		});
	});

	describe('getThreadCredits', () => {
		it('returns the credit total of the thread', async () => {
			threadCredits.getTotal.mockResolvedValue(2.5);

			await expect(controller.getThreadCredits(req, res, THREAD_ID)).resolves.toEqual({
				creditsUsed: 2.5,
			});
			expect(threadCredits.getTotal).toHaveBeenCalledWith(user, THREAD_ID);
		});

		it('returns null before the first claim', async () => {
			threadCredits.getTotal.mockResolvedValue(undefined);

			await expect(controller.getThreadCredits(req, res, THREAD_ID)).resolves.toEqual({
				creditsUsed: null,
			});
		});

		it('rejects a thread that the user cannot use', async () => {
			threadCredits.getTotal.mockRejectedValue(new NotFoundError('Session not found'));

			await expect(controller.getThreadCredits(req, res, THREAD_ID)).rejects.toThrow(NotFoundError);
		});
	});

	describe('preference cards', () => {
		const card: AssistantPreferenceCard = {
			toolCallId: 'tc-1',
			preferenceId: 'pref-1',
			state: 'undone',
		};

		it('returns the stored cards of the thread', async () => {
			preferenceCards.getCards.mockResolvedValue({ 'tc-1': card });

			await expect(controller.getPreferenceCards(req, res, THREAD_ID)).resolves.toEqual({
				cards: { 'tc-1': card },
			});
			expect(preferenceCards.getCards).toHaveBeenCalledWith(user, THREAD_ID);
		});

		it('undoes the preference of a card and returns the stored card', async () => {
			preferenceCards.undo.mockResolvedValue(card);
			const payload = new AssistantPreferenceCardUndoRequestDto({ toolCallId: 'tc-1' });

			await expect(
				controller.undoPreference(req, res, THREAD_ID, 'pref-1', payload),
			).resolves.toEqual({ card });
			expect(preferenceCards.undo).toHaveBeenCalledWith(user, THREAD_ID, 'pref-1', payload);
		});

		it('edits the preference of a card and returns the row and the stored card', async () => {
			const response = {
				preference: mock<AiPreferenceDto>({ id: 'pref-1' }),
				card: { ...card, state: 'edited' as const, content: 'Short replies.' },
			};
			preferenceCards.edit.mockResolvedValue(response);
			const payload = new AssistantPreferenceCardEditRequestDto({
				toolCallId: 'tc-1',
				content: 'Short replies.',
			});

			await expect(controller.editPreference(req, res, THREAD_ID, 'pref-1', payload)).resolves.toBe(
				response,
			);
			expect(preferenceCards.edit).toHaveBeenCalledWith(user, THREAD_ID, 'pref-1', payload);
		});

		it('rejects a thread that the user cannot use', async () => {
			preferenceCards.getCards.mockRejectedValue(new NotFoundError('Session not found'));

			await expect(controller.getPreferenceCards(req, res, THREAD_ID)).rejects.toThrow(
				NotFoundError,
			);
		});
	});

	describe('getThreadTabs', () => {
		it('returns the stored tabs of the user', async () => {
			threadTabs.getState.mockResolvedValue(state);

			await expect(controller.getThreadTabs(req, res, THREAD_ID)).resolves.toEqual({ state });
			expect(threadTabs.getState).toHaveBeenCalledWith(user, THREAD_ID);
		});

		// The thread metadata service runs the access checks of the thread routes.
		it('rejects a thread that the user cannot use', async () => {
			threadTabs.getState.mockRejectedValue(new NotFoundError('Session not found'));

			await expect(controller.getThreadTabs(req, res, THREAD_ID)).rejects.toThrow(NotFoundError);
		});
	});

	describe('saveThreadTabs', () => {
		it('stores the tabs of the user', async () => {
			const payload = new AssistantThreadTabsRequestDto(state);

			await expect(controller.saveThreadTabs(req, res, THREAD_ID, payload)).resolves.toEqual({
				state,
			});
			expect(threadTabs.saveState).toHaveBeenCalledWith(user, THREAD_ID, state);
		});

		it('rejects a thread that the user cannot use', async () => {
			threadTabs.saveState.mockRejectedValue(new NotFoundError('Session not found'));

			await expect(
				controller.saveThreadTabs(req, res, THREAD_ID, new AssistantThreadTabsRequestDto(state)),
			).rejects.toThrow(NotFoundError);
		});
	});

	describe('setup credentials', () => {
		const choice = { 'instanceAiSetupCredentialSelection:wf-1:credential:slackApi': { id: 'c' } };
		const metadata = { assistantTabs: { tabs: [] }, ...choice };

		it('returns only the setup keys of the thread metadata', async () => {
			threadMetadata.readThread.mockResolvedValue({ projectId: 'project-1', metadata });

			await expect(controller.getSetupCredentials(req, res, THREAD_ID)).resolves.toEqual({
				metadata: choice,
			});
		});

		it('merges new choices into the stored metadata of the Assistant thread', async () => {
			const older = { 'instanceAiSetupCredentialSelection:wf-1:credential:notionApi': { id: 'n' } };
			threadMetadata.patch.mockImplementation(async (_agent, _user, _thread, change) =>
				change({ assistantTabs: { tabs: [] }, ...older }),
			);
			const payload = new AssistantSetupCredentialMetadataRequestDto({ metadata: choice });

			await expect(controller.saveSetupCredentials(req, res, THREAD_ID, payload)).resolves.toEqual({
				metadata: { ...older, ...choice },
			});
			expect(threadMetadata.patch).toHaveBeenCalledWith(
				'assistant',
				user,
				THREAD_ID,
				expect.any(Function),
			);
		});

		it('refuses metadata keys that the setup panel does not own', () => {
			expect(AssistantSetupCredentialMetadataRequestDto.safeParse({ metadata }).success).toBe(
				false,
			);
		});
	});

	describe('dismissContextKey', () => {
		const payload = new AssistantDismissContextKeyRequestDto({ key: 'post-publish:wf-1' });
		const runChange = (current: unknown) => {
			let next: unknown;
			threadMetadata.update.mockImplementation(async (_agent, _user, _thread, _key, change) => {
				next = change(current);
			});
			return async () => {
				await controller.dismissContextKey(req, res, THREAD_ID, payload);
				return next;
			};
		};

		it('adds the key to the dismissed keys of the Assistant thread', async () => {
			const next = await runChange(['test-agent:agent-1'])();

			expect(next).toEqual(['test-agent:agent-1', 'post-publish:wf-1']);
			expect(threadMetadata.update).toHaveBeenCalledWith(
				'assistant',
				user,
				THREAD_ID,
				'dismissedContextKeys',
				expect.any(Function),
			);
		});

		it('starts a new list when the thread has no valid dismissed keys', async () => {
			await expect(runChange({ broken: true })()).resolves.toEqual(['post-publish:wf-1']);
		});

		it('writes nothing when the key is already dismissed', async () => {
			await expect(runChange(['post-publish:wf-1'])()).resolves.toBeUndefined();
		});

		it('refuses an empty key', () => {
			expect(AssistantDismissContextKeyRequestDto.safeParse({ key: '' }).success).toBe(false);
		});
	});

	describe('agent targets', () => {
		const targets: AssistantAgentTargetsState = {
			bound: { agentId: 'agent-1', projectId: 'project-1', name: 'Triage' },
			pending: null,
			targets: [],
			previewSession: null,
		};

		it('returns the agent targets of the thread', async () => {
			agentTargets.getState.mockResolvedValue(targets);

			await expect(controller.getAgentTargets(req, res, THREAD_ID)).resolves.toEqual({ targets });
			expect(agentTargets.getState).toHaveBeenCalledWith(user, THREAD_ID);
		});

		it('binds the agent of the payload', async () => {
			agentTargets.bind.mockResolvedValue(targets);
			const payload = new AssistantAgentTargetRequestDto({
				agentId: 'agent-1',
				projectId: 'project-1',
				name: 'Triage',
			});

			await expect(controller.bindAgentTarget(req, res, THREAD_ID, payload)).resolves.toEqual({
				targets,
			});
			expect(agentTargets.bind).toHaveBeenCalledWith(user, THREAD_ID, {
				agentId: 'agent-1',
				projectId: 'project-1',
				name: 'Triage',
			});
		});

		it('saves the pending agent with the push ref of the request', async () => {
			const result = { agent: mock(), targets };
			agentTargets.persistPendingAgent.mockResolvedValue(
				result as Awaited<ReturnType<AssistantAgentTargetsService['persistPendingAgent']>>,
			);
			const payload = new InstanceAiPersistPendingAgentRequest({
				projectId: 'project-1',
				agentId: 'a1b2c3d4e5f6g7h8',
				name: 'New agent',
			});
			const pushReq = mock<AuthenticatedRequest>({ user, headers: { 'push-ref': 'push-1' } });

			await expect(controller.persistPendingAgent(pushReq, res, THREAD_ID, payload)).resolves.toBe(
				result,
			);
			expect(agentTargets.persistPendingAgent).toHaveBeenCalledWith(
				user,
				THREAD_ID,
				payload,
				'push-1',
			);
		});
	});

	describe('submitFeedback', () => {
		const payload = new AssistantAgentFeedbackRequestDto({ executionId: 'exec-1', rating: 'up' });

		it('sends the rating of the turn', async () => {
			await expect(controller.submitFeedback(req, res, THREAD_ID, payload)).resolves.toEqual({
				ok: true,
			});
			expect(feedback.submit).toHaveBeenCalledWith(user, THREAD_ID, payload);
		});

		it('rejects a thread that the user cannot use', async () => {
			feedback.submit.mockRejectedValue(new NotFoundError('Session not found'));

			await expect(controller.submitFeedback(req, res, THREAD_ID, payload)).rejects.toThrow(
				NotFoundError,
			);
		});
	});
});

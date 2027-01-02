import { UNPUBLISHED_WORKFLOWS_REMINDER_CONTEXT_OPEN_TAG } from '../../internal-messages';
import { loadReplayedMessages, type AgentDbMessage, type BuiltMemory } from '@n8n/agents';
import {
	INSTANCE_AI_APP_TARGETS_METADATA_KEY,
	INSTANCE_AI_MCP_SERVER_TARGET_METADATA_KEY,
	INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY,
} from '@n8n/api-types';
import { AI_PREFERENCES_CLEARED_BLOCK, renderAiPreferencesBlock } from '@n8n/backend-services';
import { Person, ServiceAccount, type User } from '@n8n/db';
import type { Mock } from 'vitest';

import {
	APPROVAL_MODE_OPEN_TAG,
	buildAppTargetsBlock,
	buildMcpServerTargetBlock,
	buildThreadArtifactsBlock,
	buildThreadContextBlock,
} from '../../internal-messages';
import type { AssistantTurnEnvironment } from '../assistant-turn-environment.factory';
import type { AssistantRunningTask } from '../assistant-turn-runtime';
// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { resolveUnpublishedWorkflowsReminderHandoff } from '../../unpublished-workflows-reminder/unpublished-workflows-reminder-handoff';

vi.mock('../../unpublished-workflows-reminder/unpublished-workflows-reminder-handoff', () => ({
	resolveUnpublishedWorkflowsReminderHandoff: vi.fn(),
}));
// EOF Experiment cleanup
import {
	AssistantTurnInputBuilder,
	OPENED_METADATA_KEY,
	type AiPreferencesTurn,
} from '../assistant-turn-input.builder';

type ThreadMemoryMock = {
	getMessages: Mock;
	getCursor: Mock;
	getActiveObservationLog: Mock;
	getMessagesForObservationScope: Mock;
	getResumeState: Mock;
};

/** The resume state the runtime saves when it replaces the history up to `messageId` with notes. */
function resumeAt(messageId: string, at: Date) {
	return {
		observationScopeId: 'thread-1',
		resumeFrom: { lastObservedMessageId: messageId, lastObservedAt: at },
		resumeNotes: 'Notes.',
		lastRequestTokens: null,
		lastModelId: null,
	};
}

/** Places a stored message before the resume point that the tests save at 2026-09-01. */
const beforeResume = { id: 'message-0', createdAt: new Date('2026-08-01T00:00:00.000Z') };

/** A thread memory with an observation log, so the replay reads the post-resume window. */
function createThreadMemory(): ThreadMemoryMock {
	return {
		getMessages: vi.fn().mockResolvedValue([]),
		getCursor: vi.fn().mockResolvedValue(null),
		getActiveObservationLog: vi.fn().mockResolvedValue([]),
		getMessagesForObservationScope: vi.fn().mockResolvedValue([]),
		getResumeState: vi.fn().mockResolvedValue(null),
		...Object.fromEntries(
			[
				'saveResumeState',
				'commitObservationLogBatch',
				'appendObservationLogEntries',
				'getObservationLog',
				'dropObservationLogEntries',
				'supersedeObservationLogEntries',
				'applyObservationLogReflection',
			].map((method) => [method, vi.fn()]),
		),
	};
}

async function loadHistory(memory: ThreadMemoryMock): Promise<AgentDbMessage[]> {
	return await loadReplayedMessages(
		memory as unknown as BuiltMemory,
		{ threadId: 'thread-1', resourceId: 'user-1' },
		{ observationalMemory: true },
	);
}

describe('AssistantTurnInputBuilder — resolveThreadArtifactsTurn', () => {
	type Context = {
		artifacts: Array<{ type: 'workflow'; id: string; name?: string; executionId?: string }>;
		activeId?: string;
	};
	type Internals = {
		resolveThreadArtifactsTurn: (
			threadId: string,
			context: Context | undefined,
			attachments: Array<{ type: 'workflow'; id: string; name: string }>,
			loadHistory: () => Promise<unknown[]>,
		) => Promise<string>;
		agentMemory: ThreadMemoryMock;
		logger: { warn: Mock };
	};

	function createService(): Internals {
		const service = Object.create(AssistantTurnInputBuilder.prototype) as unknown as Internals;
		service.agentMemory = createThreadMemory();
		service.logger = { warn: vi.fn() };
		return service;
	}

	const digest = { type: 'workflow' as const, id: 'wf-1', name: 'Digest' };
	const report = { type: 'workflow' as const, id: 'wf-2', name: 'Report' };
	const storedUserTurn = (block: string) => ({
		role: 'user',
		content: [buildThreadContextBlock(['Ambient context.', block]), 'Change it'].join('\n\n'),
	});

	async function resolve(
		service: Internals,
		context: Context | undefined,
		attachments: Array<{ type: 'workflow'; id: string; name: string }> = [],
	) {
		return await service.resolveThreadArtifactsTurn(
			'thread-1',
			context,
			attachments,
			async () => await loadHistory(service.agentMemory),
		);
	}

	it('sends nothing when the client sent no tabs', async () => {
		expect(await resolve(createService(), undefined)).toBe('');
	});

	it('sends the tabs when the history has no tabs block', async () => {
		const block = await resolve(createService(), { artifacts: [digest], activeId: 'wf-1' });

		expect(block).toContain('<thread-artifacts>');
		expect(block).toContain('(id: `wf-1`) [current]');
	});

	it('does not send the tabs again when they have not changed, also after a reorder', async () => {
		const service = createService();
		const earlier = buildThreadArtifactsBlock({ artifacts: [digest, report], activeId: 'wf-1' });
		service.agentMemory.getMessages.mockResolvedValue([storedUserTurn(earlier)]);

		expect(await resolve(service, { artifacts: [digest, report], activeId: 'wf-1' })).toBe('');
		expect(await resolve(service, { artifacts: [report, digest], activeId: 'wf-1' })).toBe('');
	});

	it('sends the tabs when a tab closed or the active tab changed', async () => {
		const service = createService();
		const earlier = buildThreadArtifactsBlock({ artifacts: [digest, report], activeId: 'wf-1' });
		service.agentMemory.getMessages.mockResolvedValue([storedUserTurn(earlier)]);

		expect(await resolve(service, { artifacts: [digest], activeId: 'wf-1' })).toContain(
			'Workflow "Digest"',
		);
		expect(await resolve(service, { artifacts: [digest, report], activeId: 'wf-2' })).toContain(
			'(id: `wf-2`) [current]',
		);
	});

	it('sends the tabs when the preview of a tab shows a new run', async () => {
		const service = createService();
		const firstRun = { artifacts: [{ ...digest, executionId: 'exec-1' }], activeId: 'wf-1' };
		const earlier = buildThreadArtifactsBlock(firstRun);
		service.agentMemory.getMessages.mockResolvedValue([storedUserTurn(earlier)]);

		expect(await resolve(service, firstRun)).toBe('');
		expect(
			await resolve(service, {
				artifacts: [{ ...digest, executionId: 'exec-2' }],
				activeId: 'wf-1',
			}),
		).toContain('currently viewing its execution `exec-2`');
	});

	it('says no tabs are open once, then not again while nothing changes', async () => {
		const service = createService();
		const noTabs = await resolve(service, { artifacts: [] });
		expect(noTabs).toContain('The user has no tabs open in this conversation’s preview.');

		service.agentMemory.getMessages.mockResolvedValue([storedUserTurn(noTabs)]);
		expect(await resolve(service, { artifacts: [] })).toBe('');
	});

	it('says no tabs are open after a block that listed tabs or only an editor hand-off', async () => {
		const service = createService();
		service.agentMemory.getMessages.mockResolvedValue([
			storedUserTurn(buildThreadArtifactsBlock({ artifacts: [digest] })),
		]);
		expect(await resolve(service, { artifacts: [] })).toContain('no tabs open');

		const handoffOnly = buildThreadArtifactsBlock({ artifacts: [] }, [
			{ type: 'workflow' as const, id: 'wf-9', name: 'Handed off' },
		]);
		service.agentMemory.getMessages.mockResolvedValue([storedUserTurn(handoffOnly)]);
		expect(await resolve(service, { artifacts: [] })).toContain('no tabs open');
	});

	it('says no tabs are open again when the same block was compacted out of the replay window', async () => {
		const service = createService();
		// The full history has the same block, so only a replay-window read sends it again.
		service.agentMemory.getMessages.mockResolvedValue([
			{ ...storedUserTurn(buildThreadArtifactsBlock({ artifacts: [] })), ...beforeResume },
		]);
		service.agentMemory.getCursor.mockResolvedValue({
			lastObservedAt: new Date('2026-09-01T00:00:00.000Z'),
			lastObservedMessageId: 'message-1',
		});
		service.agentMemory.getActiveObservationLog.mockResolvedValue([{ id: 'observation-1' }]);
		service.agentMemory.getResumeState.mockResolvedValue(
			resumeAt('message-1', new Date('2026-09-01T00:00:00.000Z')),
		);
		service.agentMemory.getMessagesForObservationScope.mockResolvedValue([]);

		expect(await resolve(service, { artifacts: [] })).toContain('no tabs open');
	});

	it('always sends a block that carries an editor hand-off', async () => {
		const service = createService();
		const attachments = [{ type: 'workflow' as const, id: 'wf-1', name: 'Digest' }];
		const earlier = buildThreadArtifactsBlock({ artifacts: [digest] }, attachments);
		service.agentMemory.getMessages.mockResolvedValue([storedUserTurn(earlier)]);

		expect(await resolve(service, { artifacts: [digest] }, attachments)).toBe(earlier);
	});

	it('sends the tabs again when the earlier block was compacted out of the replay window', async () => {
		const service = createService();
		service.agentMemory.getMessages.mockResolvedValue([
			{ ...storedUserTurn(buildThreadArtifactsBlock({ artifacts: [digest] })), ...beforeResume },
		]);
		service.agentMemory.getCursor.mockResolvedValue({
			lastObservedAt: new Date('2026-09-01T00:00:00.000Z'),
			lastObservedMessageId: 'message-1',
		});
		service.agentMemory.getActiveObservationLog.mockResolvedValue([{ id: 'observation-1' }]);
		service.agentMemory.getResumeState.mockResolvedValue(
			resumeAt('message-1', new Date('2026-09-01T00:00:00.000Z')),
		);
		service.agentMemory.getMessagesForObservationScope.mockResolvedValue([]);

		expect(await resolve(service, { artifacts: [digest] })).toContain('Workflow "Digest"');
	});

	it('sends the tabs when the history cannot be read', async () => {
		const service = createService();
		service.agentMemory.getMessages.mockRejectedValue(new Error('database is locked'));

		expect(await resolve(service, { artifacts: [] })).toContain('no tabs open');
		expect(service.logger.warn).toHaveBeenCalled();
	});
});

describe('AssistantTurnInputBuilder — resolveAppTargetsBlock', () => {
	type Internals = {
		resolveAppTargetsBlock: (
			context: { appService?: { getApp: Mock } },
			metadata: Record<string, unknown>,
		) => Promise<string>;
	};

	const builder = Object.create(AssistantTurnInputBuilder.prototype) as unknown as Internals;
	const [first, missing, pending] = [1, 2, 3].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
	const metadata = {
		[INSTANCE_AI_APP_TARGETS_METADATA_KEY]: [
			{ appId: first, projectId: 'project-1' },
			{ appId: missing, projectId: 'project-1' },
		],
		[INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY]: { appId: pending, projectId: 'project-1' },
	};

	it('sends nothing without the app service', async () => {
		expect(await builder.resolveAppTargetsBlock({}, metadata)).toBe('');
	});

	it('lists the apps that still exist and the pending app', async () => {
		const getApp = vi.fn(async (appId: string) => {
			if (appId === missing) throw new Error('Not found');
			return { id: appId, name: 'Orders' };
		});

		const block = await builder.resolveAppTargetsBlock({ appService: { getApp } }, metadata);

		expect(block).toBe(buildAppTargetsBlock([{ id: first, name: 'Orders' }], true));
	});
});

describe('AssistantTurnInputBuilder — resolveMcpServerTargetBlock', () => {
	type Internals = {
		resolveMcpServerTargetBlock: (
			context: { customMcpServerService?: { getServer: Mock } },
			metadata: Record<string, unknown>,
		) => Promise<string>;
	};

	const builder = Object.create(AssistantTurnInputBuilder.prototype) as unknown as Internals & {
		logger: { warn: Mock };
	};
	builder.logger = { warn: vi.fn() };
	const serverId = '00000000-0000-4000-8000-000000000011';
	const metadata = {
		[INSTANCE_AI_MCP_SERVER_TARGET_METADATA_KEY]: {
			serverId,
			projectId: 'project-1',
			name: 'Old name',
		},
	};

	it('sends nothing when the thread works on no server', async () => {
		const getServer = vi.fn();

		expect(
			await builder.resolveMcpServerTargetBlock({ customMcpServerService: { getServer } }, {}),
		).toBe('');
		expect(getServer).not.toHaveBeenCalled();
	});

	it('names the server with its current name', async () => {
		const getServer = vi
			.fn()
			.mockResolvedValue({ id: serverId, projectId: 'project-1', name: 'Docs' });

		const block = await builder.resolveMcpServerTargetBlock(
			{ customMcpServerService: { getServer } },
			metadata,
		);

		expect(getServer).toHaveBeenCalledWith({ serverId, projectId: 'project-1' });
		expect(block).toBe(
			buildMcpServerTargetBlock({ id: serverId, projectId: 'project-1', name: 'Docs' }),
		);
	});

	it('sends nothing when the server is gone or the service is off', async () => {
		const getServer = vi.fn().mockRejectedValue(new Error('Not found'));

		expect(
			await builder.resolveMcpServerTargetBlock(
				{ customMcpServerService: { getServer } },
				metadata,
			),
		).toBe('');
		expect(await builder.resolveMcpServerTargetBlock({}, metadata)).toBe('');
		expect(builder.logger.warn).toHaveBeenCalledTimes(1);
	});
});

describe('AssistantTurnInputBuilder — resolveAiPreferencesTurn', () => {
	type StoredMessage = { role: string; content: string };
	type Internals = {
		resolveAiPreferencesTurn: (
			user: User,
			project: { id: string; name: string; type: 'team' } | undefined,
			threadId: string,
			loadHistory: () => Promise<unknown[]>,
		) => Promise<AiPreferencesTurn>;
		aiPreferenceService: { getApplicable: Mock };
		aiPreferenceSettingsService: { isEnabled: boolean };
		agentMemory: ThreadMemoryMock;
		logger: { warn: Mock };
	};

	function createService(): Internals {
		const service = Object.create(AssistantTurnInputBuilder.prototype) as unknown as Internals;
		service.aiPreferenceService = { getApplicable: vi.fn() };
		service.aiPreferenceSettingsService = { isEnabled: true };
		service.agentMemory = createThreadMemory();
		service.logger = { warn: vi.fn() };
		return service;
	}

	async function resolvePreferences(
		service: Internals,
		project: { id: string; name: string; type: 'team' } | undefined,
	) {
		return await service.resolveAiPreferencesTurn(
			user,
			project,
			'thread-1',
			async () => await loadHistory(service.agentMemory),
		);
	}

	const applicable = {
		instance: [],
		user: [{ id: 'pref-1', content: 'Keep replies short.' }],
		projects: [
			{
				id: 'project-1',
				name: 'Marketing',
				items: [{ id: 'pref-2', content: 'Prefer HubSpot nodes.' }],
			},
		],
	};
	const none = { instance: [], user: [], projects: [] };
	const user = { id: 'user-1' } as User;
	const boundProject = { id: 'project-1', name: 'Marketing', type: 'team' as const };

	/** A persisted user turn whose leading thread-context carries `block`, as the service stores it. */
	const storedUserTurn = (
		block: string | undefined,
		text = 'Build me a digest',
	): StoredMessage => ({
		role: 'user',
		content: [buildThreadContextBlock(['Ambient context.', block]), text].join('\n\n'),
	});

	const storedSave = (ok = true, toolName = 'save_user_preference'): AgentDbMessage => ({
		id: 'save-message',
		createdAt: new Date('2026-09-01T00:00:00.000Z'),
		role: 'assistant',
		content: [
			{
				type: 'tool-call',
				toolCallId: 'save-call',
				toolName,
				input: { content: 'Use minimal node names.', scope: 'user' },
				state: 'resolved',
				output: ok
					? {
							ok: true,
							preference: { id: 'removed-pref', content: 'Use minimal node names.', scope: 'user' },
						}
					: { ok: false, reason: 'failed' },
			},
		],
	});

	it('clears a chat save removed before any preference block carried it', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockResolvedValue(none);
		service.agentMemory.getMessages.mockResolvedValue([
			storedUserTurn(undefined, 'Always use minimal node names.'),
			storedSave(),
		]);

		const turn = await resolvePreferences(service, undefined);

		expect(turn.block).toBe(AI_PREFERENCES_CLEARED_BLOCK);
		expect(turn.payload).toEqual({
			preferences: [],
			renderedLength: AI_PREFERENCES_CLEARED_BLOCK.length,
			injectedThisTurn: true,
		});
		expect(turn.noneSaved).toBeUndefined();
	});

	it('reads no preferences while they are off and sends nothing to a new thread', async () => {
		const service = createService();
		service.aiPreferenceSettingsService.isEnabled = false;
		service.agentMemory.getMessages.mockResolvedValue([storedUserTurn(undefined)]);

		const turn = await resolvePreferences(service, boundProject);

		expect(service.aiPreferenceService.getApplicable).not.toHaveBeenCalled();
		expect(turn.block).toBeUndefined();
		expect(turn.payload).toEqual({ preferences: [], renderedLength: 0, injectedThisTurn: false });
	});

	it('clears the preferences a thread carried once they are turned off', async () => {
		const service = createService();
		service.aiPreferenceSettingsService.isEnabled = false;
		service.agentMemory.getMessages.mockResolvedValue([
			storedUserTurn(renderAiPreferencesBlock(applicable)),
		]);

		const turn = await resolvePreferences(service, boundProject);

		expect(service.aiPreferenceService.getApplicable).not.toHaveBeenCalled();
		expect(turn.block).toBe(AI_PREFERENCES_CLEARED_BLOCK);
	});

	it.each([
		['other preferences remain', applicable],
		['no preferences remain', none],
	])(
		'refreshes after a removed save when %s, then reuses the refreshed block',
		async (_, preferences) => {
			const service = createService();
			service.aiPreferenceService.getApplicable.mockResolvedValue(preferences);
			const block = renderAiPreferencesBlock(preferences) ?? AI_PREFERENCES_CLEARED_BLOCK;
			const history = [storedUserTurn(block), storedSave()];
			service.agentMemory.getMessages.mockResolvedValue(history);

			const turn = await resolvePreferences(service, boundProject);

			expect(turn.block).toBe(block);
			expect(turn.payload.injectedThisTurn).toBe(true);
			expect(turn.payload.preferences.map(({ id }) => id)).not.toContain('removed-pref');
			expect(turn.noneSaved).toBeUndefined();

			service.agentMemory.getMessages.mockResolvedValue([...history, storedUserTurn(turn.block)]);
			const nextTurn = await resolvePreferences(service, boundProject);

			expect(nextTurn.block).toBeUndefined();
			expect(nextTurn.payload).toMatchObject({
				injectedThisTurn: false,
			});
			expect(nextTurn.noneSaved).toBeUndefined();
		},
	);

	it.each([
		['failed save', false, 'save_user_preference'],
		['unrelated tool', true, 'get_workflow'],
	] as const)('does not refresh for a %s', async (_, ok, toolName) => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockResolvedValue(none);
		service.agentMemory.getMessages.mockResolvedValue([
			storedUserTurn(undefined),
			storedSave(ok, toolName),
		]);

		const turn = await resolvePreferences(service, undefined);

		expect(turn.block).toBeUndefined();
		expect(turn.payload).toEqual({ preferences: [], renderedLength: 0, injectedThisTurn: false });
	});

	it('injects the block and reports it when the conversation never carried one', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockResolvedValue(applicable);

		const turn = await resolvePreferences(service, boundProject);

		expect(service.aiPreferenceService.getApplicable).toHaveBeenCalledWith(user, [boundProject]);
		expect(turn.block).toContain('<ai-preferences>');
		expect(turn.block).toContain('Preferences for project "Marketing":');
		expect(turn.block).toContain('- Keep replies short.');
		expect(turn.payload).toEqual({
			preferences: [
				{ id: 'pref-1', scope: 'user' },
				{ id: 'pref-2', scope: 'project', projectId: 'project-1', projectName: 'Marketing' },
			],
			renderedLength: turn.block?.length,
			injectedThisTurn: true,
		});
	});

	it('re-uses the previous copy when the rendered text is unchanged', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockResolvedValue(applicable);
		const block = renderAiPreferencesBlock(applicable);
		if (!block) throw new Error('expected a block');
		// A later user turn without a block must not stop the scan.
		service.agentMemory.getMessages.mockResolvedValue([
			storedUserTurn(block),
			{ role: 'assistant', content: 'Done.' },
			storedUserTurn(undefined, 'Thanks'),
		]);

		const turn = await resolvePreferences(service, boundProject);

		expect(turn.block).toBeUndefined();
		expect(turn.payload).toEqual({
			preferences: [
				{ id: 'pref-1', scope: 'user' },
				{ id: 'pref-2', scope: 'project', projectId: 'project-1', projectName: 'Marketing' },
			],
			renderedLength: block.length,
			injectedThisTurn: false,
		});
	});

	it('re-sends the block when the rendered text differs from the previous copy', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockResolvedValue(applicable);
		const olderBlock = renderAiPreferencesBlock({
			...none,
			user: [{ id: 'pref-1', content: 'Write long replies.' }],
		});
		if (!olderBlock) throw new Error('expected a block');
		service.agentMemory.getMessages.mockResolvedValue([storedUserTurn(olderBlock)]);

		const turn = await resolvePreferences(service, boundProject);

		expect(turn.block).toContain('- Keep replies short.');
		expect(turn.payload).toMatchObject({ injectedThisTurn: true });
	});

	it('marks a turn as none saved when nothing is saved and the thread carries no block', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockResolvedValue(none);

		const turn = await resolvePreferences(service, undefined);

		expect(turn.noneSaved).toBe(true);
	});

	it('does not mark a turn as none saved when preferences apply', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockResolvedValue(applicable);

		const turn = await resolvePreferences(service, boundProject);

		expect(turn.noneSaved).toBeUndefined();
	});

	it('does not mark a turn as none saved when the read fails', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockRejectedValue(new Error('db down'));

		const turn = await resolvePreferences(service, undefined);

		expect(turn.noneSaved).toBeUndefined();
	});

	it('publishes an empty payload when the read fails, without touching the history', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockRejectedValue(new Error('db down'));

		const turn = await resolvePreferences(service, undefined);

		expect(turn.block).toBeUndefined();
		expect(turn.payload).toEqual({ preferences: [], renderedLength: 0, injectedThisTurn: false });
		expect(service.agentMemory.getMessages).not.toHaveBeenCalled();
		expect(service.logger.warn).toHaveBeenCalledWith(
			'Assistant failed to read the AI preferences for this turn',
			{ userId: 'user-1', error: 'db down' },
		);
	});

	it('sends the cleared block once when every preference is gone but the thread carries one', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockResolvedValue(none);
		const block = renderAiPreferencesBlock(applicable);
		if (!block) throw new Error('expected a block');
		service.agentMemory.getMessages.mockResolvedValue([storedUserTurn(block)]);

		const turn = await resolvePreferences(service, undefined);

		expect(turn.block).toBe(AI_PREFERENCES_CLEARED_BLOCK);
		expect(turn.payload).toEqual({
			preferences: [],
			renderedLength: AI_PREFERENCES_CLEARED_BLOCK.length,
			injectedThisTurn: true,
		});

		// The cleared block obeys the same change rule: a thread that stays empty carries it once.
		service.agentMemory.getMessages.mockResolvedValue([
			storedUserTurn(block),
			storedUserTurn(AI_PREFERENCES_CLEARED_BLOCK),
		]);
		const nextTurn = await resolvePreferences(service, undefined);

		expect(nextTurn.block).toBeUndefined();
		expect(nextTurn.payload).toMatchObject({ preferences: [], injectedThisTurn: false });
		expect(nextTurn.noneSaved).toBeUndefined();
	});

	it('sends nothing and reports an empty payload when there are no preferences and never were', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockResolvedValue(none);

		const turn = await resolvePreferences(service, undefined);

		expect(turn.block).toBeUndefined();
		expect(turn.payload).toEqual({ preferences: [], renderedLength: 0, injectedThisTurn: false });
	});

	it('injects when the history read fails, because re-sending is the safe direction', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockResolvedValue(applicable);
		service.agentMemory.getMessages.mockRejectedValue(new Error('history down'));

		const turn = await resolvePreferences(service, boundProject);

		expect(turn.block).toContain('<ai-preferences>');
		expect(turn.payload).toMatchObject({ injectedThisTurn: true });
		expect(service.logger.warn).toHaveBeenCalledWith(
			'Assistant failed to read the last AI preferences block of this thread',
			{ threadId: 'thread-1', error: 'history down' },
		);
	});

	it('re-injects when the resume point has compacted the turn that carried the block', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockResolvedValue(applicable);
		const block = renderAiPreferencesBlock(applicable);
		if (!block) throw new Error('expected a block');
		// The full table still holds the block, but the model only replays the post-cursor
		// tail, where the block does not appear — so it must count as absent.
		const cursor = {
			observationScopeId: 'thread-1',
			lastObservedMessageId: 'msg-9',
			lastObservedAt: new Date('2026-09-01T00:00:00.000Z'),
		};
		service.agentMemory.getMessages.mockResolvedValue([
			{ ...storedUserTurn(block), ...beforeResume },
			{
				...storedUserTurn(undefined, 'Thanks'),
				id: 'msg-10',
				createdAt: new Date('2026-09-02T00:00:00.000Z'),
			},
		]);
		service.agentMemory.getCursor.mockResolvedValue(cursor);
		service.agentMemory.getActiveObservationLog.mockResolvedValue([{ id: 'obs-1' }]);
		service.agentMemory.getResumeState.mockResolvedValue(
			resumeAt(cursor.lastObservedMessageId, cursor.lastObservedAt),
		);

		const turn = await resolvePreferences(service, boundProject);

		expect(turn.block).toContain('<ai-preferences>');
		expect(turn.payload).toMatchObject({ injectedThisTurn: true });
		// A user-scoped thread reads through getMessages, so the resource filter applies.
		expect(service.agentMemory.getMessages).toHaveBeenCalledWith('thread-1', {
			resourceId: 'user-1',
		});
		expect(service.agentMemory.getMessagesForObservationScope).not.toHaveBeenCalled();
	});

	it('reads the full history when a cursor exists without a resume point, like the runtime', async () => {
		const service = createService();
		service.aiPreferenceService.getApplicable.mockResolvedValue(applicable);
		const block = renderAiPreferencesBlock(applicable);
		if (!block) throw new Error('expected a block');
		service.agentMemory.getCursor.mockResolvedValue({
			observationScopeId: 'thread-1',
			lastObservedMessageId: 'msg-9',
			lastObservedAt: new Date('2026-09-01T00:00:00.000Z'),
		});
		service.agentMemory.getActiveObservationLog.mockResolvedValue([]);
		service.agentMemory.getMessages.mockResolvedValue([storedUserTurn(block)]);

		const turn = await resolvePreferences(service, boundProject);

		expect(turn.block).toBeUndefined();
		expect(turn.payload).toMatchObject({ injectedThisTurn: false });
		expect(service.agentMemory.getMessagesForObservationScope).not.toHaveBeenCalled();
	});
});

describe('AssistantTurnInputBuilder — applyTurnScope', () => {
	function createEnvironment() {
		const workflowTasks = { reportBuildOutcome: vi.fn() };
		return {
			context: {},
			orchestrationContext: {},
			workflowTasks,
		} as unknown as AssistantTurnEnvironment;
	}

	function createBuilder() {
		return Object.assign(Object.create(AssistantTurnInputBuilder.prototype) as object, {
			defaultTimeZone: 'UTC',
		}) as unknown as AssistantTurnInputBuilder;
	}

	const scope = {
		threadId: 'thread-1',
		runId: 'run-1',
		message: 'Build a digest',
		fileAttachments: [],
	};

	it('gives an ordinary turn a new work item that reports to the workflow loop', () => {
		const environment = createEnvironment();

		createBuilder().applyTurnScope(environment, scope);

		expect(environment.context.workflowBuildContext).toEqual({
			threadId: 'thread-1',
			runId: 'run-1',
			taskId: 'build-run-1',
			workItemId: expect.stringMatching(/^wi_/),
			workflowTaskService: environment.workflowTasks,
		});
		expect(environment.orchestrationContext).toMatchObject({
			currentUserMessage: 'Build a digest',
			timeZone: 'UTC',
		});
	});
});

function createMemory(thread: { title?: string; metadata?: Record<string, unknown> }) {
	return {
		getThread: vi.fn(async () => ({ id: 'thread-1', resourceId: 'user-1', ...thread })),
		patchThread: vi.fn(
			async (args: {
				update: (current: { title?: string; metadata?: Record<string, unknown> }) => unknown;
			}) => args.update({ metadata: {}, ...thread }),
		),
		getMessages: vi.fn(async () => []),
	};
}

function createTurnBuilder() {
	return Object.assign(Object.create(AssistantTurnInputBuilder.prototype) as object, {
		defaultTimeZone: 'UTC',
		webhookBaseUrl: 'https://acme.example.com/webhook',
		formBaseUrl: 'https://acme.example.com/form',
		logger: { warn: vi.fn(), debug: vi.fn() },
		buildWorkflowSetupStateBlock: vi.fn(async () => ''),
		instanceContext: {
			buildBlock: vi.fn(async () => ({ state: 'absent', reason: 'disabled' })),
		},
		resolveBoundProject: vi.fn(async () => undefined),
		skillsService: { loadSkill: vi.fn(async () => ({ instructions: '' })) },
	}) as unknown as AssistantTurnInputBuilder;
}

async function buildOpeningTurn(
	memory: ReturnType<typeof createMemory>,
	params: {
		titledByRuntime?: boolean;
		contextAttachments?: unknown[];
		message?: string;
		fileAttachments?: unknown[];
		context?: Record<string, unknown>;
		builder?: Record<string, unknown>;
		environment?: Record<string, unknown>;
		user?: User;
		resumeReason?: string;
		handoffContext?: Record<string, unknown>;
		runningTasks?: AssistantRunningTask[];
	} = {},
) {
	const conversationHistory = {
		getPastConversationsSection: vi.fn(async () => undefined),
	};
	const environment = {
		context: params.context ?? {},
		memory,
		taskStorage: { get: vi.fn(async () => undefined) },
		conversationHistory,
		instanceContextEnabled: false,
		skillScope: {},
		...params.environment,
	} as unknown as AssistantTurnEnvironment;
	const builder = Object.assign(createTurnBuilder(), params.builder);
	const { fullMessage } = await builder.buildInput(
		environment,
		{
			eventBus: { publish: vi.fn() },
			...(params.runningTasks
				? { getRunningBackgroundTasks: async () => params.runningTasks }
				: {}),
		} as never,
		{
			user: params.user ?? ({ id: 'user-1' } as never),
			...(params.resumeReason ? { resumeReason: params.resumeReason as never } : {}),
			threadId: 'thread-1',
			runId: 'run-1',
			message: params.message ?? 'Send me a daily digest of new GitHub issues',
			fileAttachments: (params.fileAttachments ?? []) as never,
			contextAttachments: (params.contextAttachments ?? []) as never,
			...(params.titledByRuntime !== undefined ? { titledByRuntime: params.titledByRuntime } : {}),
			...(params.handoffContext ? { handoffContext: params.handoffContext as never } : {}),
		},
	);
	const update = memory.patchThread.mock.results[0]?.value as Promise<unknown> | undefined;
	return {
		fullMessage,
		patch: update ? await update : undefined,
		pastConversationsRequested:
			conversationHistory.getPastConversationsSection.mock.calls.length > 0,
	};
}

describe('AssistantTurnInputBuilder — running background tasks', () => {
	it('starts the message with the tasks that still run', async () => {
		const { fullMessage } = await buildOpeningTurn(createMemory({}), {
			message: 'Is it done yet?',
			runningTasks: [{ role: 'Check flight prices', taskId: 'job-1' }],
		});

		expect(fullMessage).toContain(
			'<running-tasks>\n[Running task — Check flight prices]: taskId=job-1\n</running-tasks>\n\nIs it done yet?',
		);
	});

	it('says what a browser task does now, on which site and since when', async () => {
		vi.useFakeTimers({ now: new Date('2026-09-01T10:12:00Z'), toFake: ['Date'] });
		try {
			const statusChangedAt = new Date('2026-09-01T10:00:00Z');
			const { fullMessage } = await buildOpeningTurn(createMemory({}), {
				message: 'What is it doing?',
				runningTasks: [
					{
						role: 'Compare prices',
						taskId: 'job-1',
						cloudBrowserState: {
							status: 'waitingForSignIn',
							statusChangedAt,
							hostname: 'example.com',
						},
					},
					{
						role: 'Find a hotel',
						taskId: 'job-2',
						cloudBrowserState: { status: 'working', statusChangedAt },
					},
				],
			});

			expect(fullMessage).toContain(
				[
					'<running-tasks>',
					'[Running task — Compare prices]: taskId=job-1, state=waitingForSignIn, hostname=example.com, since=12m ago',
					'[Running task — Find a hotel]: taskId=job-2, state=working, since=12m ago',
					'</running-tasks>',
				].join('\n'),
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('adds no block when no task runs', async () => {
		const { fullMessage } = await buildOpeningTurn(createMemory({}), { runningTasks: [] });

		expect(fullMessage).not.toContain('<running-tasks>');
	});
});

// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
describe('AssistantTurnInputBuilder — unpublished workflows reminder hand-off', () => {
	const handoffContext = { source: 'unpublished-workflows-reminder', workflowId: 'wf-1' };
	const resolve = vi.mocked(resolveUnpublishedWorkflowsReminderHandoff);

	beforeEach(() => resolve.mockReset());

	it('adds the briefing that the server built for the variant arm', async () => {
		resolve.mockResolvedValueOnce(`${UNPUBLISHED_WORKFLOWS_REMINDER_CONTEXT_OPEN_TAG}briefing`);

		const { fullMessage } = await buildOpeningTurn(createMemory({}), {
			handoffContext,
			environment: { unpublishedWorkflowsReminderEnabled: true },
		});

		expect(resolve).toHaveBeenCalledWith(handoffContext, expect.anything());
		expect(fullMessage).toContain(`${UNPUBLISHED_WORKFLOWS_REMINDER_CONTEXT_OPEN_TAG}briefing`);
	});

	it('uses the plain hand-off when the server finds the workflow not eligible', async () => {
		resolve.mockResolvedValueOnce(undefined);

		const { fullMessage } = await buildOpeningTurn(createMemory({}), {
			handoffContext,
			environment: { unpublishedWorkflowsReminderEnabled: true },
		});

		expect(fullMessage).not.toContain(UNPUBLISHED_WORKFLOWS_REMINDER_CONTEXT_OPEN_TAG);
	});

	it('leaves the publish helper out for users outside the variant arm', async () => {
		const { fullMessage } = await buildOpeningTurn(createMemory({}), { handoffContext });

		expect(resolve).not.toHaveBeenCalled();
		expect(fullMessage).not.toContain(UNPUBLISHED_WORKFLOWS_REMINDER_CONTEXT_OPEN_TAG);
	});
});
// EOF Experiment cleanup

describe('AssistantTurnInputBuilder — current user', () => {
	const openedThread = { title: 'Existing', metadata: { [OPENED_METADATA_KEY]: true } };
	const jakub = () =>
		Object.assign(new Person(), {
			id: 'user-1',
			firstName: 'Jakub',
			lastName: 'Kadlubiec',
			email: 'jakub@example.com',
			role: { displayName: 'Member' },
		});

	function projectRepository(lookup: () => Promise<unknown>) {
		return { getPersonalProjectForUser: vi.fn(lookup) };
	}

	it('names the user and their personal project on a user turn', async () => {
		const repository = projectRepository(async () => ({ id: 'project-1' }));

		const { fullMessage } = await buildOpeningTurn(createMemory(openedThread), {
			user: jakub(),
			builder: { projectRepository: repository },
		});

		expect(repository.getPersonalProjectForUser).toHaveBeenCalledWith('user-1');
		expect(fullMessage).toContain(
			'You are talking to Jakub Kadlubiec (email: jakub@example.com, user id: `user-1`, role: Member).\nTheir personal project has the id `project-1`.',
		);
	});

	it('still names the user when the personal project lookup fails', async () => {
		const warn = vi.fn();
		const { fullMessage } = await buildOpeningTurn(createMemory(openedThread), {
			user: jakub(),
			builder: {
				projectRepository: projectRepository(async () => {
					throw new Error('db down');
				}),
				logger: { warn },
			},
		});

		expect(fullMessage).toContain('You are talking to Jakub Kadlubiec');
		expect(fullMessage).not.toContain('personal project has the id');
		expect(warn).toHaveBeenCalledWith('Assistant could not read the personal project of the user', {
			userId: 'user-1',
			error: 'db down',
		});
	});

	it('leaves the block out of an internal follow-up', async () => {
		const repository = projectRepository(async () => ({ id: 'project-1' }));

		const { fullMessage } = await buildOpeningTurn(createMemory(openedThread), {
			user: jakub(),
			resumeReason: 'workflow_setup',
			builder: { projectRepository: repository },
		});

		expect(fullMessage).not.toContain('<current-user>');
		expect(repository.getPersonalProjectForUser).not.toHaveBeenCalled();
	});

	it('leaves the block out for a service account', async () => {
		const repository = projectRepository(async () => ({ id: 'project-1' }));

		const { fullMessage } = await buildOpeningTurn(createMemory(openedThread), {
			user: Object.assign(new ServiceAccount(), { id: 'service-1' }),
			builder: { projectRepository: repository },
		});

		expect(fullMessage).not.toContain('<current-user>');
		expect(repository.getPersonalProjectForUser).not.toHaveBeenCalled();
	});
});

describe('AssistantTurnInputBuilder — opening-turn title', () => {
	it('titles an untitled thread from the first message and marks it opened', async () => {
		const memory = createMemory({});

		const { patch, pastConversationsRequested } = await buildOpeningTurn(memory);

		expect(patch).toEqual({
			title: 'Send me a daily digest of new GitHub issues',
			metadata: { [OPENED_METADATA_KEY]: true },
		});
		expect(pastConversationsRequested).toBe(true);
	});

	it('marks the thread opened without a title when the agent runtime titles it', async () => {
		const memory = createMemory({});

		const { patch } = await buildOpeningTurn(memory, { titledByRuntime: true });

		expect(patch).toEqual({ metadata: { [OPENED_METADATA_KEY]: true } });
	});

	it('keeps the final title of a hand-off when the agent runtime titles the thread', async () => {
		const memory = createMemory({});

		const { patch } = await buildOpeningTurn(memory, {
			titledByRuntime: true,
			contextAttachments: [{ type: 'workflow', id: 'wf-1', name: 'Digest' }],
		});

		expect(patch).toEqual({
			title: 'Digest',
			metadata: { [OPENED_METADATA_KEY]: true, titleRefined: true },
		});
	});

	it('leaves the title to the agent runtime when only an unsaved agent is attached', async () => {
		const memory = createMemory({});

		const { patch } = await buildOpeningTurn(memory, {
			titledByRuntime: true,
			contextAttachments: [
				{ type: 'agent', id: 'agent-1', projectId: 'project-1', name: 'Untitled', pending: true },
			],
		});

		expect(patch).toEqual({ metadata: { [OPENED_METADATA_KEY]: true } });
	});

	it('titles from the message when only an unsaved agent is attached', async () => {
		const memory = createMemory({});

		const { patch } = await buildOpeningTurn(memory, {
			contextAttachments: [
				{ type: 'agent', id: 'agent-1', projectId: 'project-1', name: 'Untitled', pending: true },
			],
		});

		expect(patch).toEqual({
			title: 'Send me a daily digest of new GitHub issues',
			metadata: { [OPENED_METADATA_KEY]: true },
		});
	});

	it('does not open an untitled thread again after its opening turn', async () => {
		const memory = createMemory({ metadata: { [OPENED_METADATA_KEY]: true } });

		const { pastConversationsRequested } = await buildOpeningTurn(memory, {
			titledByRuntime: true,
		});

		expect(memory.patchThread).not.toHaveBeenCalled();
		expect(pastConversationsRequested).toBe(false);
	});

	it('does not open a titled thread from before the opened flag', async () => {
		const memory = createMemory({ title: 'GitHub issues digest' });

		const { pastConversationsRequested } = await buildOpeningTurn(memory);

		expect(memory.patchThread).not.toHaveBeenCalled();
		expect(pastConversationsRequested).toBe(false);
	});

	it('opens an onboarding thread on its first user turn', async () => {
		const memory = createMemory({
			title: 'Welcome to n8n',
			metadata: { source: 'onboarding' },
		});

		const { patch, pastConversationsRequested } = await buildOpeningTurn(memory);

		expect(patch).toEqual({
			title: 'Welcome to n8n',
			metadata: { source: 'onboarding', [OPENED_METADATA_KEY]: true, titleRefined: true },
		});
		expect(pastConversationsRequested).toBe(true);
	});

	it('marks an attachment-only opener opened even when it gets no title', async () => {
		const memory = createMemory({});

		const { patch } = await buildOpeningTurn(memory, {
			message: '',
			fileAttachments: [{ fileName: '', mimeType: 'image/png', data: '' }],
		});

		expect(patch).toEqual({ title: '', metadata: { [OPENED_METADATA_KEY]: true } });
	});
});

describe('AssistantTurnInputBuilder — approval mode', () => {
	const openedThread = { title: 'Test rows', metadata: { [OPENED_METADATA_KEY]: true } };

	it('tells the agent in Auto mode that an approval may run without a card', async () => {
		const { fullMessage } = await buildOpeningTurn(createMemory(openedThread), {
			context: { approvalReviewer: {} },
		});
		expect(fullMessage).toContain(APPROVAL_MODE_OPEN_TAG);
	});

	it('adds nothing about approvals in Manual mode', async () => {
		const { fullMessage } = await buildOpeningTurn(createMemory(openedThread));
		expect(fullMessage).not.toContain(APPROVAL_MODE_OPEN_TAG);
	});
});

describe('AssistantTurnInputBuilder — empty preferences note', () => {
	const openedThread = { title: 'Test rows', metadata: { [OPENED_METADATA_KEY]: true } };
	const noteBlock = '<preferences-note>\nNote.\n</preferences-note>';

	function createNoteBuilder(noneSaved: boolean) {
		const takeNote = vi.fn(async (): Promise<string | undefined> => noteBlock);
		const builder = {
			resolveAiPreferencesTurn: vi.fn(async () => ({
				block: undefined,
				payload: { preferences: [], renderedLength: 0, injectedThisTurn: false },
				...(noneSaved ? { noneSaved: true } : {}),
			})),
			preferencesNoteService: { takeNote },
		};
		return { builder, takeNote };
	}

	it('adds the note in the variant arm when nothing is saved', async () => {
		const { builder, takeNote } = createNoteBuilder(true);

		const { fullMessage } = await buildOpeningTurn(createMemory(openedThread), {
			builder,
			context: { aiPreferenceService: {} },
			environment: { preferencesNoteVariant: 'variant' },
		});

		expect(takeNote).toHaveBeenCalledWith({ id: 'user-1' }, 'variant', 'thread-1');
		expect(fullMessage).toContain(noteBlock);
	});

	it('counts the impression but adds no note in the control arm', async () => {
		const { builder, takeNote } = createNoteBuilder(true);
		takeNote.mockResolvedValue(undefined);

		const { fullMessage } = await buildOpeningTurn(createMemory(openedThread), {
			builder,
			context: { aiPreferenceService: {} },
			environment: { preferencesNoteVariant: 'control' },
		});

		expect(takeNote).toHaveBeenCalledWith({ id: 'user-1' }, 'control', 'thread-1');
		expect(fullMessage).not.toContain('<preferences-note>');
	});

	it('does not take a note when preferences are saved', async () => {
		const { builder, takeNote } = createNoteBuilder(false);

		const { fullMessage } = await buildOpeningTurn(createMemory(openedThread), {
			builder,
			context: { aiPreferenceService: {} },
		});

		expect(takeNote).not.toHaveBeenCalled();
		expect(fullMessage).not.toContain(noteBlock);
	});

	it('does not take a note when saving preferences is blocked', async () => {
		const { builder, takeNote } = createNoteBuilder(true);

		await buildOpeningTurn(createMemory(openedThread), {
			builder,
			context: { aiPreferenceService: {}, permissions: { createPreference: 'blocked' } },
		});

		expect(takeNote).not.toHaveBeenCalled();
	});

	it('does not take a note when preferences are off', async () => {
		const { builder, takeNote } = createNoteBuilder(true);

		await buildOpeningTurn(createMemory(openedThread), { builder });

		expect(takeNote).not.toHaveBeenCalled();
	});
});

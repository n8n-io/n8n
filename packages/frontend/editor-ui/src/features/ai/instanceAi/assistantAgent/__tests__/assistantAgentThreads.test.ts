import { EMPTY_ASSISTANT_MENTION_COUNTS } from '@/features/ai/assistant-at-mentions/assistantAtMentions.types';

import { USER_TYPED_MESSAGE } from '../../prefills';
import {
	clearAssistantAgentLaunch,
	consumePendingAssistantAgentMessage,
	discardPendingAssistantAgentMessage,
	getAssistantAgentLaunch,
	knownAssistantThreadRuntime,
	lookUpAssistantThreadRuntime,
	markAssistantAgentLaunch,
	rememberAssistantAgentThread,
	stashPendingAssistantAgentMessage,
} from '../assistantAgentThreads';

describe('assistantAgentThreads', () => {
	describe('knownAssistantThreadRuntime', () => {
		const options = { assistantAgentEnabled: true, isAssistantThread: () => false };

		it('knows a thread that this tab created on the Assistant agent', () => {
			rememberAssistantAgentThread('agent-thread', 'project-1');

			expect(knownAssistantThreadRuntime('agent-thread', options)).toEqual({
				kind: 'assistant-agent',
				projectId: 'project-1',
			});
		});

		it('opens every other thread in the current Assistant while the Assistant agent is off', () => {
			expect(
				knownAssistantThreadRuntime('thread-1', { ...options, assistantAgentEnabled: false }),
			).toEqual({ kind: 'assistant' });
		});

		it('opens a listed current Assistant thread without a lookup', () => {
			expect(
				knownAssistantThreadRuntime('thread-1', { ...options, isAssistantThread: () => true }),
			).toEqual({ kind: 'assistant' });
		});

		it('needs a lookup for an unknown thread while the Assistant agent is on', () => {
			expect(knownAssistantThreadRuntime('unknown-thread', options)).toBeUndefined();
		});

		it('ignores a launch marker that is not valid JSON', () => {
			localStorage.setItem('n8n-assistant-agent-launch:broken-thread', '{not json');

			expect(getAssistantAgentLaunch('broken-thread')).toBeUndefined();
			expect(knownAssistantThreadRuntime('broken-thread', options)).toBeUndefined();
		});
	});

	describe('launch marker storage resilience', () => {
		const subject = {
			type: 'app' as const,
			id: '019a4012-272c-7313-91af-5c94a3d819a9',
			projectId: 'project-quota',
			name: 'Portal',
		};

		afterEach(() => {
			vi.restoreAllMocks();
			clearAssistantAgentLaunch('quota-thread');
			clearAssistantAgentLaunch('blocked-storage-thread');
			clearAssistantAgentLaunch('blocked-read-after-write-thread');
			clearAssistantAgentLaunch('cleared-externally-thread');
		});

		it('keeps projectId and subject in memory when localStorage.setItem throws QuotaExceededError', () => {
			vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
				throw new DOMException('Quota exceeded', 'QuotaExceededError');
			});

			expect(() =>
				markAssistantAgentLaunch('quota-thread', { projectId: 'project-quota', subject }),
			).not.toThrow();
			expect(getAssistantAgentLaunch('quota-thread')).toEqual({
				projectId: 'project-quota',
				subject,
			});
			expect(
				knownAssistantThreadRuntime('quota-thread', {
					assistantAgentEnabled: true,
					isAssistantThread: () => false,
				}),
			).toEqual({ kind: 'assistant-agent', projectId: 'project-quota' });

			clearAssistantAgentLaunch('quota-thread');
			expect(getAssistantAgentLaunch('quota-thread')).toBeUndefined();
		});

		it('returns the in-memory launch metadata when localStorage is completely blocked and clears it on clearAssistantAgentLaunch', () => {
			vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
				throw new DOMException('Storage disabled', 'SecurityError');
			});
			vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
				throw new DOMException('Storage disabled', 'SecurityError');
			});
			vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
				throw new DOMException('Storage disabled', 'SecurityError');
			});

			expect(() =>
				markAssistantAgentLaunch('blocked-storage-thread', {
					projectId: 'project-blocked',
					subject,
				}),
			).not.toThrow();
			expect(getAssistantAgentLaunch('blocked-storage-thread')).toEqual({
				projectId: 'project-blocked',
				subject,
			});

			expect(() => clearAssistantAgentLaunch('blocked-storage-thread')).not.toThrow();
			expect(getAssistantAgentLaunch('blocked-storage-thread')).toBeUndefined();
		});

		it('falls back to in-memory launch metadata if localStorage.getItem throws after a persisted write', () => {
			markAssistantAgentLaunch('blocked-read-after-write-thread', {
				projectId: 'project-persisted',
				subject,
			});

			vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
				throw new DOMException('Storage disabled', 'SecurityError');
			});

			expect(getAssistantAgentLaunch('blocked-read-after-write-thread')).toEqual({
				projectId: 'project-persisted',
				subject,
			});
		});

		it('returns undefined for an unknown thread when localStorage.getItem throws SecurityError', () => {
			vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
				throw new DOMException('Storage disabled', 'SecurityError');
			});

			expect(getAssistantAgentLaunch('blocked-read-thread')).toBeUndefined();
			expect(
				knownAssistantThreadRuntime('blocked-read-thread', {
					assistantAgentEnabled: true,
					isAssistantThread: () => false,
				}),
			).toBeUndefined();
		});

		it('does not return a persisted launch marker after localStorage is cleared externally', () => {
			markAssistantAgentLaunch('cleared-externally-thread', {
				projectId: 'project-cleared',
				subject,
			});
			localStorage.removeItem('n8n-assistant-agent-launch:cleared-externally-thread');

			expect(getAssistantAgentLaunch('cleared-externally-thread')).toBeUndefined();
		});

		it('tolerates localStorage.removeItem throwing SecurityError', () => {
			vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
				throw new DOMException('Storage disabled', 'SecurityError');
			});

			expect(() => clearAssistantAgentLaunch('blocked-clear-thread')).not.toThrow();
		});
	});

	describe('lookUpAssistantThreadRuntime', () => {
		it('opens a thread that the agents runtime finds, and remembers it', async () => {
			const fetchAgentThread = vi.fn(async () => ({ projectId: 'project-2' }));

			await expect(lookUpAssistantThreadRuntime('found-thread', fetchAgentThread)).resolves.toEqual(
				{ kind: 'assistant-agent', projectId: 'project-2' },
			);
			expect(
				knownAssistantThreadRuntime('found-thread', {
					assistantAgentEnabled: true,
					isAssistantThread: () => false,
				}),
			).toEqual({ kind: 'assistant-agent', projectId: 'project-2' });
		});

		it('opens a thread that the agents runtime does not find in the current Assistant', async () => {
			const fetchAgentThread = vi.fn(async () => {
				throw Object.assign(new Error('Session not found'), { httpStatusCode: 404 });
			});

			await expect(
				lookUpAssistantThreadRuntime('missing-thread', fetchAgentThread),
			).resolves.toEqual({ kind: 'assistant' });
		});

		it('rejects when the lookup fails for another reason', async () => {
			const failure = Object.assign(new Error('Bad gateway'), { httpStatusCode: 502 });
			const fetchAgentThread = vi.fn(async () => {
				throw failure;
			});

			await expect(lookUpAssistantThreadRuntime('thread-1', fetchAgentThread)).rejects.toBe(
				failure,
			);
		});
	});

	describe('pending first message', () => {
		const message = {
			threadId: 'thread-1',
			text: 'hello',
			files: [],
			references: [],
			authorship: USER_TYPED_MESSAGE,
			mentionCounts: EMPTY_ASSISTANT_MENTION_COUNTS,
		};

		it('hands the message over once, to its own thread only', () => {
			stashPendingAssistantAgentMessage(message);
			expect(consumePendingAssistantAgentMessage('other-thread')).toBeUndefined();
			expect(consumePendingAssistantAgentMessage('thread-1')).toBeUndefined();

			stashPendingAssistantAgentMessage(message);
			expect(consumePendingAssistantAgentMessage('thread-1')).toBe(message);
			expect(consumePendingAssistantAgentMessage('thread-1')).toBeUndefined();
		});

		it('discards only the message that it still holds', () => {
			const later = { ...message, text: 'later' };
			stashPendingAssistantAgentMessage(message);
			stashPendingAssistantAgentMessage(later);

			expect(discardPendingAssistantAgentMessage(message)).toBe(false);
			expect(discardPendingAssistantAgentMessage(later)).toBe(true);
			expect(consumePendingAssistantAgentMessage('thread-1')).toBeUndefined();
		});
	});
});

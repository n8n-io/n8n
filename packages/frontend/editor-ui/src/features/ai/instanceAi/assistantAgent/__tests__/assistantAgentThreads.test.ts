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
		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('tolerates localStorage.setItem throwing QuotaExceededError and still remembers the thread in memory', () => {
			vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
				throw new DOMException('Quota exceeded', 'QuotaExceededError');
			});

			expect(() =>
				markAssistantAgentLaunch('quota-thread', { projectId: 'project-quota' }),
			).not.toThrow();
			expect(
				knownAssistantThreadRuntime('quota-thread', {
					assistantAgentEnabled: true,
					isAssistantThread: () => false,
				}),
			).toEqual({ kind: 'assistant-agent', projectId: 'project-quota' });
		});

		it('returns undefined when localStorage.getItem throws SecurityError', () => {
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

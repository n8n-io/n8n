import { Container } from '@n8n/di';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { AgentDelayedPromptService } from '../agent-delayed-prompt.service';
import { AgentMessageQueueService } from '../agent-message-queue.service';

describe('AgentDelayedPromptService', () => {
	const queue = mock<AgentMessageQueueService>();
	const scope = { agentId: 'a1', projectId: 'p1', threadId: 't1', userId: 'u1' };
	let service: AgentDelayedPromptService;

	beforeEach(() => {
		vi.useFakeTimers();
		queue.enqueue.mockReset();
		Container.set(AgentMessageQueueService, queue);
		service = new AgentDelayedPromptService();
	});

	afterEach(() => vi.useRealTimers());

	it('queues the prompt into the same conversation when the time is up', () => {
		service.schedule(scope, { delayMinutes: 5, prompt: 'Tell me to stand up' });
		expect(service.list('t1', 'u1')).toHaveLength(1);
		vi.advanceTimersByTime(5 * 60_000);
		expect(queue.enqueue).toHaveBeenCalledWith(
			expect.objectContaining({
				threadId: 't1',
				payload: expect.objectContaining({ kind: 'n8n_chat', message: 'Tell me to stand up' }),
			}),
		);
		expect(service.list('t1', 'u1')).toHaveLength(0);
	});

	it('shows a prompt only to its owner and thread, and lets the owner delete it', () => {
		const { id } = service.schedule(scope, { delayMinutes: 1, prompt: 'a' });
		expect(service.list('t1', 'other')).toHaveLength(0);
		expect(service.list('t2', 'u1')).toHaveLength(0);
		expect(service.cancel('t1', 'other', id)).toBe(false);
		expect(service.cancel('t1', 'u1', id)).toBe(true);
		vi.advanceTimersByTime(60_000);
		expect(queue.enqueue).not.toHaveBeenCalled();
	});
});

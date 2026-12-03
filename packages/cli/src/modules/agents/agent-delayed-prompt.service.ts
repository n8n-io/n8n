import { Container, Service } from '@n8n/di';
import { randomUUID } from 'node:crypto';

import { AgentMessageQueueService } from './agent-message-queue.service';
import { N8N_CHAT_PRODUCTION_SOURCE } from './utils/agent-thread-access';
import { productionChatMemoryResourceId } from './utils/agent-memory-scope';

export interface DelayedPrompt {
	id: string;
	label: string;
	prompt: string;
	dueAt: string;
}

interface Scope {
	agentId: string;
	projectId: string;
	threadId: string;
	userId: string;
}

/**
 * Prompts that an agent plans for later, kept per conversation.
 * When one is due, it joins the message queue of the same conversation, so a running turn finishes first.
 * ponytail: timers live in memory, so a restart drops them. Use `@n8n/scheduler` one-off schedules to survive a restart.
 */
@Service()
export class AgentDelayedPromptService {
	private readonly items = new Map<string, DelayedPrompt & Scope & { timer: NodeJS.Timeout }>();

	schedule(scope: Scope, input: { delayMinutes: number; prompt: string; label?: string }) {
		const id = randomUUID();
		const dueAt = new Date(Date.now() + input.delayMinutes * 60_000).toISOString();
		this.items.set(id, {
			...scope,
			id,
			prompt: input.prompt,
			label: input.label?.trim() || input.prompt.slice(0, 60),
			dueAt,
			timer: setTimeout(() => void this.fire(id), input.delayMinutes * 60_000),
		});
		return { id, dueAt };
	}

	list(threadId: string, userId: string): DelayedPrompt[] {
		return [...this.items.values()]
			.filter((item) => item.threadId === threadId && item.userId === userId)
			.map(({ id, label, prompt, dueAt }) => ({ id, label, prompt, dueAt }))
			.sort((a, b) => a.dueAt.localeCompare(b.dueAt));
	}

	cancel(threadId: string, userId: string, id: string) {
		const item = this.items.get(id);
		if (!item || item.threadId !== threadId || item.userId !== userId) return false;
		clearTimeout(item.timer);
		return this.items.delete(id);
	}

	private async fire(id: string) {
		const item = this.items.get(id);
		if (!item) return;
		this.items.delete(id);
		try {
			await Container.get(AgentMessageQueueService).enqueue({
				agentId: item.agentId,
				projectId: item.projectId,
				threadId: item.threadId,
				sessionMode: 'existing',
				source: N8N_CHAT_PRODUCTION_SOURCE,
				payload: {
					kind: 'n8n_chat',
					message: item.prompt,
					userId: item.userId,
					resourceId: productionChatMemoryResourceId(item.userId),
				},
			});
		} catch {
			// ponytail: a failed delivery is dropped. Add a retry if this matters.
		}
	}
}

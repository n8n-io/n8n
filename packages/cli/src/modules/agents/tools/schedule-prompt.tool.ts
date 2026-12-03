import { Tool } from '@n8n/agents/tool';
import { Container } from '@n8n/di';
import { z } from 'zod';

import { AgentDelayedPromptService } from '../agent-delayed-prompt.service';
import { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import { productionChatMemoryResourceId } from '../utils/agent-memory-scope';

export const SCHEDULE_PROMPT_TOOL_NAME = 'schedule_prompt';

const DESCRIPTION =
	'Plans a message to this conversation for later. When the time comes, the text is sent here as if the user typed it, and you answer it as normal. ' +
	'Call this when the user asks for something "in 5 minutes", "later", or "remind me". ' +
	'Write `prompt` as a complete request that makes sense without this chat, for example "Tell me to stand up" or "Send me the same JSON as before, with more data". ' +
	'Do not add format rules to the prompt. If the user asked for JSON or a page, say that. Otherwise ask for plain text. ' +
	'The user sees the plan in the planned-work box and can delete it.';

/**
 * Everything thread-scoped comes from `ctx.persistence`: agent runtimes are cached and shared across threads.
 */
export function createSchedulePromptTool(scope: { agentId: string; projectId: string }) {
	return new Tool(SCHEDULE_PROMPT_TOOL_NAME)
		.description(DESCRIPTION)
		.input(
			z.object({
				delayMinutes: z
					.number()
					.min(0.1)
					.max(1440)
					.describe('Minutes from now. Use a decimal for seconds, for example 0.5.'),
				prompt: z.string().min(1).max(2000).describe('The message to send when the time is up.'),
				label: z
					.string()
					.max(80)
					.optional()
					.describe('A short title for the planned-work box, for example "Stand up".'),
			}),
		)
		.handler(async (input, ctx) => {
			const threadId = ctx.persistence?.threadId;
			const thread = threadId
				? await Container.get(AgentExecutionThreadRepository).findOneBy({ id: threadId })
				: null;
			// Only a private n8n Chat session can receive the prompt later.
			if (
				!threadId ||
				!thread?.ownerId ||
				thread.testChat ||
				ctx.persistence?.resourceId !== productionChatMemoryResourceId(thread.ownerId)
			) {
				return { ok: false, note: 'Planned prompts work only in the full n8n Chat.' };
			}
			const { id, dueAt } = Container.get(AgentDelayedPromptService).schedule(
				{ ...scope, threadId, userId: thread.ownerId },
				input,
			);
			return { ok: true, id, dueAt };
		});
}

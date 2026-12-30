import type { AgentSessionDetail } from '@/modules/agents/agent-context.contracts';

/** The messages that the user sent in a session, in order. Blank and missing messages are skipped. */
export function userMessagesOf(session: AgentSessionDetail): string[] {
	return session.executions.flatMap(({ userMessage }) => {
		const message = userMessage?.trim();
		return message ? [message] : [];
	});
}

import type { AgentsChatMessage, ThinkingSegment } from './types';

export function getMessageThinkingSegments(message: AgentsChatMessage): ThinkingSegment[] {
	if (message.thinkingSegments?.length) {
		return message.thinkingSegments.filter((segment) => segment.content.trim().length > 0);
	}

	if (!message.thinking?.trim()) return [];
	return [{ id: `${message.id}:reasoning`, content: message.thinking }];
}

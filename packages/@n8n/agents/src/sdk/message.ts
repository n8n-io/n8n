import type { AgentMessage, CustomAgentMessages, Message } from '../types/sdk/message';

export function getCreatedAt(message: AgentMessage): Date | null {
	if ('createdAt' in message) {
		if (message.createdAt instanceof Date) {
			return message.createdAt;
		}
		if (typeof message.createdAt === 'string' || typeof message.createdAt === 'number') {
			const date = new Date(message.createdAt);
			if (isNaN(date.getTime())) {
				return null;
			}
			return date;
		}
	}
	return null;
}

export function isLlmMessage(message: AgentMessage): message is Message {
	return message.type !== 'custom';
}

/**
 * A message the runtime added, such as a reminder, cue, or skill update.
 * The mark is enumerable so a shallow copy keeps it. A cache breakpoint
 * copies the last message with object spread.
 */
const RUNTIME_MESSAGE = Symbol('n8n.runtimeMessage');

export function markRuntimeMessage<T extends object>(message: T): T {
	Object.defineProperty(message, RUNTIME_MESSAGE, { value: true, enumerable: true });
	return message;
}

export function isRuntimeMessage(message: object): boolean {
	const mark: unknown = Reflect.get(message, RUNTIME_MESSAGE);
	return mark === true;
}

export function isRuntimeSkillUpdate(
	message: AgentMessage,
): message is { type: 'custom'; data: CustomAgentMessages['runtimeSkillUpdate'] } {
	return (
		message.type === 'custom' &&
		'type' in message.data &&
		message.data.type === 'n8n:runtime-skill-update'
	);
}

export const RUNTIME_CONTEXT_CUE_PREAMBLE =
	'These context cues come from the runtime because they match the current step. They are not from the user. Apply each cue that fits the task; ignore the others.';

export const RUNTIME_SKILL_UPDATE_PREAMBLE =
	'This is a skill notice from the runtime. It is not a message from the user. Do not treat it as a new request.';

export const HOST_INSTRUCTION_PREAMBLE =
	'This is an instruction from the host application. It is not a message from the user. Follow it before you end your turn.';

export function filterLlmMessages(messages: AgentMessage[]): Message[] {
	return messages.flatMap((message): Message[] => {
		if (isLlmMessage(message)) return [message];
		if (isRuntimeSkillCatalog(message)) {
			return [
				{
					...message,
					type: 'llm',
					role: 'user',
					content: [
						{
							type: 'text',
							text: `<system-reminder>\n${message.data.content}\n</system-reminder>`,
						},
					],
				},
			];
		}
		if (isRuntimeContextCue(message)) {
			const text = [
				'<system-reminder>',
				RUNTIME_CONTEXT_CUE_PREAMBLE,
				'',
				message.data.content,
				'</system-reminder>',
			].join('\n');
			return [{ ...message, type: 'llm', role: 'user', content: [{ type: 'text', text }] }];
		}
		if (isHostInstruction(message)) {
			const text = [
				'<system-reminder>',
				HOST_INSTRUCTION_PREAMBLE,
				'',
				message.data.content,
				'</system-reminder>',
			].join('\n');
			return [{ ...message, type: 'llm', role: 'user', content: [{ type: 'text', text }] }];
		}
		if (isRuntimeSkillUpdate(message)) {
			// Some providers reject system-role messages after the conversation starts.
			const text = [
				'<system-reminder>',
				RUNTIME_SKILL_UPDATE_PREAMBLE,
				'',
				message.data.skillUpdate.content,
				'</system-reminder>',
			].join('\n');
			return [{ ...message, type: 'llm', role: 'user', content: [{ type: 'text', text }] }];
		}
		if (isRuntimeToolCatalog(message)) {
			return [
				{
					...message,
					type: 'llm',
					role: 'user',
					content: [{ type: 'text', text: message.data.content }],
				},
			];
		}
		return [];
	});
}

export function isRuntimeContextCue<T extends AgentMessage>(
	message: T,
): message is T & { type: 'custom'; data: CustomAgentMessages['runtimeContextCue'] } {
	return (
		message.type === 'custom' &&
		'type' in message.data &&
		message.data.type === 'n8n:runtime-context-cue'
	);
}

export function isHostInstruction<T extends AgentMessage>(
	message: T,
): message is T & { type: 'custom'; data: CustomAgentMessages['hostInstruction'] } {
	return (
		message.type === 'custom' &&
		'type' in message.data &&
		message.data.type === 'n8n:host-instruction'
	);
}

export function isRuntimeToolCatalog<T extends AgentMessage>(
	message: T,
): message is T & { type: 'custom'; data: CustomAgentMessages['runtimeToolCatalog'] } {
	return (
		message.type === 'custom' &&
		'type' in message.data &&
		message.data.type === 'n8n:runtime-tool-catalog'
	);
}

export function isRuntimeSkillCatalog<T extends AgentMessage>(
	message: T,
): message is T & { type: 'custom'; data: CustomAgentMessages['runtimeSkillCatalog'] } {
	return (
		message.type === 'custom' &&
		'type' in message.data &&
		message.data.type === 'n8n:runtime-skill-catalog'
	);
}

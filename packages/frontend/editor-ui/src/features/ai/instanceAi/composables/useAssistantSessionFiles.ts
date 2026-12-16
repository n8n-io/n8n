import { inject, provide, type InjectionKey, type MaybeRefOrGetter } from 'vue';

import {
	useAgentSessionFiles,
	type AgentSessionFiles,
} from '@/features/agents/composables/useAgentSessionFiles';
import { ASSISTANT_AGENT_ID } from '@/features/ai/instanceAi/assistantAgent/assistantAgentThreads';

export type AssistantSessionFiles = AgentSessionFiles;

const AssistantSessionFilesKey: InjectionKey<AssistantSessionFiles> =
	Symbol('AssistantSessionFiles');

export function provideAssistantSessionFiles(sessionFiles: AssistantSessionFiles): void {
	provide(AssistantSessionFilesKey, sessionFiles);
}

/** The session files of the open Assistant agent thread. Undefined on the current runtime. **/
export function injectAssistantSessionFiles(): AssistantSessionFiles | undefined {
	return inject(AssistantSessionFilesKey, undefined);
}

/** The sandbox files of an Assistant agent thread. Reloads when a turn ends. **/
export function useAssistantSessionFiles(options: {
	projectId: MaybeRefOrGetter<string>;
	threadId: MaybeRefOrGetter<string>;
	enabled: MaybeRefOrGetter<boolean>;
	/** True while the thread has no history on the server yet. **/
	isNewSession: MaybeRefOrGetter<boolean>;
	isStreaming: MaybeRefOrGetter<boolean>;
}): AssistantSessionFiles {
	return useAgentSessionFiles({
		...options,
		agentId: ASSISTANT_AGENT_ID,
		channel: 'system',
	});
}

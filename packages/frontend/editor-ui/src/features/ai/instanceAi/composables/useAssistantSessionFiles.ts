import type { AgentSessionFile } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import {
	computed,
	inject,
	provide,
	ref,
	toValue,
	watch,
	type InjectionKey,
	type MaybeRefOrGetter,
	type Ref,
} from 'vue';

import { getChatAttachmentUrl, getSessionFiles } from '@/features/agents/composables/useAgentApi';
import { ASSISTANT_AGENT_ID } from '@/features/ai/instanceAi/assistantAgent/assistantAgentThreads';

export interface AssistantSessionFiles {
	enabled: Readonly<Ref<boolean>>;
	files: Readonly<Ref<AgentSessionFile[]>>;
	loading: Readonly<Ref<boolean>>;
	error: Readonly<Ref<boolean>>;
	fileHref: (fileId: string) => string;
}

const AssistantSessionFilesKey: InjectionKey<AssistantSessionFiles> =
	Symbol('AssistantSessionFiles');

export function provideAssistantSessionFiles(sessionFiles: AssistantSessionFiles): void {
	provide(AssistantSessionFilesKey, sessionFiles);
}

/** The session files of the open Assistant agent thread. Undefined on the current runtime. */
export function injectAssistantSessionFiles(): AssistantSessionFiles | undefined {
	return inject(AssistantSessionFilesKey, undefined);
}

/** The sandbox files of an Assistant agent thread. Reloads when a turn ends. */
export function useAssistantSessionFiles(options: {
	projectId: MaybeRefOrGetter<string>;
	threadId: MaybeRefOrGetter<string>;
	enabled: MaybeRefOrGetter<boolean>;
	/** True while the thread has no history on the server yet. */
	isNewSession: MaybeRefOrGetter<boolean>;
	isStreaming: MaybeRefOrGetter<boolean>;
}): AssistantSessionFiles {
	const rootStore = useRootStore();
	const files = ref<AgentSessionFile[]>([]);
	const loading = ref(false);
	const error = ref(false);

	function fileHref(fileId: string) {
		return getChatAttachmentUrl(
			rootStore.restApiContext,
			toValue(options.projectId),
			ASSISTANT_AGENT_ID,
			fileId,
			'system',
			toValue(options.threadId),
		);
	}

	/** Increases for each request and each thread change. Only the latest request changes the state. **/
	let latestRequest = 0;

	async function load() {
		if (!toValue(options.enabled) || toValue(options.isNewSession)) return;
		const request = ++latestRequest;
		const isLatest = () => request === latestRequest;
		loading.value = true;
		error.value = false;
		try {
			const response = await getSessionFiles(
				rootStore.restApiContext,
				toValue(options.projectId),
				ASSISTANT_AGENT_ID,
				toValue(options.threadId),
				'system',
			);
			if (isLatest()) files.value = response.files;
		} catch {
			if (isLatest()) error.value = true;
		} finally {
			if (isLatest()) loading.value = false;
		}
	}

	watch(
		() => [toValue(options.threadId), toValue(options.enabled), toValue(options.isNewSession)],
		() => {
			latestRequest++;
			files.value = [];
			error.value = false;
			loading.value = false;
			void load();
		},
		{ immediate: true },
	);

	/** A turn stores its sandbox files before it ends, so reload when the stream stops. **/
	watch(
		() => toValue(options.isStreaming),
		(streaming, wasStreaming) => {
			if (wasStreaming && !streaming) void load();
		},
	);

	return {
		enabled: computed(() => toValue(options.enabled)),
		files,
		loading,
		error,
		fileHref,
	};
}

import type { AgentSessionFile } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue';

import {
	getChatAttachmentUrl,
	getSessionFiles,
	type AgentChatChannel,
} from '@/features/agents/composables/useAgentApi';

export interface AgentSessionFiles {
	enabled: Readonly<Ref<boolean>>;
	files: Readonly<Ref<AgentSessionFile[]>>;
	loading: Readonly<Ref<boolean>>;
	error: Readonly<Ref<boolean>>;
	fileHref: (fileId: string) => string;
}

/** The sandbox files of an agent session. Reloads when a turn ends. **/
export function useAgentSessionFiles(options: {
	projectId: MaybeRefOrGetter<string>;
	agentId: MaybeRefOrGetter<string>;
	channel: MaybeRefOrGetter<AgentChatChannel>;
	/** Undefined while the session does not exist yet. **/
	threadId: MaybeRefOrGetter<string | undefined>;
	enabled: MaybeRefOrGetter<boolean>;
	/** True while the session has no history on the server yet. **/
	isNewSession: MaybeRefOrGetter<boolean>;
	isStreaming: MaybeRefOrGetter<boolean>;
}): AgentSessionFiles {
	const rootStore = useRootStore();
	const files = ref<AgentSessionFile[]>([]);
	const loading = ref(false);
	const error = ref(false);

	function fileHref(fileId: string) {
		return getChatAttachmentUrl(
			rootStore.restApiContext,
			toValue(options.projectId),
			toValue(options.agentId),
			fileId,
			toValue(options.channel),
			toValue(options.threadId),
		);
	}

	/** Increases for each request and each session change. Only the latest request changes the state. **/
	let latestRequest = 0;

	async function load() {
		const threadId = toValue(options.threadId);
		if (!threadId || !toValue(options.enabled) || toValue(options.isNewSession)) return;
		const request = ++latestRequest;
		const isLatest = () => request === latestRequest;
		loading.value = true;
		error.value = false;
		try {
			const response = await getSessionFiles(
				rootStore.restApiContext,
				toValue(options.projectId),
				toValue(options.agentId),
				threadId,
				toValue(options.channel),
			);
			if (isLatest()) files.value = response.files;
		} catch {
			if (isLatest()) error.value = true;
		} finally {
			if (isLatest()) loading.value = false;
		}
	}

	watch(
		() => [
			toValue(options.agentId),
			toValue(options.channel),
			toValue(options.threadId),
			toValue(options.enabled),
			toValue(options.isNewSession),
		],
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

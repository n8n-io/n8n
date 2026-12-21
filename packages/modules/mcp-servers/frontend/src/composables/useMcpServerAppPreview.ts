import type { CallToolRequest, CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpServerApp, McpServerDetailResponse } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { computed, onScopeDispose, ref, shallowRef, toRaw, watch } from 'vue';

import { appToolIds } from '../utils/app-tools';

function errorResult(text: string): CallToolResult {
	return { isError: true, content: [{ type: 'text', text }] };
}

export type McpServerAppPreviewSession = {
	/** A new ID for each start, so the frame of an old session is not used again. */
	id: number;
	/** The name of the tool that opens the app. */
	entry: string;
	call: (params: Pick<CallToolRequest['params'], 'name'>) => CallToolResult;
};

/**
 * Runs an app with sample data only. A tool call of the app gets the sample of that tool, and
 * no tool of the server runs.
 */
export function useMcpServerAppPreview(props: {
	app: McpServerApp;
	server: Pick<McpServerDetailResponse, 'tools'>;
	/** The sample data to show. Without it, the saved samples of the app. */
	samples?: McpServerApp['samples'];
}) {
	const i18n = useI18n();
	const samples = computed(() => props.samples ?? props.app.samples);
	const entries = computed(() =>
		props.app.entryToolIds.flatMap((id) => {
			const tool = props.server.tools.find((item) => item.id === id);
			return tool ? [{ value: id, label: tool.toolName }] : [];
		}),
	);
	const entryId = ref(entries.value[0]?.value);
	const session = shallowRef<McpServerAppPreviewSession | null>(null);
	/** The tools that the app called in this session and that have no sample data. */
	const missingSamples = ref<string[]>([]);
	/** A new value for each change of the sample data. The session stays the same. */
	const sampleRevision = ref(0);
	let lastId = 0;

	function call(name: string): CallToolResult {
		const linked = appToolIds(props.app);
		const tool = props.server.tools.find((item) => item.toolName === name && linked.has(item.id));
		if (!tool) return errorResult(i18n.baseText('mcpServers.apps.preview.unavailable'));
		if (!Object.hasOwn(samples.value, name)) {
			if (!missingSamples.value.includes(name)) {
				missingSamples.value = [...missingSamples.value, name];
			}
			return errorResult(i18n.baseText('mcpServers.apps.preview.noSample'));
		}
		return { content: [], structuredContent: toRaw(samples.value[name]) };
	}

	function restart() {
		missingSamples.value = [];
		const entry = entries.value.find((item) => item.value === entryId.value);
		session.value = entry
			? { id: ++lastId, entry: entry.label, call: ({ name }) => call(name) }
			: null;
	}

	// A change of the entry tools can remove the selected one.
	watch(entries, (next) => {
		if (!next.some((item) => item.value === entryId.value)) entryId.value = next[0]?.value;
	});
	// Compare values, because a reload of the server gives new objects with the same content.
	watch(
		() => JSON.stringify([props.app.id, props.app.html, entryId.value, entries.value]),
		restart,
		{ immediate: true },
	);
	// The running app keeps its state. The next call of a tool gets the new sample.
	watch(
		() => JSON.stringify(samples.value),
		() => {
			missingSamples.value = [];
			sampleRevision.value++;
		},
	);
	onScopeDispose(() => {
		session.value = null;
	});

	return { entries, entryId, session, missingSamples, sampleRevision, restart };
}

import type { CallToolRequest, CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpServerApp, McpServerDetailResponse } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { isRecord } from '@n8n/utils/is-record';
import { computed, onScopeDispose, ref, shallowRef, toRaw, watch } from 'vue';

import { appToolIds } from '../utils/app-tools';

function errorResult(text: string): CallToolResult {
	return { isError: true, content: [{ type: 'text', text }] };
}

type Sample = McpServerApp['samples'][string];
type Arguments = Record<string, unknown>;

/**
 * Applies the arguments of a call to the sample, as a filter tool does: an argument with the name
 * of a field keeps the rows that have its value. A sample with one row stays as it is, because it
 * is often the answer of a tool that changes something.
 */
function filterSample(sample: Sample, args: Arguments): Sample {
	const { data } = sample;
	if (!Array.isArray(data) || data.length < 2 || !data.every(isRecord)) return sample;
	const filters = Object.entries(args).filter(([name]) =>
		data.some((row) => Object.hasOwn(row, name)),
	);
	if (filters.length === 0) return sample;
	const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();
	return {
		...sample,
		data: data.filter((row) => filters.every(([name, value]) => same(row[name], value))),
	};
}

/** The arguments that can filter: text, numbers, and booleans. Empty text means no filter. */
function filterArguments(args: Arguments): Arguments {
	return Object.fromEntries(
		Object.entries(args).filter(
			([, value]) => value !== '' && ['string', 'number', 'boolean'].includes(typeof value),
		),
	);
}

export type McpServerAppPreviewSession = {
	/** A new ID for each start, so the frame of an old session is not used again. */
	id: number;
	/** The name of the tool that opens the app. */
	entry: string;
	call: (params: Pick<CallToolRequest['params'], 'name' | 'arguments'>) => CallToolResult;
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
	/** The tools that the app called with inputs that did not change the sample data. */
	const fixedSamples = ref<string[]>([]);
	/** A new value for each change of the sample data. The session stays the same. */
	const sampleRevision = ref(0);
	let lastId = 0;

	function call(name: string, args: Arguments = {}): CallToolResult {
		const linked = appToolIds(props.app);
		const tool = props.server.tools.find((item) => item.toolName === name && linked.has(item.id));
		if (!tool) return errorResult(i18n.baseText('mcpServers.apps.preview.unavailable'));
		if (!Object.hasOwn(samples.value, name)) {
			if (!missingSamples.value.includes(name)) {
				missingSamples.value = [...missingSamples.value, name];
			}
			return errorResult(i18n.baseText('mcpServers.apps.preview.noSample'));
		}
		const sample = toRaw(samples.value[name]);
		const filters = filterArguments(args);
		const structuredContent = filterSample(sample, filters);
		if (
			structuredContent === sample &&
			Object.keys(filters).length > 0 &&
			!fixedSamples.value.includes(name)
		) {
			fixedSamples.value = [...fixedSamples.value, name];
		}
		return { content: [], structuredContent };
	}

	function restart() {
		missingSamples.value = [];
		fixedSamples.value = [];
		const entry = entries.value.find((item) => item.value === entryId.value);
		session.value = entry
			? { id: ++lastId, entry: entry.label, call: (params) => call(params.name, params.arguments) }
			: null;
	}

	// A change of the entry tools can remove the selected one.
	watch(entries, (next) => {
		if (!next.some((item) => item.value === entryId.value)) entryId.value = next[0]?.value;
	});
	// Compare values, because a reload of the server gives new objects with the same content.
	watch(
		() =>
			JSON.stringify([
				props.app.id,
				props.app.html,
				props.app.imageDomains,
				entryId.value,
				entries.value,
			]),
		restart,
		{ immediate: true },
	);
	// The running app keeps its state. The next call of a tool gets the new sample.
	watch(
		() => JSON.stringify(samples.value),
		() => {
			missingSamples.value = missingSamples.value.filter(
				(name) => !Object.hasOwn(samples.value, name),
			);
			fixedSamples.value = [];
			sampleRevision.value++;
		},
	);
	onScopeDispose(() => {
		session.value = null;
	});

	return { entries, entryId, session, missingSamples, fixedSamples, sampleRevision, restart };
}

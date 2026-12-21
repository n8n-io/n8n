import type { CallToolRequest, CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpServerApp, McpServerDetailResponse } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { isRecord } from '@n8n/utils/is-record';
import { computed, onScopeDispose, ref, shallowRef, toRaw, watch } from 'vue';

import { appToolRoles } from '../utils/app-tool-roles';

type ToolInput = Record<string, unknown>;
const MAX_RECORDED_CALLS = 20;
type PreviewCall = { id: number; name: string; input: ToolInput; result: CallToolResult };
type Approval = { name: string; input: ToolInput; decide: (allow: boolean) => void };

function errorResult(text: string): CallToolResult {
	return { isError: true, content: [{ type: 'text', text }] };
}

type PreviewSession = {
	entry: { name: string; arguments: ToolInput };
	call: (params: CallToolRequest['params']) => Promise<CallToolResult>;
};

export function useMcpServerAppPreview(props: {
	app: McpServerApp;
	server: McpServerDetailResponse;
}) {
	const rootStore = useRootStore();
	const i18n = useI18n();
	const mode = ref<'sample' | 'live'>('sample');
	const pending = shallowRef<Approval | null>(null);
	const busy = ref(false);
	const entries = computed(() =>
		props.app.entryToolIds.flatMap((id) => {
			const tool = props.server.tools.find((item) => item.id === id);
			return tool ? [{ value: id, label: tool.toolName }] : [];
		}),
	);
	const entryId = ref(entries.value[0]?.value);
	const input = ref('{}');
	const parsedInput = computed(() => {
		try {
			const value: unknown = JSON.parse(input.value);
			return isRecord(value) ? value : null;
		} catch {
			return null;
		}
	});
	const session = shallowRef<PreviewSession | null>(null);
	const calls = shallowRef<PreviewCall[]>([]);

	function stop() {
		session.value = null;
		pending.value?.decide(false);
		pending.value = null;
		busy.value = false;
		calls.value = [];
	}

	onScopeDispose(stop);
	watch([mode, input, entryId], stop, { flush: 'sync' });
	watch(
		[
			() => props.server.id,
			() => props.server.projectId,
			() => props.server.draftVersionId,
			() => props.app,
		],
		() => {
			stop();
			mode.value = 'sample';
			entryId.value = entries.value[0]?.value;
			input.value = '{}';
		},
		{ deep: true, flush: 'sync' },
	);

	const cancelled = () => errorResult(i18n.baseText('mcpServers.apps.preview.cancelled'));

	async function request(
		active: PreviewSession,
		name: string,
		args: ToolInput,
	): Promise<CallToolResult> {
		if (active !== session.value) return cancelled();
		const { app, server } = props;
		const allowed = appToolRoles(app);
		const tool = server.tools.find((item) => item.toolName === name && allowed.has(item.id));
		if (!tool) return errorResult(i18n.baseText('mcpServers.apps.preview.unavailable'));
		if (mode.value !== 'live') {
			if (!Object.hasOwn(app.samples, name)) {
				return errorResult(i18n.baseText('mcpServers.apps.preview.noSample'));
			}
			return { content: [], structuredContent: toRaw(app.samples[name]) };
		}
		if (busy.value) return errorResult(i18n.baseText('mcpServers.apps.preview.busy'));
		busy.value = true;
		try {
			const approved = await new Promise<boolean>((decide) => {
				pending.value = { name, input: args, decide };
			});
			if (active !== session.value || !approved) return cancelled();
			pending.value = null;
			return await makeRestApiRequest<CallToolResult>(
				rootStore.restApiContext,
				'POST',
				`/projects/${server.projectId}/mcp-servers/${server.id}/apps/preview-call`,
				{ draftVersionId: server.draftVersionId, appId: app.id, toolId: tool.id, arguments: args },
			);
		} catch {
			return errorResult(i18n.baseText('mcpServers.apps.preview.callError'));
		} finally {
			if (active === session.value) {
				busy.value = false;
				pending.value = null;
			}
		}
	}

	function start() {
		const selected = entries.value.find((item) => item.value === entryId.value);
		if (!selected || !parsedInput.value) return;
		stop();
		let lastId = 0;
		const active: PreviewSession = {
			entry: { name: selected.label, arguments: parsedInput.value },
			async call({ name, arguments: args = {} }) {
				const result = await request(active, name, args);
				if (active !== session.value) return cancelled();
				const call = { id: ++lastId, name, input: args, result };
				calls.value = [call, ...calls.value].slice(0, MAX_RECORDED_CALLS);
				return result;
			},
		};
		session.value = active;
	}

	return { mode, pending, busy, entries, entryId, input, parsedInput, session, calls, start, stop };
}

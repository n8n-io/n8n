<script setup lang="ts">
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
import type { McpServerApp, McpServerDetailResponse } from '@n8n/api-types';
import {
	N8nButton,
	N8nCollapsiblePanel,
	N8nInput,
	N8nInputLabel,
	N8nSegmentControl,
	N8nSelect2,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { buildMcpAppHtml } from '@n8n/mcp-apps/builder';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue';

import { useMcpServerAppPreview } from '../composables/useMcpServerAppPreview';

const props = defineProps<{
	app: McpServerApp;
	server: McpServerDetailResponse;
	canUpdate: boolean;
}>();
const i18n = useI18n();
const rootStore = useRootStore();
const sandboxUrl = computed(
	() =>
		`${rootStore.restUrl}/projects/${props.server.projectId}/mcp-servers/${props.server.id}/apps/sandbox`,
);
const { mode, pending, busy, entries, entryId, input, parsedInput, session, calls, start, stop } =
	useMcpServerAppPreview(props);
const modes = computed(() => [
	{ value: 'sample' as const, label: i18n.baseText('mcpServers.apps.preview.sample') },
	{ value: 'live' as const, label: i18n.baseText('mcpServers.apps.preview.live') },
]);
const selectId = useId();
const inputId = useId();
const errorId = useId();
const approvalId = useId();
const approval = useTemplateRef<HTMLDivElement>('approval');
const jsonInput = useTemplateRef<InstanceType<typeof N8nInput>>('jsonInput');
const invalidInput = ref(false);
const frame = useTemplateRef<HTMLIFrameElement>('frame');
const height = ref(320);
const ready = ref(false);
const failed = ref(false);
const expandedCall = ref<number>();

async function run() {
	if (parsedInput.value) return start();
	invalidInput.value = true;
	await nextTick();
	jsonInput.value?.focus();
}

watch(calls, ([latest]) => {
	expandedCall.value = latest?.id;
});
watch(approval, (group) => group?.focus());
watch(
	() => props.canUpdate,
	(canUpdate) => {
		if (!canUpdate) mode.value = 'sample';
	},
	{ flush: 'sync' },
);

watch(input, () => {
	invalidInput.value = false;
});

watch(
	session,
	(active, _, onCleanup) => {
		if (!active) return;
		ready.value = false;
		failed.value = false;
		height.value = 320;
		function fail() {
			if (active !== session.value) return;
			stop();
			failed.value = true;
		}
		const proxy = frame.value?.contentWindow;
		if (!proxy) return fail();

		const preference = window.matchMedia('(prefers-color-scheme: dark)');
		function theme(): 'dark' | 'light' {
			const editor = document.body.dataset.theme;
			const dark = editor ? editor === 'dark' : preference.matches;
			return dark ? 'dark' : 'light';
		}
		const hostContext = {
			theme: theme(),
			displayMode: 'inline' as const,
			toolInfo: { tool: { name: active.entry.name, inputSchema: { type: 'object' as const } } },
		};
		const bridge = new AppBridge(
			null,
			{ name: 'n8n', version: '1' },
			{ serverTools: {} },
			{ hostContext },
		);
		const timeout = window.setTimeout(fail, 15000);
		const updateTheme = () => bridge.setHostContext({ ...hostContext, theme: theme() });
		const observer = new MutationObserver(updateTheme);
		observer.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
		preference.addEventListener('change', updateTheme);
		onCleanup(() => {
			window.clearTimeout(timeout);
			observer.disconnect();
			preference.removeEventListener('change', updateTheme);
			void bridge.close();
		});

		async function loadApp() {
			await bridge.sendSandboxResourceReady({ html: buildMcpAppHtml(props.app.html) });
		}
		bridge.onsandboxready = () => {
			void loadApp().catch(fail);
		};
		bridge.onsizechange = (size) => {
			if (size.height) height.value = Math.min(560, Math.max(180, size.height));
		};
		bridge.oninitialized = () => {
			if (active !== session.value || ready.value || !bridge.getAppVersion()) return;
			ready.value = true;
			window.clearTimeout(timeout);
			void bridge.sendToolInput({ arguments: active.entry.arguments }).catch(fail);
			void active
				.call(active.entry)
				.then(async (result) => {
					if (active === session.value) await bridge.sendToolResult(result);
				})
				.catch(fail);
		};
		bridge.oncalltool = async (params) => {
			if (!ready.value) throw new Error(i18n.baseText('mcpServers.apps.preview.loading'));
			return await active.call(params);
		};
		// Check the source window, not just the origin. All opaque origins report "null".
		void bridge.connect(new PostMessageTransport(proxy, proxy)).catch(fail);
	},
	{ flush: 'post' },
);
</script>

<template>
	<div :class="$style.preview">
		<div :class="$style.row">
			<N8nSegmentControl v-if="canUpdate" v-model="mode" :options="modes" size="small" />
			<N8nText v-else size="small">{{ i18n.baseText('mcpServers.apps.preview.sample') }}</N8nText>
			<N8nButton
				v-if="session"
				variant="outline"
				size="small"
				:label="i18n.baseText('mcpServers.apps.preview.stop')"
				@click="stop"
			/>
			<N8nButton
				v-else
				size="small"
				data-test-id="mcp-app-preview-run"
				:label="i18n.baseText('mcpServers.apps.preview.run')"
				:disabled="!entryId"
				@click="run"
			/>
		</div>
		<N8nText v-if="mode === 'live'" size="small" color="warning">
			{{ i18n.baseText('mcpServers.apps.preview.liveHint') }}
		</N8nText>
		<N8nText v-if="!entries.length" size="small" color="text-light">
			{{ i18n.baseText('mcpServers.apps.preview.noEntry') }}
		</N8nText>
		<div v-else :class="$style.fields">
			<N8nInputLabel
				:label="i18n.baseText('mcpServers.apps.preview.entry')"
				:input-name="selectId"
				size="small"
			>
				<N8nSelect2
					:id="selectId"
					:model-value="entryId"
					:items="entries"
					:disabled="entries.length === 1"
					size="small"
					@update:model-value="typeof $event === 'string' && (entryId = $event)"
				/>
			</N8nInputLabel>
			<N8nInputLabel
				:label="i18n.baseText('mcpServers.apps.preview.input')"
				:input-name="inputId"
				size="small"
			>
				<N8nInput
					:id="inputId"
					ref="jsonInput"
					v-model="input"
					type="textarea"
					:rows="1"
					:class="$style.code"
					:aria-invalid="invalidInput"
					:aria-describedby="invalidInput ? errorId : undefined"
				/>
			</N8nInputLabel>
		</div>
		<N8nText v-if="invalidInput" :id="errorId" role="alert" size="small" color="danger">
			{{ i18n.baseText('mcpServers.apps.preview.invalidInput') }}
		</N8nText>
		<N8nText v-if="failed" role="alert" size="small" color="danger">
			{{ i18n.baseText('mcpServers.apps.preview.loadError') }}
		</N8nText>
		<template v-if="session">
			<div
				v-if="pending"
				ref="approval"
				:class="$style.approval"
				role="group"
				:aria-labelledby="approvalId"
				tabindex="-1"
			>
				<N8nText :id="approvalId" size="small" bold>
					{{
						i18n.baseText('mcpServers.apps.preview.confirm', {
							interpolate: { name: pending.name },
						})
					}}
				</N8nText>
				<pre :class="$style.code">{{ JSON.stringify(pending.input, null, 2) }}</pre>
				<N8nText size="small">{{ i18n.baseText('mcpServers.apps.preview.warning') }}</N8nText>
				<div :class="$style.row">
					<N8nButton
						size="small"
						variant="outline"
						:label="i18n.baseText('generic.cancel')"
						@click="pending.decide(false)"
					/>
					<N8nButton
						size="small"
						:label="i18n.baseText('mcpServers.apps.preview.approve')"
						@click="pending.decide(true)"
					/>
				</div>
			</div>
			<N8nText v-else-if="!ready || busy" role="status" size="small" color="text-light">
				{{
					i18n.baseText(
						ready ? 'mcpServers.apps.preview.running' : 'mcpServers.apps.preview.loading',
					)
				}}
			</N8nText>
			<iframe
				ref="frame"
				:class="$style.frame"
				:title="i18n.baseText('mcpServers.apps.preview.frame')"
				:height="height"
				:inert="!!pending"
				sandbox="allow-scripts"
				referrerpolicy="no-referrer"
				:src="sandboxUrl"
			/>
			<section v-if="calls.length" :class="$style.inspector">
				<N8nText size="small" bold>{{
					i18n.baseText('mcpServers.apps.preview.inspector')
				}}</N8nText>
				<N8nCollapsiblePanel
					v-for="call in calls"
					:key="call.id"
					:title="call.name"
					:model-value="expandedCall === call.id"
					@update:model-value="expandedCall = $event ? call.id : undefined"
				>
					<N8nText size="small">{{ i18n.baseText('mcpServers.apps.preview.input') }}</N8nText>
					<pre :class="$style.code">{{ JSON.stringify(call.input, null, 2) }}</pre>
					<N8nText size="small" :color="call.result.isError ? 'danger' : 'text-base'">{{
						i18n.baseText('mcpServers.apps.preview.result')
					}}</N8nText>
					<pre :class="$style.code">{{ JSON.stringify(call.result, null, 2) }}</pre>
				</N8nCollapsiblePanel>
			</section>
		</template>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/mixins' as scrollbar-mixins;

.preview,
.approval,
.inspector {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	overflow-wrap: anywhere;
}

.row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
}

.fields {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
	gap: var(--spacing--xs);
}

.frame,
.approval {
	width: 100%;
	border: var(--border);
	border-radius: var(--radius);
}

.approval {
	padding: var(--spacing--sm);
	border-color: var(--border-color--warning);
}

.code {
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--xs);
	white-space: pre-wrap;
	max-height: 200px;
	overflow: auto;
	scrollbar-gutter: stable;

	@include scrollbar-mixins.scroll-bar;
}
</style>

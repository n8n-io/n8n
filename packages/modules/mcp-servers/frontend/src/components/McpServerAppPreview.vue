<script setup lang="ts">
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
import type { AppPreviewElement, McpServerApp, McpServerDetailResponse } from '@n8n/api-types';
import { useAppPreviewInspector } from '@n8n/composables/useAppPreviewInspector';
import {
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nIconButton,
	N8nSegmentControl,
	N8nSelect2,
	N8nSpinner,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { buildMcpAppHtml } from '@n8n/mcp-apps/builder';
import { useRootStore } from '@n8n/stores/useRootStore';
import { injectInspectorScript } from '@n8n/utils/app-inspector';
import {
	computed,
	nextTick,
	onBeforeUnmount,
	onMounted,
	ref,
	shallowRef,
	useId,
	useTemplateRef,
	watch,
} from 'vue';

import { useMcpServerAppPreview } from '../composables/useMcpServerAppPreview';

type Theme = 'light' | 'dark';

const DEFAULT_HEIGHT = 320;
const MIN_HEIGHT = 120;
const MAX_HEIGHT = 720;
const LOAD_TIMEOUT_MS = 15000;

const props = defineProps<{
	app: McpServerApp;
	server: Pick<McpServerDetailResponse, 'id' | 'projectId' | 'tools'>;
	/** The sample data to show. Without it, the saved samples of the app. */
	samples?: McpServerApp['samples'];
	/** Shows the action that takes the user to the sample data of a tool. */
	canEditSamples?: boolean;
	inspectable?: boolean;
	elementSelected?: boolean;
}>();

const emit = defineEmits<{
	'edit-sample': [toolName: string];
	'element-selected': [element: AppPreviewElement];
}>();

const i18n = useI18n();
const rootStore = useRootStore();
const sandboxUrl = computed(
	() =>
		`${rootStore.restUrl}/projects/${props.server.projectId}/mcp-servers/${props.server.id}/apps/sandbox`,
);
const { entries, entryId, session, missingSamples, fixedSamples, sampleRevision, restart } =
	useMcpServerAppPreview(props);

const entrySelectId = useId();
const frame = useTemplateRef<HTMLIFrameElement>('frame');
const height = ref(DEFAULT_HEIGHT);
const status = ref<'loading' | 'ready' | 'failed'>('loading');
const bridge = shallowRef<AppBridge | null>(null);
type DisplayMode = 'inline' | 'fullscreen';
const displayMode = ref<DisplayMode>('inline');
/** The last request of the app to the chat. The preview has no chat, so it shows the request. */
const clientRequest = ref<{ kind: 'message' | 'context' | 'link'; text: string } | null>(null);
const clientRequestLabels = {
	message: 'mcpServers.apps.preview.request.message',
	context: 'mcpServers.apps.preview.request.context',
	link: 'mcpServers.apps.preview.request.link',
} as const;
const { inspecting, setInspecting } = useAppPreviewInspector({
	frame,
	origin: () => (props.inspectable && status.value === 'ready' ? 'null' : undefined),
	elementSelected: () => props.elementSelected,
	// The app is an inline document. Its srcdoc URL is not an app route.
	onSelect: ({ tagName, text, selector }) => emit('element-selected', { tagName, text, selector }),
});

const preference = window.matchMedia('(prefers-color-scheme: dark)');
function editorTheme(): Theme {
	const editor = document.body.dataset.theme;
	const dark = editor ? editor === 'dark' : preference.matches;
	return dark ? 'dark' : 'light';
}
/** Starts as the theme of the editor. The user can look at the app in the other theme. */
const theme = ref<Theme>(editorTheme());
const themes = computed(() => [
	{ value: 'light' as const, label: i18n.baseText('mcpServers.apps.preview.theme.light') },
	{ value: 'dark' as const, label: i18n.baseText('mcpServers.apps.preview.theme.dark') },
]);
const followEditorTheme = () => {
	theme.value = editorTheme();
};
const themeObserver = new MutationObserver(followEditorTheme);
onMounted(() => {
	themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
	preference.addEventListener('change', followEditorTheme);
});
onBeforeUnmount(() => {
	themeObserver.disconnect();
	preference.removeEventListener('change', followEditorTheme);
});

function hostContext(toolName: string) {
	return {
		theme: theme.value,
		displayMode: displayMode.value,
		availableDisplayModes: ['inline' as const, 'fullscreen' as const],
		toolInfo: { tool: { name: toolName, inputSchema: { type: 'object' as const } } },
	};
}

function textOf(content: Array<{ type: string; text?: string }> = []) {
	return content.flatMap(({ text }) => text ?? []).join('\n');
}

watch([theme, displayMode], () => {
	if (session.value) bridge.value?.setHostContext(hostContext(session.value.entry));
});

/** Closes the connection to the frame of the session before this one. */
let disconnect: (() => void) | undefined;

/** Connects to the frame of the session. The frame must be in the page. */
function connect() {
	disconnect?.();
	disconnect = undefined;
	const active = session.value;
	if (!active) return;
	function fail() {
		if (active === session.value) status.value = 'failed';
	}
	const proxy = frame.value?.contentWindow;
	if (!proxy) return fail();

	const host = new AppBridge(
		null,
		{ name: 'n8n', version: '1' },
		{ serverTools: {}, message: { text: {} }, updateModelContext: { text: {} }, openLinks: {} },
		{ hostContext: hostContext(active.entry) },
	);
	bridge.value = host;
	const timeout = window.setTimeout(fail, LOAD_TIMEOUT_MS);
	disconnect = () => {
		window.clearTimeout(timeout);
		void host.close();
	};

	host.onsandboxready = () => {
		const html = buildMcpAppHtml(props.app);
		void host
			.sendSandboxResourceReady({
				html: props.inspectable ? injectInspectorScript(html, 'null') : html,
			})
			.catch(fail);
	};
	host.onsizechange = (size) => {
		if (size.height) height.value = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, size.height));
	};
	host.oninitialized = () => {
		if (active !== session.value || status.value !== 'loading' || !host.getAppVersion()) return;
		status.value = 'ready';
		if (inspecting.value) setInspecting(true);
		window.clearTimeout(timeout);
		// The app shows the sample of the tool that opens it, as a client does after the call.
		void host
			.sendToolInput({ arguments: {} })
			.then(async () => await host.sendToolResult(active.call({ name: active.entry })))
			.catch(fail);
	};
	host.oncalltool = async (params) => {
		if (status.value !== 'ready') throw new Error(i18n.baseText('mcpServers.apps.preview.loading'));
		return active.call(params);
	};
	host.onmessage = async ({ content }) => {
		clientRequest.value = { kind: 'message', text: textOf(content) };
		return {};
	};
	host.onupdatemodelcontext = async ({ content }) => {
		clientRequest.value = { kind: 'context', text: textOf(content) };
		return {};
	};
	host.onopenlink = async ({ url }) => {
		clientRequest.value = { kind: 'link', text: url };
		return {};
	};
	host.onrequestdisplaymode = async ({ mode }) => {
		if (mode !== 'pip') displayMode.value = mode;
		return { mode: displayMode.value };
	};
	// Check the source window, not just the origin. All opaque origins report "null".
	void host.connect(new PostMessageTransport(proxy, proxy)).catch(fail);
}

// Before the render: a session that follows a failed one needs its frame in the page again.
// The height stays, so a new start of the same app does not move the page.
watch(session, () => {
	bridge.value = null;
	status.value = 'loading';
	displayMode.value = 'inline';
	clientRequest.value = null;
});
watch(
	() => props.app.id,
	() => {
		height.value = DEFAULT_HEIGHT;
	},
);
// The running app shows edited sample data at once, as a new result of the tool that opens it.
// An app that starts gets the data when it is ready.
watch(sampleRevision, () => {
	const active = session.value;
	if (!active || status.value !== 'ready') return;
	void bridge.value?.sendToolResult(active.call({ name: active.entry })).catch(() => {});
});
watch(session, connect, { flush: 'post' });
// After the tick: a frame that moves in the page during the mount gets a new window, and the
// connection must use the final one.
onMounted(async () => {
	await nextTick();
	connect();
});
onBeforeUnmount(() => disconnect?.());
</script>

<template>
	<section
		:class="$style.preview"
		:aria-label="i18n.baseText('mcpServers.apps.preview.title')"
		data-test-id="mcp-app-preview"
	>
		<header :class="$style.toolbar">
			<div v-if="inspecting" :class="$style.title">
				<N8nText
					size="small"
					color="text-light"
					:class="$style.hint"
					data-test-id="app-preview-inspect-hint"
				>
					{{ i18n.baseText('apps.preview.inspect.hint') }}
				</N8nText>
				<N8nButton
					variant="outline"
					size="xsmall"
					data-test-id="app-preview-inspect-cancel"
					@click="setInspecting(false)"
				>
					{{ i18n.baseText('generic.cancel') }}
				</N8nButton>
			</div>
			<div v-else :class="$style.title">
				<N8nText tag="h2" step="sm" bold>
					{{ i18n.baseText('mcpServers.apps.preview.title') }}
				</N8nText>
				<N8nTooltip :content="i18n.baseText('mcpServers.apps.preview.sampleHint')">
					<N8nBadge size="small" variant="outline">
						{{ i18n.baseText('mcpServers.apps.samples') }}
					</N8nBadge>
				</N8nTooltip>
			</div>
			<div :class="$style.actions">
				<label v-if="entries.length > 1" :for="entrySelectId" :class="$style.entry">
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('mcpServers.apps.preview.entry') }}
					</N8nText>
					<N8nSelect2
						:id="entrySelectId"
						:model-value="entryId"
						:items="entries"
						size="small"
						@update:model-value="typeof $event === 'string' && (entryId = $event)"
					/>
				</label>
				<N8nSegmentControl
					v-model="theme"
					:class="{ [$style.hideOnNarrow]: inspecting && entries.length === 1 }"
					:options="themes"
					size="small"
					:aria-label="i18n.baseText('mcpServers.apps.preview.theme')"
					data-test-id="mcp-app-preview-theme"
				/>
				<N8nTooltip v-if="inspectable" :content="i18n.baseText('apps.preview.inspect.select')">
					<N8nButton
						icon="mouse-pointer"
						variant="ghost"
						size="small"
						:class="{ [$style.active]: inspecting }"
						:aria-pressed="inspecting"
						:disabled="status !== 'ready'"
						data-test-id="app-preview-select"
						@click="setInspecting(!inspecting)"
					>
						{{ i18n.baseText('apps.preview.inspect.selectLabel') }}
					</N8nButton>
				</N8nTooltip>
				<N8nTooltip :content="i18n.baseText('mcpServers.apps.preview.reload')">
					<N8nIconButton
						icon="refresh-cw"
						variant="ghost"
						size="small"
						:aria-label="i18n.baseText('mcpServers.apps.preview.reload')"
						:disabled="!session"
						data-test-id="mcp-app-preview-reload"
						@click="restart"
					/>
				</N8nTooltip>
			</div>
		</header>

		<div :class="$style.stage" :style="{ colorScheme: theme }">
			<div v-if="!session" :class="$style.message" data-test-id="mcp-app-preview-no-entry">
				<N8nIcon icon="app-window" size="xlarge" color="text-light" />
				<N8nText bold>{{ i18n.baseText('mcpServers.apps.preview.noEntry') }}</N8nText>
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('mcpServers.apps.preview.noEntry.description') }}
				</N8nText>
			</div>
			<div
				v-else-if="status === 'failed'"
				:class="$style.message"
				role="alert"
				data-test-id="mcp-app-preview-error"
			>
				<N8nIcon icon="triangle-alert" size="xlarge" color="warning" />
				<N8nText bold>{{ i18n.baseText('mcpServers.apps.preview.loadError') }}</N8nText>
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('mcpServers.apps.preview.loadError.description') }}
				</N8nText>
				<N8nButton
					variant="outline"
					size="small"
					icon="refresh-cw"
					:label="i18n.baseText('mcpServers.apps.preview.reload')"
					@click="restart"
				/>
			</div>
			<template v-else>
				<div
					v-if="status === 'loading'"
					:class="$style.loading"
					data-test-id="mcp-app-preview-loading"
				>
					<N8nSpinner />
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('mcpServers.apps.preview.loading') }}
					</N8nText>
				</div>
				<iframe
					:key="session.id"
					ref="frame"
					:class="[$style.frame, { [$style.hidden]: status === 'loading' }]"
					:title="
						i18n.baseText('mcpServers.apps.preview.frame', { interpolate: { name: app.name } })
					"
					:height="displayMode === 'fullscreen' ? MAX_HEIGHT : height"
					sandbox="allow-scripts"
					referrerpolicy="no-referrer"
					:src="sandboxUrl"
					data-test-id="mcp-app-preview-frame"
				/>
			</template>
		</div>

		<div
			v-if="clientRequest"
			:class="$style.note"
			role="status"
			data-test-id="mcp-app-preview-client-request"
		>
			<N8nText size="small" color="text-light">
				{{ i18n.baseText(clientRequestLabels[clientRequest.kind]) }}
			</N8nText>
			<N8nText size="small" :class="$style.requestText">{{ clientRequest.text }}</N8nText>
		</div>
		<div
			v-if="fixedSamples.length"
			:class="$style.note"
			data-test-id="mcp-app-preview-fixed-sample"
		>
			<N8nText size="small" color="text-light">
				{{
					i18n.baseText('mcpServers.apps.preview.fixedSample', {
						interpolate: { tools: fixedSamples.join(', ') },
					})
				}}
			</N8nText>
		</div>
		<N8nCallout
			v-if="missingSamples.length"
			theme="warning"
			slim
			:class="$style.missing"
			data-test-id="mcp-app-preview-missing-sample"
		>
			{{
				i18n.baseText('mcpServers.apps.preview.missingSample', {
					interpolate: { tools: missingSamples.join(', ') },
				})
			}}
			<template v-if="canEditSamples" #trailingContent>
				<N8nButton
					variant="ghost"
					size="small"
					:label="i18n.baseText('mcpServers.apps.preview.addSample')"
					@click="emit('edit-sample', missingSamples[0])"
				/>
			</template>
		</N8nCallout>
	</section>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.preview {
	display: flex;
	flex-direction: column;
	overflow: hidden;
	border: var(--border);
	border-radius: var(--radius--lg);
	background-color: var(--background--surface);
}

.toolbar {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
	padding: var(--spacing--2xs) var(--spacing--sm);
	border-bottom: var(--border);
}

.title,
.actions,
.entry {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

// Keep the frame in place when the selection hint replaces the title.
.title {
	flex: 1 0 10rem;
	min-width: 0;
}

.hint {
	@include utils.utils-ellipsis;
}

.actions {
	flex-wrap: wrap;
	margin-inline-start: auto;
}

@container mcp-server-editor (max-width: 36rem) {
	.hideOnNarrow {
		display: none;
	}
}

.active {
	background: var(--background--active);
}

.stage {
	position: relative;
	display: flex;
	padding: var(--spacing--md);
	background-color: var(--background--subtle);
}

.frame {
	display: block;
	width: 100%;
	border: var(--border);
	border-radius: var(--radius--lg);
	background-color: var(--background--surface);

	&.hidden {
		visibility: hidden;
	}
}

.loading,
.message {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--2xs);
	text-align: center;
}

.loading {
	position: absolute;
	inset: 0;
}

.message {
	flex: 1;
	min-height: var(--spacing--5xl);
	padding: var(--spacing--lg);
	overflow-wrap: anywhere;
}

.note {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	padding: 0 var(--spacing--sm) var(--spacing--sm);
	background-color: var(--background--subtle);
}

.requestText {
	overflow-wrap: anywhere;
	white-space: pre-wrap;
}

.missing {
	margin: 0 var(--spacing--sm) var(--spacing--sm);
}
</style>

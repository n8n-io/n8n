<script setup lang="ts">
import type {
	AppPreviewElement,
	McpServerApp,
	McpServerDetailResponse,
	McpServerResponse,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nActionDropdown,
	N8nAlertDialog,
	N8nButton,
	N8nEmptyState,
	N8nIcon,
	N8nText,
	type ActionDropdownItem,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, useTemplateRef, watch } from 'vue';

import { getMcpServer, getToolDetail, updateMcpServer } from '../mcp-servers.api';
import { appTools } from '../utils/app-tools';
import McpServerAppPreview from './McpServerAppPreview.vue';
import McpServerAppSamples from './McpServerAppSamples.vue';

// The page of one app of a server: how the app looks with its sample data. The Assistant
// changes the app. The user changes only the sample data here.
const props = defineProps<{
	projectId: string;
	serverId: string;
	appId: string;
	serverName: string;
	canUpdate: boolean;
	/** Shows "Edit with Assistant". Off inside the Assistant, where the chat is next to this page. */
	assistantAvailable: boolean;
	artifactMode: boolean;
	elementSelected?: boolean;
	/** A new value loads the app again, after the Assistant changed the server. */
	refreshKey: number;
}>();

const emit = defineEmits<{
	back: [];
	'server-updated': [server: McpServerResponse, apps: McpServerApp[]];
	'edit-with-assistant': [app: McpServerApp];
	'element-selected': [element: AppPreviewElement];
}>();

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();
const latestFetch = useLatestFetch();

const server = ref<McpServerDetailResponse | null>(null);
const loading = ref(true);
const saving = ref(false);
const removeOpen = ref(false);
/** The sample data in the editor that is not saved. The preview shows it. */
const editedSamples = ref<McpServerApp['samples'] | null>(null);
const samplesPanel = useTemplateRef<{ focus: (toolName: string) => void }>('samplesPanel');

const app = computed(() => server.value?.apps?.find(({ id }) => id === props.appId) ?? null);
const tools = computed(() =>
	app.value && server.value ? appTools(app.value, server.value.tools) : [],
);
const subtitle = computed(() => {
	const entries = tools.value.filter(({ entry }) => entry).map(({ name }) => name);
	return entries.length
		? i18n.baseText('mcpServers.apps.opensFrom', { interpolate: { tools: entries.join(', ') } })
		: i18n.baseText('mcpServers.apps.description');
});
const menu = computed<Array<ActionDropdownItem<'remove'>>>(() => [
	{
		id: 'remove',
		label: i18n.baseText('mcpServers.apps.remove'),
		icon: 'trash-2',
		variant: 'destructive',
	},
]);

async function load() {
	const isLatest = latestFetch.next();
	try {
		const next = await getMcpServer(rootStore.restApiContext, props.projectId, props.serverId);
		if (isLatest()) server.value = next;
	} catch (error) {
		if (isLatest()) toast.showError(error, i18n.baseText('mcpServers.server.load.error'));
	} finally {
		if (isLatest()) loading.value = false;
	}
}

watch(
	[() => props.projectId, () => props.serverId],
	async () => {
		server.value = null;
		loading.value = true;
		await load();
	},
	{ immediate: true },
);
watch(
	() => props.refreshKey,
	async () => await load(),
);
watch(
	() => props.appId,
	() => {
		editedSamples.value = null;
		removeOpen.value = false;
	},
);

/** Saves the apps of the server against the draft that this page shows. */
async function saveApps(apps: McpServerApp[], errorTitle: string) {
	const current = server.value;
	if (!current || saving.value) return false;
	saving.value = true;
	try {
		const updated = await updateMcpServer(rootStore.restApiContext, props.projectId, current.id, {
			apps,
			draftVersionId: current.draftVersionId,
		});
		latestFetch.invalidate();
		server.value = { ...current, ...updated, apps };
		emit('server-updated', updated, apps);
		return true;
	} catch (error) {
		if (error instanceof ResponseError && error.httpStatusCode === 409) {
			toast.showError(error, i18n.baseText('mcpServers.apps.conflict'));
			// The next save uses the new draft. The fields keep the edits of the user.
			void load();
		} else {
			toast.showError(error, errorTitle);
		}
		return false;
	} finally {
		saving.value = false;
	}
}

async function saveSamples(samples: McpServerApp['samples']) {
	const current = app.value;
	if (!current || !server.value?.apps) return;
	const apps = server.value.apps.map((item) =>
		item.id === current.id ? { ...item, samples } : item,
	);
	if (await saveApps(apps, i18n.baseText('mcpServers.apps.saveError'))) {
		toast.showMessage({ type: 'success', title: i18n.baseText('mcpServers.apps.samples.saved') });
	}
}

async function loadLastRun(toolId: string) {
	try {
		const { lastResult } = await getToolDetail(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
			toolId,
		);
		if (!lastResult) {
			toast.showMessage({
				type: 'info',
				title: i18n.baseText('mcpServers.apps.samples.lastRun.none'),
			});
		}
		return lastResult;
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.apps.samples.lastRun.error'));
		return undefined;
	}
}

async function remove() {
	const current = app.value;
	if (!current || !server.value?.apps) return;
	const apps = server.value.apps.filter(({ id }) => id !== current.id);
	if (await saveApps(apps, i18n.baseText('mcpServers.apps.removeError'))) {
		removeOpen.value = false;
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('mcpServers.apps.removed', { interpolate: { name: current.name } }),
		});
		emit('back');
	}
}
</script>

<template>
	<div :class="$style.page" data-test-id="mcp-server-app-page">
		<div>
			<N8nButton
				variant="ghost"
				size="small"
				icon="arrow-left"
				:label="serverName"
				:aria-label="i18n.baseText('mcpServers.apps.back', { interpolate: { name: serverName } })"
				:class="$style.back"
				data-test-id="mcp-server-app-back"
				@click="emit('back')"
			/>
		</div>
		<N8nLoading v-if="loading && !server" :rows="3" />
		<N8nEmptyState
			v-else-if="!server || !app"
			:icon="{ type: 'icon', value: 'app-window' }"
			:heading="i18n.baseText('mcpServers.apps.notFound.heading')"
			:description="i18n.baseText('mcpServers.apps.notFound.description')"
			:button-text="i18n.baseText('mcpServers.apps.notFound.button')"
			data-test-id="mcp-server-app-not-found"
			@click:button="emit('back')"
		/>
		<template v-else>
			<header :class="$style.header">
				<div :class="$style.identity">
					<div :class="$style.icon" aria-hidden="true">
						<N8nIcon icon="app-window" :size="24" />
					</div>
					<div :class="$style.copy">
						<N8nText
							tag="h1"
							step="2xl"
							bold
							color="text-dark"
							:class="$style.name"
							data-test-id="mcp-server-app-name"
						>
							{{ app.name }}
						</N8nText>
						<N8nText size="small" color="text-light" :class="$style.name">
							{{ subtitle }}
						</N8nText>
						<N8nText
							v-if="app.imageDomains?.length"
							size="small"
							color="text-light"
							:class="$style.name"
							data-test-id="mcp-server-app-image-domains"
						>
							{{
								i18n.baseText('mcpServers.apps.imageDomains', {
									interpolate: { domains: app.imageDomains.join(', ') },
								})
							}}
						</N8nText>
					</div>
				</div>
				<div :class="$style.actions">
					<N8nButton
						v-if="assistantAvailable"
						variant="outline"
						size="small"
						icon="n8n-assistant"
						:label="i18n.baseText('mcpServers.apps.editWithAssistant')"
						data-test-id="mcp-server-app-assistant-button"
						data-attr="mcp-server-app-assistant-button"
						@click="emit('edit-with-assistant', app)"
					/>
					<N8nActionDropdown
						v-if="canUpdate"
						:items="menu"
						activator-icon="ellipsis"
						activator-size="medium"
						icon-size="medium"
						placement="bottom-end"
						:aria-label="i18n.baseText('mcpServers.apps.menu')"
						data-test-id="mcp-server-app-menu"
						@select="removeOpen = true"
					/>
				</div>
			</header>

			<N8nText
				v-if="artifactMode && canUpdate"
				size="small"
				color="text-light"
				data-test-id="mcp-server-app-assistant-hint"
			>
				{{ i18n.baseText('mcpServers.apps.assistantHint') }}
			</N8nText>

			<McpServerAppPreview
				:app="app"
				:server="server"
				:samples="editedSamples ?? undefined"
				:can-edit-samples="canUpdate"
				:inspectable="artifactMode && canUpdate"
				:element-selected="elementSelected"
				@element-selected="emit('element-selected', $event)"
				@edit-sample="samplesPanel?.focus($event)"
			/>

			<McpServerAppSamples
				ref="samplesPanel"
				:tools="tools"
				:samples="app.samples"
				:can-update="canUpdate"
				:saving="saving"
				:load-last-run="loadLastRun"
				@edit="editedSamples = $event"
				@save="saveSamples"
			/>

			<N8nAlertDialog
				:open="removeOpen"
				:title="i18n.baseText('mcpServers.apps.removeTitle', { interpolate: { name: app.name } })"
				:description="i18n.baseText('mcpServers.apps.removeDescription')"
				:action-label="i18n.baseText('mcpServers.apps.remove')"
				:cancel-label="i18n.baseText('generic.cancel')"
				action-variant="destructive"
				:loading="saving"
				@update:open="!saving && (removeOpen = $event)"
				@action="remove"
			/>
		</template>
	</div>
</template>

<style lang="scss" module>
.page {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
	padding-block: var(--spacing--sm) var(--spacing--2xl);
}

.back {
	margin-inline-start: calc(-1 * var(--spacing--2xs));
	max-width: 100%;
}

.header {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.identity {
	display: flex;
	align-items: center;
	gap: var(--spacing--md);
	flex: 1 1 var(--spacing--5xl);
	min-width: 0;
}

.icon {
	display: flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	width: var(--height--3xl);
	height: var(--height--3xl);
	border-radius: var(--radius--lg);
	border: var(--border);
	background-color: var(--background--subtle);
	color: var(--text-color);
}

.copy {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.name {
	overflow-wrap: anywhere;
}

.actions {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}
</style>

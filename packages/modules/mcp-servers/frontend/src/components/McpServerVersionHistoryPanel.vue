<script setup lang="ts">
import {
	MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH,
	MCP_SERVER_VERSION_NAME_MAX_LENGTH,
	type McpServerPublishEventResponse,
	type McpServerResponse,
	type McpServerVersionResponse,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import { generateVersionLabelFromId } from '@n8n/composables/useWorkflowVersionLabel';
import {
	N8nActionDropdown,
	N8nAlertDialog,
	N8nBadge,
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nIconButton,
	N8nInput,
	N8nInputLabel,
	N8nLoading2,
	N8nTabs,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, nextTick, onBeforeUnmount, ref, useId, useTemplateRef, watch } from 'vue';

import {
	listMcpServerPublishEvents,
	listMcpServerVersions,
	nameMcpServerVersion,
	restoreMcpServerVersion,
} from '../mcp-servers.api';

const props = defineProps<{ server: McpServerResponse; canUpdate: boolean }>();
const emit = defineEmits<{ close: []; restored: [server: McpServerResponse] }>();
const tab = defineModel<'versions' | 'timeline'>('tab', { required: true });
const i18n = useI18n();
const rootStore = useRootStore();
const toast = useToast();
const latestFetch = useLatestFetch();
const tabs = computed(() => [
	{ value: 'versions' as const, label: i18n.baseText('mcpServers.history.versions') },
	{ value: 'timeline' as const, label: i18n.baseText('mcpServers.history.timeline') },
]);
const dateFormat = new Intl.DateTimeFormat(undefined, {
	dateStyle: 'medium',
	timeStyle: 'short',
	hour12: false,
});
type Entry = McpServerVersionResponse | McpServerPublishEventResponse;
const items = ref<Entry[]>([]);
const loading = ref(false);
const failed = ref(false);
const hasMore = ref(false);

function versionNumber(value: number) {
	return i18n.baseText('mcpServers.history.versionNumber', {
		interpolate: { version: String(value) },
	});
}

function title(item: Entry) {
	if ('event' in item) {
		if (item.event === 'unpublished') return i18n.baseText('mcpServers.history.unpublished');
		const version =
			item.number !== null
				? versionNumber(item.number)
				: item.labelName || generateVersionLabelFromId(item.versionId);
		return i18n.baseText('mcpServers.history.published', { interpolate: { version } });
	}
	return (
		item.labelName ||
		(item.number !== null ? versionNumber(item.number) : generateVersionLabelFromId(item.id))
	);
}

const rows = computed(() =>
	items.value.map((item) => ({
		id: item.id,
		title: title(item),
		version: 'event' in item ? null : item,
		live: 'event' in item ? item.event === 'published' : item.isPublished,
		createdAt: item.createdAt,
		author: item.author ?? i18n.baseText('mcpServers.connections.unknownPerson'),
	})),
);

async function load() {
	const isLatest = latestFetch.next();
	const { projectId, id } = props.server;
	const getPage = tab.value === 'versions' ? listMcpServerVersions : listMcpServerPublishEvents;
	loading.value = true;
	failed.value = false;
	try {
		const page = await getPage(rootStore.restApiContext, projectId, id, items.value.length);
		if (!isLatest()) return;
		items.value.push(...page.items);
		hasMore.value = items.value.length < page.total;
	} catch (error) {
		if (!isLatest()) return;
		failed.value = true;
		toast.showError(error, i18n.baseText('mcpServers.history.loadError'));
	} finally {
		if (isLatest()) loading.value = false;
	}
}

watch(
	[tab, () => props.server.draftVersionId, () => props.server.publishState.publishedVersionNumber],
	() => {
		items.value = [];
		hasMore.value = false;
		void load();
	},
	{ immediate: true },
);
onBeforeUnmount(latestFetch.invalidate);

const restoring = ref<{ version: McpServerVersionResponse; draftVersionId: string } | null>(null);
const editing = ref<McpServerVersionResponse | null>(null);
const versionName = ref('');
const nameInput = useTemplateRef<{ focus: () => void }>('nameInput');
const nameErrorId = useId();
const nameSubmitted = ref(false);
const nameInvalid = computed(() => nameSubmitted.value && !versionName.value.trim());
const description = ref('');
const saving = ref(false);

const actions = computed(() => [
	{ id: 'restore', label: i18n.baseText('workflowHistory.item.actions.restore') },
	{ id: 'name', label: i18n.baseText('generic.nameVersion') },
]);

function onAction(action: string, version: McpServerVersionResponse | null) {
	if (!version) return;
	if (action === 'restore') {
		restoring.value = { version, draftVersionId: props.server.draftVersionId };
		return;
	}
	nameSubmitted.value = false;
	editing.value = version;
	versionName.value = version.labelName ?? '';
	description.value = version.labelDescription ?? '';
}

async function restore() {
	if (!restoring.value || !props.canUpdate || saving.value) return;
	const { version, draftVersionId } = restoring.value;
	saving.value = true;
	try {
		const result = await restoreMcpServerVersion(
			rootStore.restApiContext,
			props.server.projectId,
			props.server.id,
			version.id,
			{ draftVersionId },
		);
		emit('restored', result);
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.history.restoreError'));
	} finally {
		saving.value = false;
	}
}

async function saveName() {
	const version = editing.value;
	if (!version || !props.canUpdate || saving.value) return;
	nameSubmitted.value = true;
	if (nameInvalid.value) {
		await nextTick();
		nameInput.value?.focus();
		return;
	}
	const name = versionName.value.trim();
	const note = description.value.trim();
	saving.value = true;
	try {
		await nameMcpServerVersion(
			rootStore.restApiContext,
			props.server.projectId,
			props.server.id,
			version.id,
			{ versionName: name, description: note || undefined },
		);
		version.labelName = name;
		version.labelDescription = note || null;
		editing.value = null;
		toast.showMessage({ type: 'success', title: i18n.baseText('mcpServers.history.nameSuccess') });
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.history.nameError'));
	} finally {
		saving.value = false;
	}
}
</script>

<template>
	<aside :class="$style.panel" :aria-label="i18n.baseText('menuActions.versionHistory')">
		<header :class="$style.header">
			<N8nText bold>{{ i18n.baseText('menuActions.versionHistory') }}</N8nText>
			<N8nIconButton
				icon="x"
				variant="ghost"
				size="small"
				:aria-label="i18n.baseText('generic.close')"
				@click="emit('close')"
			/>
		</header>
		<N8nTabs v-model="tab" :options="tabs" :class="$style.tabs" />
		<div :key="tab" :class="$style.list">
			<ol v-if="items.length">
				<li
					v-for="row in rows"
					:key="row.id"
					:class="[$style.item, { [$style.live]: row.live, [$style.draft]: row.version?.isDraft }]"
				>
					<div :class="$style.details">
						<div :class="$style.title">
							<N8nText v-if="row.version?.isDraft" size="small" bold>{{
								i18n.baseText('mcpServers.history.currentDraft')
							}}</N8nText>
							<N8nText size="small" bold>{{ row.title }}</N8nText>
							<N8nBadge v-if="row.version?.labelName && row.version.number !== null">{{
								versionNumber(row.version.number)
							}}</N8nBadge>
							<N8nBadge v-if="row.version?.isPublished" variant="success">{{
								i18n.baseText('mcpServers.history.publishedBadge')
							}}</N8nBadge>
						</div>
						<N8nText size="xsmall" color="text-light">
							<time :datetime="row.createdAt">{{
								dateFormat.format(new Date(row.createdAt))
							}}</time>
							· {{ row.author }}
						</N8nText>
						<N8nText v-if="row.version?.labelDescription" size="xsmall" color="text-light">{{
							row.version.labelDescription
						}}</N8nText>
					</div>
					<N8nActionDropdown
						v-if="canUpdate && row.version && !row.version.isDraft"
						:aria-label="i18n.baseText('mcpServers.history.actions')"
						:items="actions"
						placement="bottom-end"
						activator-size="small"
						@select="onAction($event, row.version)"
					/>
				</li>
			</ol>
			<N8nText
				v-else-if="!loading && !failed"
				:class="$style.header"
				size="small"
				color="text-light"
			>
				{{
					i18n.baseText(
						tab === 'versions' ? 'mcpServers.history.empty' : 'mcpServers.history.timelineEmpty',
					)
				}}
			</N8nText>
			<N8nLoading2 v-if="loading && !items.length" :rows="3" />
			<N8nButton
				v-else-if="failed || hasMore"
				variant="ghost"
				:loading="loading"
				:disabled="loading"
				:label="i18n.baseText(failed ? 'generic.retry' : 'mcpServers.history.loadMore')"
				@click="load"
			/>
		</div>
		<N8nAlertDialog
			v-if="restoring"
			open
			:title="
				i18n.baseText('mcpServers.history.restoreTitle', {
					interpolate: { version: title(restoring.version) },
				})
			"
			:description="i18n.baseText('mcpServers.history.restoreDescription')"
			:action-label="i18n.baseText('workflowHistory.item.actions.restore')"
			:cancel-label="i18n.baseText('generic.cancel')"
			:loading="saving"
			@update:open="!saving && (restoring = null)"
			@action="restore"
		/>
		<N8nDialog
			:open="!!editing"
			:header="i18n.baseText('generic.nameVersion')"
			:aria-description="i18n.baseText('mcpServers.history.editDescription')"
			size="small"
			@update:open="!saving && (editing = null)"
		>
			<N8nDialogBody :class="$style.form">
				<N8nInputLabel
					:label="i18n.baseText('mcpServers.publish.dialog.versionName')"
					input-name="mcp-version-name"
					required
				>
					<N8nInput
						id="mcp-version-name"
						ref="nameInput"
						v-model="versionName"
						:aria-invalid="nameInvalid ? 'true' : undefined"
						:aria-describedby="nameInvalid ? nameErrorId : undefined"
						:maxlength="MCP_SERVER_VERSION_NAME_MAX_LENGTH"
						:disabled="saving"
						@keydown.enter.prevent="saveName"
					/>
					<N8nText v-if="nameInvalid" :id="nameErrorId" size="small" color="danger">
						{{ i18n.baseText('mcpServers.history.nameRequired') }}
					</N8nText>
				</N8nInputLabel>
				<N8nInputLabel
					:label="i18n.baseText('mcpServers.publish.dialog.description')"
					input-name="mcp-version-description"
				>
					<N8nInput
						id="mcp-version-description"
						v-model="description"
						type="textarea"
						:rows="2"
						:maxlength="MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH"
						:disabled="saving"
					/>
				</N8nInputLabel>
			</N8nDialogBody>
			<N8nDialogFooter>
				<N8nButton
					variant="ghost"
					:label="i18n.baseText('generic.cancel')"
					:disabled="saving"
					@click="editing = null"
				/>
				<N8nButton
					variant="solid"
					:label="i18n.baseText('generic.save')"
					:loading="saving"
					:disabled="saving"
					@click="saveName"
				/>
			</N8nDialogFooter>
		</N8nDialog>
	</aside>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/mixins' as scrollbar-mixins;

.panel {
	position: absolute;
	inset-block: 0;
	inset-inline-end: 0;
	z-index: 1;
	display: flex;
	flex-direction: column;
	width: min(22.5rem, 100%);
	background: var(--background--surface);
	border-inline-start: var(--border);
	box-shadow: var(--shadow--lg);
}

.header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: var(--spacing--sm) var(--spacing--md);
}

.tabs {
	padding: 0 var(--spacing--md);
}

.list {
	overflow-y: auto;
	overscroll-behavior: contain;
	scrollbar-gutter: stable;
	padding: var(--spacing--xs) 0;

	@include scrollbar-mixins.scroll-bar;

	ol {
		margin: 0;
		padding: 0;
	}
}

.item {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--xs);
	padding: var(--spacing--xs) var(--spacing--md);

	&::before {
		content: '';
		flex-shrink: 0;
		width: var(--spacing--2xs);
		height: var(--spacing--2xs);
		margin-top: var(--spacing--4xs);
		border-radius: 50%;
		background: var(--border-color);
	}

	&:hover {
		background: var(--background--hover);
	}
}

.draft::before {
	background: var(--icon-color--warning);
}

.live::before {
	background: var(--icon-color--success);
}

.details {
	display: flex;
	flex: 1;
	flex-direction: column;
	gap: var(--spacing--5xs);
	overflow-wrap: anywhere;
}

.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.title {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--3xs);
}
</style>

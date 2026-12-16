<script setup lang="ts">
import type { McpServerEventTypeResponse } from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, onMounted, ref, watch } from 'vue';

import { listMcpServerEvents } from '../mcp-servers.api';
import McpServerCapabilitySubSection from './McpServerCapabilitySubSection.vue';
import McpServerEventAddModal from './McpServerEventAddModal.vue';
import McpServerEventChip from './McpServerEventChip.vue';
import McpServerEventModal from './McpServerEventModal.vue';

// The Events group of the Capabilities panel: the event types of the server as chips, with the
// modals that add, change, and remove an event type.
const props = defineProps<{
	projectId: string;
	serverId: string;
	canUpdate: boolean;
	/** A new value loads the event types again, after the Assistant changed the server. */
	refreshKey?: number;
}>();

const emit = defineEmits<{
	/** The number of event types, after each load, add, and remove. */
	changed: [count: number];
}>();

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();
const latestFetch = useLatestFetch();

const events = ref<McpServerEventTypeResponse[]>([]);
/** Before the first load, the section does not know the event types of the server. */
const loaded = ref(false);
const addOpen = ref(false);
const selectedEventId = ref<string | null>(null);
/** The event types that are new on the page. Their chips show a short highlight. */
const highlightedIds = ref(new Set<string>());

const selectedEvent = computed(
	() => events.value.find(({ id }) => id === selectedEventId.value) ?? null,
);

async function load({ highlightNew = false } = {}) {
	const isLatest = latestFetch.next();
	try {
		const next = await listMcpServerEvents(
			rootStore.restApiContext,
			props.projectId,
			props.serverId,
		);
		if (!isLatest()) return;
		const known = new Set(events.value.map(({ id }) => id));
		highlightedIds.value = new Set(
			highlightNew ? next.filter(({ id }) => !known.has(id)).map(({ id }) => id) : [],
		);
		events.value = next;
		loaded.value = true;
		if (selectedEventId.value && !selectedEvent.value) selectedEventId.value = null;
	} catch (error) {
		if (isLatest()) toast.showError(error, i18n.baseText('mcpServers.events.loadError'));
	}
}

function onAdded(event: McpServerEventTypeResponse) {
	// A newer load can hold the new event type already.
	latestFetch.invalidate();
	events.value = [...events.value.filter(({ id }) => id !== event.id), event];
	highlightedIds.value = new Set([event.id]);
}

function onUpdated(event: McpServerEventTypeResponse) {
	events.value = events.value.map((current) => (current.id === event.id ? event : current));
}

function onRemoved(event: McpServerEventTypeResponse) {
	events.value = events.value.filter(({ id }) => id !== event.id);
	if (selectedEventId.value === event.id) selectedEventId.value = null;
}

watch(
	() => (loaded.value ? events.value.length : undefined),
	(count) => {
		if (count !== undefined) emit('changed', count);
	},
);

watch(
	() => props.refreshKey,
	async () => await load({ highlightNew: true }),
);

onMounted(() => {
	void load();
});
</script>

<template>
	<McpServerCapabilitySubSection
		:title="i18n.baseText('mcpServers.events.title')"
		:description="i18n.baseText('mcpServers.events.description')"
		:item-count="events.length"
		:add-label="i18n.baseText('mcpServers.events.add')"
		add-button-test-id="mcp-server-add-event"
		add-button-attr="mcp-server-add-event"
		:hide-add="!canUpdate"
		:empty-text="i18n.baseText('mcpServers.events.empty')"
		empty-test-id="mcp-server-empty-events"
		data-test-id="mcp-server-row-events"
		@add="addOpen = true"
	>
		<McpServerEventChip
			v-for="event in events"
			:key="event.id"
			:event="event"
			:highlighted="highlightedIds.has(event.id)"
			@click="selectedEventId = event.id"
		/>
	</McpServerCapabilitySubSection>

	<McpServerEventAddModal
		v-if="canUpdate"
		v-model:open="addOpen"
		:project-id="projectId"
		:server-id="serverId"
		:events="events"
		@added="onAdded"
	/>

	<McpServerEventModal
		:project-id="projectId"
		:server-id="serverId"
		:event="selectedEvent"
		:can-update="canUpdate"
		@close="selectedEventId = null"
		@updated="onUpdated"
		@removed="onRemoved"
	/>
</template>

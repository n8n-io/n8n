<script setup lang="ts">
import type { McpServerSkillCandidate, McpServerToolResponse } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import type { SlotSkillConnectionItem, SlotToolConnectionItem } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch } from 'vue';

import { addSkills } from '../mcp-servers.api';
import McpServerAddModal from './McpServerAddModal.vue';

// "Add skill": the skills of the project and the instance skills. Each "Add" saves one skill at
// once, so the builder adds several skills before closing the modal.
const props = defineProps<{
	projectId: string;
	serverId: string;
	candidates: McpServerSkillCandidate[];
	loading: boolean;
}>();

const emit = defineEmits<{
	added: [skill: McpServerToolResponse];
	search: [query: string];
	/** A click on a skill that the server has: the parent shows the skill. */
	open: [skillId: string];
}>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();

/** Skills that this modal added, so their rows say "Already added" before the next load. */
const addedIds = ref(new Set<string>());
const addingIds = ref(new Set<string>());

// The parent reloads the candidates when the picker opens, and a skill can be removed between two
// opens, so the local marks only hold while the picker stays open.
watch(open, (isOpen) => {
	if (isOpen) addedIds.value = new Set();
});

const items = computed<SlotSkillConnectionItem[]>(() =>
	props.candidates.map((candidate) => {
		const added = candidate.reason === 'already_added' || addedIds.value.has(candidate.skillId);
		const adding = addingIds.value.has(candidate.skillId);
		return {
			id: `skill:${candidate.skillId}`,
			kind: 'skill',
			skillId: candidate.skillId,
			title: candidate.name,
			description: candidate.description,
			category: candidate.scope === 'instance' ? 'global' : 'project',
			status: added ? 'connected' : adding ? 'connecting' : 'none',
			attached: added || adding,
			attaching: adding,
		};
	}),
);

async function onSelect(item: SlotToolConnectionItem) {
	if (item.kind !== 'skill' || addingIds.value.has(item.skillId)) return;
	// A row that the server has already is not added again. It opens the skill instead.
	if (item.attached) {
		emit('open', item.skillId);
		return;
	}
	const { skillId } = item;
	addingIds.value = new Set(addingIds.value).add(skillId);
	try {
		const [added] = await addSkills(rootStore.restApiContext, props.projectId, props.serverId, [
			skillId,
		]);
		addedIds.value = new Set(addedIds.value).add(skillId);
		if (added) emit('added', added);
	} catch (error) {
		toast.showError(error, i18n.baseText('mcpServers.skills.addError'));
	} finally {
		const next = new Set(addingIds.value);
		next.delete(skillId);
		addingIds.value = next;
	}
}

function connectLabel(): string {
	return i18n.baseText('mcpServers.skills.picker.add');
}

function connectAriaLabel(item: SlotToolConnectionItem): string {
	return i18n.baseText('mcpServers.skills.picker.addAriaLabel', {
		interpolate: { name: item.title },
	});
}

function connectedLabel(): string {
	return i18n.baseText('mcpServers.picker.reason.already_added');
}
</script>

<template>
	<McpServerAddModal
		v-model:open="open"
		step="select"
		:title="i18n.baseText('mcpServers.skills.add')"
		:items="items"
		:categories="['all', 'project', 'global']"
		:search-placeholder="i18n.baseText('mcpServers.skills.picker.search')"
		:empty-message="i18n.baseText('mcpServers.skills.picker.empty')"
		:no-results-message="i18n.baseText('mcpServers.skills.picker.noResults')"
		:loading="loading"
		keep-item-order
		:connect-label="connectLabel"
		:connect-aria-label="connectAriaLabel"
		:connected-label="connectedLabel"
		data-test-id="mcp-skill-picker"
		@select="onSelect"
		@search="emit('search', $event)"
	/>
</template>

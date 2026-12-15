<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from '@n8n/i18n';

import type { AgentSkillModalScopeOption } from '@/features/agents/components/AgentSkillModal.vue';
import ProjectSharing from '@/features/collaboration/projects/components/ProjectSharing.vue';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type {
	ProjectListItem,
	ProjectSharingData,
} from '@/features/collaboration/projects/projects.types';
import type { ProjectSearchFn } from '@/features/collaboration/projects/projects.utils';

/**
 * The destination picker of the skill and source move dialogs. It is the project picker of
 * the workflow move modal, so a destination looks the same in all of them.
 */
const props = defineProps<{
	/** The scopes to list. The caller leaves out the current scope. */
	scopeOptions: AgentSkillModalScopeOption[];
	placeholder?: string;
	disabled?: boolean;
}>();

/** The picked scope value, or an empty string. */
const model = defineModel<string>({ required: true });

const i18n = useI18n();
const projectsStore = useProjectsStore();

/**
 * Each scope becomes a list item with the scope value as its id. A project scope shows the
 * project's own icon. The user's own personal project is named as such, not by the user's
 * name and email.
 */
const items = computed<ProjectListItem[]>(() =>
	props.scopeOptions.map((option) => {
		const projectId = option.target?.projectId;
		const isOwnPersonal = !!projectId && projectId === projectsStore.personalProject?.id;
		const project = isOwnPersonal
			? projectsStore.personalProject
			: projectsStore.myProjects.find(({ id }) => id === projectId);
		const now = `${Date.now()}`;
		return {
			id: option.value,
			name: isOwnPersonal
				? i18n.baseText('settings.context.skills.scope.personalProject')
				: (project?.name ?? option.label),
			type: project?.type ?? (projectId ? 'team' : 'public'),
			icon: project?.icon ?? { type: 'icon', value: option.icon },
			role: 'member',
			createdAt: project?.createdAt ?? now,
			updatedAt: project?.updatedAt ?? now,
		};
	}),
);

const search: ProjectSearchFn = async (query) => {
	const lowerQuery = query.toLowerCase();
	const data = items.value.filter(
		(item) => !query || (item.name?.toLowerCase().includes(lowerQuery) ?? false),
	);
	return { count: data.length, data };
};

const selected = ref<ProjectSharingData | null>(null);

watch(selected, (project) => {
	model.value = project?.id ?? '';
});
watch(model, (value) => {
	// The caller clears the choice when the dialog opens again.
	if (!value) selected.value = null;
});
</script>

<template>
	<ProjectSharing
		v-model="selected"
		:search-fn="search"
		:placeholder="placeholder"
		:readonly="disabled"
	/>
</template>

<script lang="ts" setup>
import type { SelectSize } from '@n8n/design-system';
import type { SlotProjectSelection } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { onBeforeMount, ref, watch } from 'vue';

import { useProjectsStore } from '../projects.store';
import { ProjectTypes, type ProjectListItem, type ProjectSharingData } from '../projects.types';
import { useAvailableProjectSearch, type ProjectSearchFn } from '../projects.utils';
import ProjectSharing from './ProjectSharing.vue';

/**
 * The `project-filter` component slot (see `@n8n/frontend-module-sdk`): a project
 * picker for callers that must not import this feature. It owns the store access,
 * the search strategy and the personal-project filter, and hands the caller back
 * only the chosen project id.
 */
defineProps<{
	placeholder?: string;
	size?: SelectSize;
}>();

/**
 * The slot contract is these props and the model — nothing else.
 *
 * Without this, an unknown attribute from a consumer falls through onto
 * `ProjectSharing` and can imitate the prop it misspelled: a `placeholder` typo
 * still reached the input as a bare attribute, so a broken contract rendered
 * correctly. `class` is forwarded explicitly because consumers style the picker
 * for their own layout.
 */
defineOptions({ inheritAttrs: false });

const model = defineModel<SlotProjectSelection>({ required: true });

const i18n = useI18n();
const projectsStore = useProjectsStore();
const baseSearchFn = useAvailableProjectSearch();

const PERSONAL_PROJECT_ICON: NonNullable<ProjectSharingData['icon']> = {
	type: 'icon',
	value: 'user',
};

const isOwnPersonalProject = (project: Pick<ProjectSharingData, 'id' | 'type'>) =>
	project.type === ProjectTypes.Personal && project.id === projectsStore.personalProject?.id;

const toDisplayProject = <T extends ProjectSharingData>(project: T): T => {
	if (!isOwnPersonalProject(project)) return project;
	const label = i18n.baseText('projects.menu.personal');
	if (project.name === label && project.icon?.type === 'icon' && project.icon.value === 'user') {
		return project;
	}
	return {
		...project,
		name: label,
		icon: PERSONAL_PROJECT_ICON,
	};
};

const ownPersonalSource = (): ProjectListItem | null => {
	const personal = projectsStore.personalProject;
	if (!personal) return null;
	return (
		projectsStore.myProjects.find((project) => project.id === personal.id) ?? {
			...personal,
			role: 'project:personalOwner',
		}
	);
};

// Show the current user's personal project as "Personal" and match searches for that label,
// because the backend stores personal projects as "Name <email>" or "<email>".
const searchFn: ProjectSearchFn = async (query) => {
	const result = await baseSearchFn(query);
	const data = result.data.map(toDisplayProject);
	const trimmed = query.trim().toLowerCase();
	const rawPersonal = ownPersonalSource();

	if (
		rawPersonal &&
		(trimmed === '' || i18n.baseText('projects.menu.personal').toLowerCase().includes(trimmed)) &&
		!data.some((project) => project.id === rawPersonal.id)
	) {
		const rawName = (rawPersonal.name ?? '').toLowerCase();
		const alreadyCounted =
			result.count > result.data.length && (trimmed === '' || rawName.includes(trimmed));
		return {
			count: alreadyCounted ? result.count : result.count + 1,
			data: [toDisplayProject(rawPersonal), ...data],
		};
	}

	return { ...result, data };
};

// Other unnamed personal projects are named `<email>`, which is not useful to filter by.
const emailPattern = /^<([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>$/;
const filterFn = (project: ProjectListItem) =>
	!!project.name && !emailPattern.test(project.name.trim());

const selected = ref<ProjectSharingData | null>(null);

/** The project the model's id refers to, if this caller can already see it. */
const findProject = (id: string) => {
	const project =
		[
			...projectsStore.availableProjects,
			...projectsStore.myProjects,
			...(projectsStore.personalProject ? [projectsStore.personalProject] : []),
		].find((candidate) => candidate.id === id) ?? null;
	return project ? toDisplayProject(project) : null;
};

// The model carries an id; the picker needs the whole project to show a label. Keep
// the two in step in both directions, and resolve an id the caller arrived with —
// a consumer that restores its filter from the URL mounts with one already set.
watch(
	[model, () => projectsStore.personalProject?.id],
	([value]) => {
		if (!value) {
			selected.value = null;
			return;
		}
		if (selected.value?.id === value.id) {
			const formatted = toDisplayProject(selected.value);
			if (formatted !== selected.value) selected.value = formatted;
			return;
		}
		selected.value = findProject(value.id);
	},
	{ immediate: true },
);

// Guarded against the echo of the sync above, which would otherwise emit an
// identical id straight back at the caller.
watch(selected, (value) => {
	const next = value ? { id: value.id } : null;
	if (next?.id === model.value?.id) return;
	model.value = next;
});

onBeforeMount(async () => {
	// Members filter locally over myProjects — preload them.
	// Admins use remote search, so skip the unpaginated GET /projects call.
	if (!projectsStore.globalProjectPermissions.list) {
		await projectsStore.getAvailableProjects();
	}

	// The preload above may be what makes an arriving id resolvable.
	if (model.value && !selected.value) selected.value = findProject(model.value.id);
});
</script>

<template>
	<ProjectSharing
		v-model="selected"
		:class="$attrs.class"
		:search-fn="searchFn"
		:filter-fn="filterFn"
		team-projects-first
		:placeholder="placeholder"
		:empty-options-text="i18n.baseText('projects.sharing.noMatchingProjects')"
		:size="size"
		clearable
		@clear="selected = null"
	/>
</template>

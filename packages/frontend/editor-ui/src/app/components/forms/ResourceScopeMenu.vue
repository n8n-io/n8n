<script setup lang="ts">
/**
 * The scope of the Home lists: All projects, Personal, Shared with me or one team project.
 * One control sets the ownership filter and the project filter together, so they cannot
 * disagree. It sits in the list toolbar, so the scope is always visible.
 */
import { computed, ref } from 'vue';
import { useI18n } from '@n8n/i18n';
import {
	N8nButton,
	N8nDropdownMenu,
	N8nIcon,
	N8nText,
	isIconOrEmoji,
	type DropdownMenuItemProps,
	type IconOrEmoji,
} from '@n8n/design-system';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import { DEFAULT_PROJECT_ICON } from '@/features/collaboration/projects/projects.constants';
import {
	scopeFromFilters,
	scopeToFilters,
	type ResourceOwnership,
	type ResourceScope,
} from './resourceOwnership';

const { ownership, homeProject } = defineProps<{
	ownership: ResourceOwnership;
	homeProject: string;
}>();

const emit = defineEmits<{
	update: [value: { ownership: ResourceOwnership; homeProject: string }];
}>();

/** The menu shows a search field when the user has more team projects than this. */
const SEARCH_THRESHOLD = 6;

const i18n = useI18n();
const projectsStore = useProjectsStore();
const searchTerm = ref('');

const teamProjects = computed(() =>
	projectsStore.myProjects
		.filter((project) => project.type === ProjectTypes.Team)
		.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '')),
);

const scope = computed(() => scopeFromFilters(ownership, homeProject));

const projectIcon = (icon: unknown): IconOrEmoji =>
	isIconOrEmoji(icon) ? icon : DEFAULT_PROJECT_ICON;

const fixedItems = computed<Array<DropdownMenuItemProps<ResourceScope> & { icon: IconOrEmoji }>>(
	() => [
		{
			id: 'all',
			label: i18n.baseText('forms.resourceScope.all'),
			icon: { type: 'icon', value: 'house' },
		},
		{
			id: 'personal',
			label: i18n.baseText('projects.menu.personal'),
			icon: { type: 'icon', value: 'user' },
		},
		{
			id: 'sharedWithMe',
			label: i18n.baseText('forms.resourceFiltersDropdown.ownership.sharedWithMe'),
			icon: { type: 'icon', value: 'share' },
		},
	],
);

const projectItems = computed(() =>
	teamProjects.value.map((project) => ({
		id: `project:${project.id}` as ResourceScope,
		label: project.name ?? '',
		icon: projectIcon(project.icon),
	})),
);

const searchable = computed(() => teamProjects.value.length > SEARCH_THRESHOLD);

const items = computed<Array<DropdownMenuItemProps<ResourceScope>>>(() => {
	const term = searchTerm.value.trim().toLowerCase();
	const projects = term
		? projectItems.value.filter((item) => item.label.toLowerCase().includes(term))
		: projectItems.value;
	const all = [
		...fixedItems.value,
		...projects.map((item, index) => ({ ...item, divided: index === 0 })),
	];
	return all.map((item) => ({ ...item, checked: item.id === scope.value }));
});

const current = computed(() => {
	const fixed = fixedItems.value.find((item) => item.id === scope.value);
	if (fixed) return fixed;
	const project = projectItems.value.find((item) => item.id === scope.value);
	if (project) return project;
	// A project the user is not a member of, picked from an old link.
	const other = projectsStore.availableProjects.find((entry) => entry.id === homeProject);
	return {
		id: scope.value,
		label: other?.name ?? i18n.baseText('forms.resourceScope.project'),
		icon: projectIcon(other?.icon),
	};
});

function onSelect(value: ResourceScope) {
	emit('update', scopeToFilters(value));
}

function onOpenChange(open: boolean) {
	if (!open) searchTerm.value = '';
}
</script>

<template>
	<N8nDropdownMenu
		:items="items"
		placement="bottom-start"
		:searchable="searchable"
		:search-placeholder="i18n.baseText('forms.resourceScope.search')"
		:max-height="360"
		data-test-id="resource-scope-menu"
		@select="onSelect"
		@search="searchTerm = $event"
		@update:model-value="onOpenChange"
	>
		<template #trigger>
			<N8nButton
				variant="outline"
				size="medium"
				:class="$style.trigger"
				:aria-label="
					i18n.baseText('forms.resourceScope.label', { interpolate: { scope: current.label } })
				"
				data-test-id="resource-scope-trigger"
			>
				<span :class="$style.icon">
					<N8nIcon v-if="current.icon.type === 'icon'" :icon="current.icon.value" size="small" />
					<span v-else>{{ current.icon.value }}</span>
				</span>
				<N8nText size="small" :class="$style.label">{{ current.label }}</N8nText>
				<N8nIcon icon="chevron-down" size="small" :class="$style.chevron" />
			</N8nButton>
		</template>
	</N8nDropdownMenu>
</template>

<style lang="scss" module>
.trigger {
	max-width: 220px;
	gap: var(--spacing--3xs);
}

.icon {
	display: inline-flex;
	flex-shrink: 0;
	color: var(--icon-color);
}

.label {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	color: var(--text-color);
}

.chevron {
	flex-shrink: 0;
	color: var(--icon-color);
}
</style>

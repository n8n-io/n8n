<script setup lang="ts">
import type { ProjectPoliciesResponse, ProjectPolicySummary } from '@n8n/api-types';
import {
	N8nBadge,
	N8nButton,
	N8nCheckbox,
	N8nDataTableServer,
	N8nDropdownMenu,
	N8nEmptyState,
	N8nIcon,
	N8nInput,
	N8nSelect2,
	N8nText,
	N8nTimeAgo,
	N8nTooltip,
	type DropdownMenuItemProps,
	type TableHeader,
	type TableOptions,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, useTemplateRef } from 'vue';

import PolicyCountsCell from './PolicyCountsCell.vue';
import ProjectPolicyIcon from '../components/ProjectPolicyIcon.vue';

type SetByFilter = 'all' | 'project' | 'instance';
type MenuAction = 'edit' | 'delete';

/** The instance row has no `project`. It is always first and no search or filter removes it. */
type OverviewRow = {
	id: string;
	project: ProjectPolicySummary | null;
};

const INSTANCE_ROW_ID = 'instance';

const props = defineProps<{
	projects: ProjectPolicySummary[];
	instance: ProjectPoliciesResponse['instance'];
}>();

const emit = defineEmits<{
	/** `null` for the instance row. */
	edit: [project: ProjectPolicySummary | null];
	delete: [project: ProjectPolicySummary];
}>();

/** The ids of the selected projects. Only a project with its own policy can be selected. */
const selection = defineModel<string[]>('selection', { default: () => [] });

const i18n = useI18n();
const rootStore = useRootStore();

const search = ref('');
const setByFilter = ref<SetByFilter>('all');

const searchedProjects = computed(() => {
	const query = search.value.trim().toLowerCase();
	if (!query) return props.projects;
	return props.projects.filter((project) => project.name.toLowerCase().includes(query));
});

const filteredProjects = computed(() => {
	if (setByFilter.value === 'all') return searchedProjects.value;
	const wantsPolicy = setByFilter.value === 'project';
	return searchedProjects.value.filter((project) => project.hasPolicy === wantsPolicy);
});

const sortBy = ref<TableOptions['sortBy']>([{ id: 'setBy', desc: false }]);

const collator = new Intl.Collator();

// Ascending puts the projects with their own policy first. The name orders rows that tie.
const sortedProjects = computed(() => {
	const [sort] = sortBy.value;
	const direction = sort?.desc ? -1 : 1;
	return [...filteredProjects.value].sort((a, b) => {
		const byName = collator.compare(a.name, b.name);
		const primary = sort?.id === 'project' ? byName : Number(b.hasPolicy) - Number(a.hasPolicy);
		return direction * primary || byName;
	});
});

const rows = computed<OverviewRow[]>(() => [
	{ id: INSTANCE_ROW_ID, project: null },
	...sortedProjects.value.map((project) => ({ id: project.projectId, project })),
]);

// With projects to show, an empty result means that the search or the filter removed all of them.
const noMatch = computed(() => props.projects.length > 0 && filteredProjects.value.length === 0);

const filterOptions = computed(() => {
	const option = (value: SetByFilter, label: string, count: number) => ({
		value,
		label: i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.filter.option', {
			interpolate: { label, count },
		}),
	});
	const withPolicy = searchedProjects.value.filter((project) => project.hasPolicy).length;
	return [
		option(
			'all',
			i18n.baseText('typeAvailabilityPolicies.landing.projects.all'),
			searchedProjects.value.length,
		),
		option(
			'project',
			i18n.baseText('typeAvailabilityPolicies.projectsOverview.setBy.project'),
			withPolicy,
		),
		option(
			'instance',
			i18n.baseText('typeAvailabilityPolicies.projectsOverview.setBy.instance'),
			searchedProjects.value.length - withPolicy,
		),
	];
});

function onFilterChange(value: unknown) {
	if (value === 'all' || value === 'project' || value === 'instance') setByFilter.value = value;
}

const headers = computed<Array<TableHeader<OverviewRow>>>(() => {
	const column = (
		key: string,
		title: string,
		{ width, sortable = false }: { width?: number; sortable?: boolean } = {},
	) => ({
		title,
		key,
		value: () => undefined,
		disableSort: !sortable,
		...(width ? { width } : {}),
	});
	return [
		// The table's own select column has no accessible names, so this column renders the checkboxes.
		{ ...column('select', '', { width: 40 }), resize: false },
		{
			...column(
				'project',
				i18n.baseText('typeAvailabilityPolicies.projectsOverview.table.project'),
				{
					sortable: true,
				},
			),
			minWidth: 340,
		},
		column('setBy', i18n.baseText('typeAvailabilityPolicies.projectsOverview.table.setBy'), {
			width: 150,
			sortable: true,
		}),
		column('nodes', i18n.baseText('typeAvailabilityPolicies.projectsOverview.table.nodes'), {
			width: 180,
		}),
		column(
			'credentials',
			i18n.baseText('typeAvailabilityPolicies.projectsOverview.table.credentials'),
			{ width: 180 },
		),
		column('updated', i18n.baseText('typeAvailabilityPolicies.projectsOverview.table.updated'), {
			width: 140,
		}),
		{ ...column('actions', '', { width: 56 }), resize: false },
	];
});

/** The effective counts of a project, or the instance counts on the instance row. */
function countsFor(item: OverviewRow, kind: 'node' | 'credential') {
	return item.project ? item.project[kind].effective : props.instance[kind];
}

const selectedIds = computed(() => new Set(selection.value));

function setSelected(projectId: string, selected: boolean) {
	selection.value = selected
		? [...selection.value, projectId]
		: selection.value.filter((id) => id !== projectId);
}

// Only a project with its own policy has a checkbox, so these are the rows the header can select.
const selectableIds = computed(() =>
	filteredProjects.value.filter((project) => project.hasPolicy).map((project) => project.projectId),
);
const selectedCount = computed(
	() => selectableIds.value.filter((id) => selectedIds.value.has(id)).length,
);
const allSelected = computed(
	() => selectableIds.value.length > 0 && selectedCount.value === selectableIds.value.length,
);
const someSelected = computed(() => selectedCount.value > 0 && !allSelected.value);

function setAllSelected(selected: boolean) {
	const visible = new Set(selectableIds.value);
	selection.value = selected
		? [...new Set([...selection.value, ...selectableIds.value])]
		: selection.value.filter((id) => !visible.has(id));
}

const selectRowLabel = (project: ProjectPolicySummary) =>
	i18n.baseText('typeAvailabilityPolicies.instancePolicy.bulk.selectRow', {
		interpolate: { name: project.name },
	});

const editItem: DropdownMenuItemProps<MenuAction> = {
	id: 'edit',
	label: i18n.baseText('typeAvailabilityPolicies.projectsOverview.menu.edit'),
};
const deleteItem: DropdownMenuItemProps<MenuAction> = {
	id: 'delete',
	label: i18n.baseText('typeAvailabilityPolicies.projectsOverview.menu.delete'),
};

// The same arrays for every row of a kind, so the menus keep a stable prop. The instance has no
// policy to delete, and a project that follows it has none either. The second case shows the item
// disabled, with the reason, so the admin knows why it cannot be used.
const instanceMenu = [editItem];
const projectMenu = [editItem, deleteItem];
const followsInstanceMenu = [editItem, { ...deleteItem, disabled: true }];

function menuItems(project: ProjectPolicySummary | null) {
	if (!project) return instanceMenu;
	return project.hasPolicy ? projectMenu : followsInstanceMenu;
}

function onMenuSelect(project: ProjectPolicySummary | null, action: MenuAction) {
	if (action === 'edit') emit('edit', project);
	else if (project) emit('delete', project);
}

function onRowClick(_event: MouseEvent, { item }: { item: OverviewRow }) {
	emit('edit', item.project);
}

const searchInput = useTemplateRef<InstanceType<typeof N8nInput>>('searchInput');

// The click removes the clear button, so the focus moves to the search box.
function clearSearchAndFilter() {
	search.value = '';
	setByFilter.value = 'all';
	searchInput.value?.focus();
}
</script>

<template>
	<div :class="$style.table">
		<div :class="$style.controls">
			<N8nInput
				ref="searchInput"
				v-model="search"
				:placeholder="i18n.baseText('typeAvailabilityPolicies.projectsOverview.search.placeholder')"
				:class="$style.search"
				size="large"
				clearable
				data-test-id="project-policies-search"
			>
				<template #prefix>
					<N8nIcon icon="search" />
				</template>
			</N8nInput>
			<N8nSelect2
				:model-value="setByFilter"
				:items="filterOptions"
				size="large"
				icon="funnel"
				align="end"
				:class="$style.filter"
				:aria-label="i18n.baseText('typeAvailabilityPolicies.projectsOverview.filter.label')"
				data-test-id="project-policies-filter"
				@update:model-value="onFilterChange"
			/>
		</div>
		<N8nDataTableServer
			v-model:sort-by="sortBy"
			:headers="headers"
			:items="rows"
			:items-length="rows.length"
			item-value="id"
			:pagination="false"
			data-test-id="project-policies-table"
			:row-props="{ class: $style.row }"
			@click:row="onRowClick"
		>
			<template #[`header.select`]>
				<N8nCheckbox
					:model-value="allSelected"
					:indeterminate="someSelected"
					:disabled="selectableIds.length === 0"
					:aria-label="i18n.baseText('typeAvailabilityPolicies.instancePolicy.bulk.selectPage')"
					data-test-id="project-policies-select-all"
					@update:model-value="setAllSelected"
				/>
			</template>
			<template #[`item.select`]="{ item }">
				<!-- A click on the checkbox selects the row and does not also open it. Only a project with
				its own policy has a policy to delete, so only it has a checkbox. -->
				<div v-if="item.project?.hasPolicy" :class="$style.select" @click.stop>
					<N8nCheckbox
						:model-value="selectedIds.has(item.id)"
						:aria-label="selectRowLabel(item.project)"
						@update:model-value="(value: boolean) => setSelected(item.id, value)"
					/>
				</div>
			</template>
			<template #[`item.project`]="{ item }">
				<!-- A row is not focusable, so the name is the button that keyboard users reach. -->
				<button
					type="button"
					:class="$style.name"
					:data-test-id="
						item.project ? 'project-policies-open-project' : 'project-policies-open-instance'
					"
					:data-project-id="item.id"
					@click.stop="emit('edit', item.project)"
				>
					<template v-if="item.project">
						<ProjectPolicyIcon :icon="item.project.icon" :class="$style.nameIcon" />
						<span :class="$style.nameStack">
							<N8nText color="text-dark" bold :class="$style.nameText">{{
								item.project.name
							}}</N8nText>
							<N8nText size="small" color="text-light">
								{{
									i18n.baseText('typeAvailabilityPolicies.landing.projects.members', {
										adjustToNumber: item.project.memberCount,
										interpolate: { count: item.project.memberCount },
									})
								}}
							</N8nText>
						</span>
					</template>
					<template v-else>
						<span :class="[$style.nameIcon, $style.instanceIcon]" aria-hidden="true">
							<N8nIcon icon="globe" color="text-dark" />
						</span>
						<span :class="$style.nameStack">
							<N8nText color="text-dark" bold :class="$style.nameText">
								{{ i18n.baseText('typeAvailabilityPolicies.instancePolicy.title') }}
							</N8nText>
							<N8nText size="small" color="text-light">
								{{
									i18n.baseText(
										'typeAvailabilityPolicies.projectsOverview.table.instanceDescription',
									)
								}}
							</N8nText>
						</span>
					</template>
				</button>
			</template>
			<template #[`item.setBy`]="{ item }">
				<div data-test-id="project-policies-set-by">
					<N8nBadge v-if="item.project?.hasPolicy" variant="outline" size="small">
						{{ i18n.baseText('typeAvailabilityPolicies.projectsOverview.setBy.project') }}
					</N8nBadge>
					<N8nText v-else color="text-light">
						{{ i18n.baseText('typeAvailabilityPolicies.projectsOverview.setBy.instance') }}
					</N8nText>
				</div>
			</template>
			<template #[`item.nodes`]="{ item }">
				<PolicyCountsCell v-bind="countsFor(item, 'node')" data-test-id="project-policies-nodes" />
			</template>
			<template #[`item.credentials`]="{ item }">
				<PolicyCountsCell
					v-bind="countsFor(item, 'credential')"
					data-test-id="project-policies-credentials"
				/>
			</template>
			<template #[`item.updated`]="{ item }">
				<N8nTimeAgo
					v-if="item.project?.updatedAt"
					:date="item.project.updatedAt"
					:locale="rootStore.defaultLocale"
				/>
				<N8nText v-else color="text-light">
					{{ i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.noValue') }}
				</N8nText>
			</template>
			<template #[`item.actions`]="{ item }">
				<div :class="$style.select" @click.stop>
					<N8nDropdownMenu
						:items="menuItems(item.project)"
						placement="bottom-end"
						data-test-id="project-policies-menu"
						@select="(action: MenuAction) => onMenuSelect(item.project, action)"
					>
						<template #trigger>
							<N8nButton
								variant="ghost"
								size="small"
								icon="ellipsis"
								icon-only
								:aria-label="
									i18n.baseText('typeAvailabilityPolicies.projectsOverview.table.menuLabel', {
										interpolate: {
											name:
												item.project?.name ??
												i18n.baseText('typeAvailabilityPolicies.instancePolicy.title'),
										},
									})
								"
								data-test-id="project-policies-menu-trigger"
							/>
						</template>
						<template #item-trailing="{ item: menuItem }">
							<N8nTooltip v-if="menuItem.id === 'delete' && menuItem.disabled" placement="left">
								<template #content>
									{{
										i18n.baseText(
											'typeAvailabilityPolicies.projectsOverview.menu.deleteUnavailable',
										)
									}}
								</template>
								<N8nIcon icon="info" size="small" color="text-light" />
							</N8nTooltip>
						</template>
					</N8nDropdownMenu>
				</div>
			</template>
		</N8nDataTableServer>
		<!-- Under the table, so the instance row stays visible. -->
		<N8nEmptyState
			v-if="noMatch"
			size="small"
			:description="i18n.baseText('typeAvailabilityPolicies.projectsOverview.table.noMatch')"
			:button-text="i18n.baseText('typeAvailabilityPolicies.instancePolicy.table.noMatch.clear')"
			data-test-id="project-policies-no-match"
			@click:button="clearSearchAndFilter"
		/>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;

.table {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.controls {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.search {
	/* No width token fits; this matches the search box of the instance policy table. */
	width: 292px;
	flex-shrink: 0;
}

.filter {
	/* No width token fits; this matches the filter of the instance policy table. */
	width: 232px;
	margin-inline-start: auto;
}

.row {
	cursor: pointer;
}

.select {
	display: flex;
	align-items: center;
	cursor: default;
}

.name {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	/* The cell clips a wider button, and the focus ring with it, so a long name truncates instead. */
	max-width: 100%;
	padding: var(--spacing--5xs);
	border: none;
	border-radius: var(--radius);
	background: none;
	font: inherit;
	text-align: start;
	cursor: pointer;

	&:focus-visible {
		@include focus.focus-ring;
		/* The table cell clips what lies outside the button, so the ring sits inside the padding. */
		outline-offset: calc(-1 * var(--focus--border-width));
	}
}

.nameIcon {
	flex-shrink: 0;
}

.nameStack {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.nameText {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
}
.instanceIcon {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: var(--height--xl);
	height: var(--height--xl);
	border-radius: var(--radius);
	background: var(--color--background--light-1);
}
</style>

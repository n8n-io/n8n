<script lang="ts" setup>
import { isIconOrEmoji, type IconOrEmoji, type SelectSize } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { AllRolesMap } from '@n8n/permissions';
import { useDebounceFn } from '@vueuse/core';
import { computed, nextTick, ref, onMounted, useTemplateRef } from 'vue';
import { ProjectTypes, type ProjectListItem, type ProjectSharingData } from '../projects.types';
import { compareSharingEntries, type ProjectSearchFn } from '../projects.utils';
import ProjectSharingInfo from './ProjectSharingInfo.vue';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { DEBOUNCE_TIME, MODAL_CONFIRM } from '@/app/constants';
import { useMessage } from '@/app/composables/useMessage';

import {
	N8nBadge,
	N8nButton,
	N8nCombobox,
	N8nSelect2,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';

const locale = useI18n();

type Props = {
	searchFn: ProjectSearchFn;
	filterFn?: (project: ProjectListItem) => boolean;
	homeProject?: ProjectSharingData;
	roles?: AllRolesMap['workflow' | 'credential' | 'project'];
	readonly?: boolean;
	static?: boolean;
	placeholder?: string;
	emptyOptionsText?: string;
	size?: SelectSize;
	clearable?: boolean;
	canShareGlobally?: boolean;
	isSharedGlobally?: boolean;
	allUsersLabel?: string;
	disabledTooltip?: string;
	teleported?: boolean;
	// Kept so callers that showed the Element Plus chevron still type-check.
	// The combobox always shows its chevron.
	showSuffix?: boolean;
	roleDescriptions?: Record<string, string>;
	/**
	 * List the entries in a stable order, people first, then projects, each by
	 * name, so sharing with one does not move it.
	 */
	sortSelected?: boolean;
	/** List team projects before personal projects in the dropdown. */
	teamProjectsFirst?: boolean;
	/**
	 * Projects not shared with yet, listed among the shared ones. The
	 * `unshared-actions` slot renders what can be done with each.
	 */
	unsharedProjects?: Array<{ project: ProjectSharingData; subtitle: string }>;
	confirmRemoval?: (project: ProjectSharingData) => {
		title: string;
		message: string;
		confirmButtonText?: string;
		cancelButtonText?: string;
	};
};

const props = withDefaults(defineProps<Props>(), {
	teleported: true,
});

const message = useMessage();

const SEARCH_HINT_VALUE = '__search_hint__';
const MORE_RESULTS_VALUE = '__more_results__';

const GLOBAL_GROUP: ProjectListItem = {
	id: 'all_users',
	name: props.allUsersLabel ?? locale.baseText('projects.sharing.allUsers'),
	type: 'public',
	icon: { type: 'icon', value: 'globe' },
	role: 'member',
	createdAt: `${Date.now()}`,
	updatedAt: `${Date.now()}`,
};

// A multi-select add leaves the chosen id in the field. Remount after the menu
// closes so the next search starts empty.
const lookupGeneration = ref(0);
const projectLookup = useTemplateRef<{ focusOnInput: () => void }>('projectLookup');

const model = defineModel<(ProjectSharingData | null) | ProjectSharingData[]>({
	required: true,
});

const emit = defineEmits<{
	projectAdded: [value: ProjectSharingData];
	projectRemoved: [value: ProjectSharingData];
	clear: [];
	'update:shareWithAllUsers': [value: boolean];
}>();

const selectedSingleProject = computed(() =>
	Array.isArray(model.value) ? null : (model.value ?? null),
);

type ListEntry =
	| { kind: 'shared'; project: ProjectSharingData }
	| { kind: 'unshared'; project: ProjectSharingData; subtitle: string };

const listEntries = computed((): ListEntry[] | null => {
	if (!Array.isArray(model.value)) {
		return null;
	}

	const entries: ListEntry[] = [
		...model.value.map((project): ListEntry => ({ kind: 'shared', project })),
		...(props.unsharedProjects ?? []).map(
			({ project, subtitle }): ListEntry => ({ kind: 'unshared', project, subtitle }),
		),
	];
	if (props.sortSelected) {
		entries.sort((entryA, entryB) => compareSharingEntries(entryA.project, entryB.project));
	}

	return props.isSharedGlobally ? [{ kind: 'shared', project: GLOBAL_GROUP }, ...entries] : entries;
});

const selectPlaceholder = computed(
	() => props.placeholder ?? locale.baseText('projects.sharing.select.placeholder'),
);
const noDataText = computed(
	() => props.emptyOptionsText ?? locale.baseText('projects.sharing.noMatchingUsers'),
);

// ── Search state ──
const searchResults = ref<ProjectListItem[]>([]);
const searchCount = ref(0);
const filter = ref('');

const filteredProjects = computed(() => {
	let list = searchResults.value;

	// Apply consumer's filterFn
	if (props.filterFn) {
		list = list.filter(props.filterFn);
	}

	// Exclude homeProject from the dropdown (it's shown separately as "owner")
	if (props.homeProject) {
		list = list.filter((p) => p.id !== props.homeProject!.id);
	}

	// Exclude already-selected projects (multi-select mode)
	if (Array.isArray(model.value)) {
		const selected = model.value;
		list = list.filter((p) => !selected.find((s) => s.id === p.id));
	}

	return list;
});

// The closed field shows a name only when the value is one of the items.
// Keep the selected project in the list when a search does not return it.
const selectedProjectOption = computed((): ProjectSharingData | null => {
	const selected = selectedSingleProject.value;
	if (!selected || filteredProjects.value.some((p) => p.id === selected.id)) {
		return null;
	}
	return selected;
});

const sortedProjects = computed((): ProjectSharingData[] => {
	const option = selectedProjectOption.value;
	const isPersonal = (project: ProjectSharingData) =>
		props.teamProjectsFirst && project.type === ProjectTypes.Personal ? 1 : 0;
	const projects = [...filteredProjects.value, ...(option ? [option] : [])].sort(
		(projectA, projectB) =>
			isPersonal(projectA) - isPersonal(projectB) ||
			(projectA.name ?? '').localeCompare(projectB.name ?? ''),
	);
	return [
		...(props.canShareGlobally && !props.isSharedGlobally ? [GLOBAL_GROUP] : []),
		...projects,
	];
});

const moreResultsCount = computed(() => {
	// An off-page selected option is part of the count, so it is not one of the "more" results.
	const option = selectedProjectOption.value;
	const offPage = option && !searchResults.value.some((p) => p.id === option.id) ? 1 : 0;
	return Math.max(0, searchCount.value - searchResults.value.length - offPage);
});
const showSearchHint = computed(
	() => filter.value === '' && sortedProjects.value.length === 0 && moreResultsCount.value > 0,
);

type ShareItem = {
	value: string;
	label: string;
	icon?: IconOrEmoji;
	disabled?: boolean;
};

function projectIcon(project: ProjectSharingData | null | undefined): IconOrEmoji {
	const defaultIcon: IconOrEmoji = { type: 'icon', value: 'layers' };
	if (project?.type === ProjectTypes.Personal) {
		return { type: 'icon', value: 'user' };
	}
	if (project && isIconOrEmoji(project.icon)) {
		// Team projects, and items such as the instance scope in the skill move dialog.
		return project.icon;
	}
	return defaultIcon;
}

const selectedProjectIcon = computed(() => projectIcon(selectedSingleProject.value));

const shareItems = computed(() => {
	const items: ShareItem[] = sortedProjects.value.map((project) => ({
		value: project.id,
		label: project.name || project.id,
	}));

	if (showSearchHint.value) {
		items.push({
			value: SEARCH_HINT_VALUE,
			label: locale.baseText('projects.sharing.startTypingToSearch', {
				interpolate: { count: searchCount.value },
			}),
			disabled: true,
		});
	} else if (moreResultsCount.value > 0) {
		items.push({
			value: MORE_RESULTS_VALUE,
			label: locale.baseText('projects.sharing.moreResults', {
				interpolate: { count: moreResultsCount.value },
			}),
			disabled: true,
		});
	}

	return items;
});

function projectById(id: string): ProjectSharingData | undefined {
	return sortedProjects.value.find((project) => project.id === id);
}

// ── Search logic ──
let searchGeneration = 0;

const executeSearch = async (query: string) => {
	const generation = ++searchGeneration;
	try {
		const result = await props.searchFn(query);
		if (generation !== searchGeneration) return; // stale response, discard
		searchResults.value = result.data ?? [];
		searchCount.value = result.count ?? 0;
	} catch {
		if (generation !== searchGeneration) return;
		searchResults.value = [];
		searchCount.value = 0;
	}
};

const debouncedSearch = useDebounceFn(executeSearch, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));

const setFilter = (query: string) => {
	const selected = selectedSingleProject.value;
	const selectedLabel = selected ? selected.name || selected.id : '';
	// The closed field writes the chosen name into the input. That is not a search.
	if (selectedLabel && query === selectedLabel) {
		if (filter.value !== '') {
			filter.value = '';
			void debouncedSearch('');
		}
		return;
	}

	filter.value = query;
	void debouncedSearch(query);
};

// Load initial results
onMounted(() => {
	void executeSearch('');
});

const onProjectSelected = (projectId: unknown) => {
	if (projectId === undefined) {
		emit('clear');
		return;
	}

	if (typeof projectId !== 'string') return;
	if (projectId === SEARCH_HINT_VALUE || projectId === MORE_RESULTS_VALUE) return;

	if (projectId === GLOBAL_GROUP.id) {
		emit('update:shareWithAllUsers', true);
		void nextTick(() => {
			lookupGeneration.value += 1;
			void nextTick(() => {
				projectLookup.value?.focusOnInput();
			});
		});
		return;
	}

	const project = searchResults.value.find((p) => p.id === projectId);

	if (!project) {
		return;
	}

	if (Array.isArray(model.value)) {
		model.value = [...model.value, project];
		void nextTick(() => {
			lookupGeneration.value += 1;
			// The new field replaces the old one. Focus it so the next add can start.
			void nextTick(() => {
				projectLookup.value?.focusOnInput();
			});
		});
	} else {
		model.value = project;
	}
	emit('projectAdded', project);
};

const roleItems = computed(() =>
	(props.roles ?? []).flatMap((role) =>
		role.slug && role.displayName ? [{ value: role.slug, label: role.displayName }] : [],
	),
);

function onRoleSelect(project: ProjectSharingData, value: unknown) {
	if (typeof value !== 'string') return;
	void onRoleAction(project, value);
}

const showStaticRole = computed(() => !!props.roleDescriptions && !!props.roles?.length);
const staticRole = computed(() => (showStaticRole.value ? props.roles?.[0] : undefined));
const staticRoleDescription = computed(() =>
	staticRole.value ? props.roleDescriptions?.[staticRole.value.slug] : undefined,
);

const canRemoveProject = (project: ProjectSharingData) =>
	!(project.id === GLOBAL_GROUP.id && !props.canShareGlobally);

const onRoleAction = async (project: ProjectSharingData, role: string) => {
	if (!Array.isArray(model.value) || props.readonly) {
		return;
	}

	if (project.id === GLOBAL_GROUP.id && role === 'remove') {
		emit('update:shareWithAllUsers', false);

		return;
	}

	if (role === 'remove') {
		if (props.confirmRemoval) {
			const {
				title,
				message: confirmMessage,
				confirmButtonText,
				cancelButtonText,
			} = props.confirmRemoval(project);
			const confirmed = await message.confirm(confirmMessage, title, {
				confirmButtonText,
				cancelButtonText,
			});
			if (confirmed !== MODAL_CONFIRM) {
				return;
			}
		}

		model.value = model.value.filter((p) => p.id !== project.id);
		emit('projectRemoved', project);
	}
};
</script>
<template>
	<div>
		<N8nTooltip :disabled="!props.disabledTooltip" placement="top">
			<template #content>{{ props.disabledTooltip }}</template>
			<N8nCombobox
				v-if="!props.static || props.disabledTooltip"
				:key="lookupGeneration"
				ref="projectLookup"
				:model-value="Array.isArray(model) ? undefined : selectedSingleProject?.id"
				data-test-id="project-sharing-select"
				ignore-filter
				:items="shareItems"
				:placeholder="selectPlaceholder"
				:empty-text="noDataText"
				:size="size ?? 'medium'"
				:disabled="props.readonly || !!props.disabledTooltip"
				:clearable
				:teleported="props.teleported"
				:icon="selectedProjectIcon"
				@update:model-value="onProjectSelected"
				@update:search-term="setFilter"
			>
				<template #item-label="{ item }">
					<template v-for="project in [projectById(item.value)]" :key="project?.id ?? 'notice'">
						<ProjectSharingInfo v-if="project" :project="project" />
						<N8nText v-else size="small" color="text-light">{{ item.label }}</N8nText>
					</template>
				</template>
			</N8nCombobox>
		</N8nTooltip>
		<ul
			v-if="listEntries"
			:class="[
				$style.selectedProjects,
				(!props.static || props.disabledTooltip) && $style.afterLookup,
			]"
		>
			<li v-if="props.homeProject" :class="$style.project" data-test-id="project-sharing-owner">
				<ProjectSharingInfo :project="props.homeProject">
					<span v-if="showStaticRole" :class="$style.rectBadge">
						{{ locale.baseText('auth.roles.owner') }}
					</span>
					<N8nBadge v-else variant="outline">
						{{ locale.baseText('auth.roles.owner') }}
					</N8nBadge></ProjectSharingInfo
				>
			</li>
			<template v-for="entry in listEntries" :key="entry.project.id">
				<li
					v-if="entry.kind === 'unshared'"
					:class="$style.project"
					data-test-id="project-sharing-unshared-item"
				>
					<ProjectSharingInfo :project="entry.project" :subtitle="entry.subtitle">
						<slot name="unshared-actions" :project="entry.project" />
					</ProjectSharingInfo>
				</li>
				<li v-else :class="$style.project" data-test-id="project-sharing-list-item">
					<ProjectSharingInfo :project="entry.project">
						<span v-if="staticRole" :class="$style.trailingRow">
							<N8nText
								color="text-light"
								:title="staticRoleDescription"
								data-test-id="project-sharing-static-role"
							>
								{{ staticRole.displayName }}
							</N8nText>
							<N8nTooltip
								v-if="canRemoveProject(entry.project)"
								as-child
								:content="locale.baseText('projects.sharing.removeAccess')"
								placement="top"
							>
								<N8nButton
									variant="outline"
									icon-only
									native-type="button"
									icon="trash-2"
									:aria-label="locale.baseText('projects.sharing.removeAccess')"
									:disabled="props.readonly"
									focusable-when-disabled
									data-test-id="project-sharing-remove"
									@click="onRoleAction(entry.project, 'remove')"
								/>
							</N8nTooltip>
						</span>
					</ProjectSharingInfo>
					<N8nSelect2
						v-if="
							props.roles?.length &&
							!props.static &&
							!showStaticRole &&
							canRemoveProject(entry.project)
						"
						:class="$style.projectRoleSelect"
						:model-value="props.roles[0]?.slug"
						:items="roleItems"
						:disabled="props.readonly"
						data-test-id="project-sharing-role-select"
						size="small"
						@update:model-value="onRoleSelect(entry.project, $event)"
					/>
					<N8nTooltip
						v-if="!props.static && !showStaticRole && canRemoveProject(entry.project)"
						as-child
						:content="locale.baseText('projects.sharing.removeAccess')"
						placement="top"
					>
						<N8nButton
							variant="outline"
							icon-only
							native-type="button"
							icon="trash-2"
							:aria-label="locale.baseText('projects.sharing.removeAccess')"
							:disabled="props.readonly"
							focusable-when-disabled
							data-test-id="project-sharing-remove"
							@click="onRoleAction(entry.project, 'remove')"
						/>
					</N8nTooltip>
				</li>
			</template>
		</ul>
	</div>
</template>

<style lang="scss" module>
.project {
	display: flex;
	width: 100%;
	align-items: center;
	padding: var(--spacing--2xs) 0;
	gap: var(--spacing--2xs);
}

.rectBadge {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	white-space: nowrap;
	height: var(--height--sm);
	padding-inline: var(--spacing--2xs);
	border: 1px solid var(--border-color);
	border-radius: var(--radius);
	font-size: var(--font-size--xs);
	font-weight: var(--font-weight--bold);
	color: var(--text-color);
}

.trailingRow {
	display: flex;
	align-items: center;
	flex-shrink: 0;
	gap: var(--spacing--2xs);
	white-space: nowrap;
}

.selectedProjects {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	margin: 0;
	padding: 0;
	list-style: none;

	li {
		padding-block: 0;
		padding-inline: var(--spacing--xs);
		border-radius: var(--radius);
		background-color: light-dark(var(--background--subtle), var(--background--surface));
	}
}

.afterLookup {
	margin-top: var(--spacing--xs);
}

.projectRoleSelect {
	width: auto;
}
</style>

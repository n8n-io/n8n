<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import type { ChangeLocationSearchResult } from '../folders.types';
import { useFoldersStore } from '../folders.store';
import { computed, ref, useTemplateRef, watch } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import type { FolderResourceType } from '@n8n/api-types';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { DEBOUNCE_TIME } from '@/app/constants';

import { N8nCombobox, N8nText } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
/**
 * This component is used to select a folder within a project.
 * If parentFolderId is provided it will filter out the parent folder from the results.
 * If currentFolderId is provided it will filter out the current folder and all its children from the results (done in the back-end).
 * Root folder of the project is included in the results unless it is the current folder or parent folder.
 */

type Props = {
	selectedLocation: ChangeLocationSearchResult | null;
	selectedProjectId: string; // The project where the resource is being moved to
	currentProjectId?: string; // The project where the resource is currently located
	currentFolderId?: string;
	parentFolderId?: string;
	resourceType?: FolderResourceType;
	teleported?: boolean;
	inputId?: string;
	autofocus?: boolean;
};

const props = withDefaults(defineProps<Props>(), {
	selectedLocation: null,
	currentProjectId: undefined,
	currentFolderId: undefined,
	parentFolderId: undefined,
	resourceType: 'workflow',
	teleported: true,
	inputId: undefined,
	autofocus: false,
});

const emit = defineEmits<{
	'location:selected': [value: ChangeLocationSearchResult];
	'load:error': [cause: unknown];
}>();

const i18n = useI18n();

const foldersStore = useFoldersStore();
const moveFolderDropdown = useTemplateRef<{ focusOnInput: () => void }>('moveFolderDropdown');

watch(
	moveFolderDropdown,
	(select) => {
		if (props.autofocus) select?.focusOnInput();
	},
	{ flush: 'post' },
);

const availableLocations = ref<ChangeLocationSearchResult[]>([]);
const loading = ref(false);
const initialLoading = ref(true);
const activeQuery = ref('');
const menuOpen = ref(false);
let generation = 0;
// The field clears its search after a choice. That refetch must not replace the choice
// with the project root before the parent stores it.
let chosenLocationId: string | undefined;

const locationItems = computed(() => {
	const locations = [...availableLocations.value];
	const selected = props.selectedLocation;
	// Keep the selected label available when the menu is closed. During an open
	// search, show only the matches so an empty result can show the no-data text.
	if (
		selected &&
		(activeQuery.value === '' || !menuOpen.value) &&
		!locations.some((location) => location.id === selected.id)
	) {
		locations.unshift(selected);
	}
	return locations.map((location) => ({
		value: location.id,
		label: location.name,
	}));
});

function locationById(id: string) {
	return (
		availableLocations.value.find((location) => location.id === id) ??
		(props.selectedLocation?.id === id ? props.selectedLocation : undefined)
	);
}

function onLocationSelect(id: unknown) {
	if (typeof id !== 'string') return;
	const location = locationById(id);
	if (!location) return;
	chosenLocationId = location.id;
	emit('location:selected', location);
}

const fetchAvailableLocations = async (query?: string) => {
	const requestGeneration = ++generation;
	loading.value = true;

	try {
		const folders = await foldersStore.fetchFoldersAvailableForMove(
			props.selectedProjectId,
			props.currentFolderId,
			{ name: query ?? undefined },
			props.resourceType,
		);

		if (requestGeneration !== generation) return;

		if (!props.parentFolderId) {
			availableLocations.value = folders;
		} else {
			availableLocations.value = folders.filter((folder) => folder.id !== props.parentFolderId);
		}

		const rootFolderName = i18n.baseText('folders.move.project.root.name');
		const isQueryMatchesRoot =
			!query || rootFolderName.toLowerCase().includes(query?.toLowerCase());

		// Finally always add project root to the results
		const projectRoot: ChangeLocationSearchResult = {
			id: props.selectedProjectId,
			name: rootFolderName,
			resource: 'project',
			createdAt: '',
			updatedAt: '',
			workflowCount: 0,
			subFolderCount: 0,
			path: [],
		};
		if (isQueryMatchesRoot) {
			availableLocations.value.unshift(projectRoot);
		}

		// Auto-select project root if no location is selected (initial load, not search)
		if (!query && !props.selectedLocation && !chosenLocationId) {
			emit('location:selected', projectRoot);
			chosenLocationId = projectRoot.id;
		}
	} catch (cause) {
		if (requestGeneration === generation) emit('load:error', cause);
	} finally {
		if (requestGeneration === generation) {
			loading.value = false;
			initialLoading.value = false;
		}
	}
};

watch(
	() => [props.selectedProjectId, props.currentFolderId, props.parentFolderId, props.resourceType],
	() => {
		availableLocations.value = [];
		initialLoading.value = true;
		activeQuery.value = '';
		chosenLocationId = props.selectedLocation?.id;
		void fetchAvailableLocations();
	},
	{ immediate: true },
);

const debouncedFetch = useDebounceFn((query?: string) => {
	void fetchAvailableLocations(query);
}, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));

function onOpenChange(open: boolean) {
	menuOpen.value = open;
	if (open || activeQuery.value === '') return;

	// Closing the menu ends the search. Replace any pending search so a late
	// result does not replace the full list after the menu closes.
	activeQuery.value = '';
	void debouncedFetch(undefined);
}

function onSearchTerm(query: string) {
	const selected = props.selectedLocation;
	const selectedName = selected?.name ?? '';
	// The closed field writes the chosen name, or the raw id before that label
	// is back in the list. Neither value is a search.
	if (selected && (query === selectedName || query === selected.id)) {
		if (activeQuery.value !== '') {
			activeQuery.value = '';
			void debouncedFetch(undefined);
		}
		return;
	}

	activeQuery.value = query;
	void debouncedFetch(query);
}

const maxPathLength = 4;
const separator = '/';

const isTopLevelFolder = (location: ChangeLocationSearchResult, index: number) => {
	return index === location.path.length - 1 || index >= 3;
};
</script>

<template>
	<div :class="$style['move-folder-dropdown']" data-test-id="move-to-folder-dropdown">
		<N8nLoading v-if="initialLoading" :rows="1" :class="$style['loading-skeleton']" />
		<N8nCombobox
			v-else
			ref="moveFolderDropdown"
			:id="inputId"
			:model-value="selectedLocation?.id"
			:items="locationItems"
			:ignore-filter="true"
			:icon="{ type: 'icon', value: 'search' }"
			:loading="loading"
			:auto-focus="autofocus"
			:teleported="teleported"
			:placeholder="i18n.baseText('folders.move.modal.folder.placeholder')"
			:empty-text="i18n.baseText('folders.move.modal.folder.noData.label')"
			@update:model-value="onLocationSelect"
			@update:search-term="onSearchTerm"
			@update:open="onOpenChange"
		>
			<template #item-label="{ item }">
				<template v-for="location in [locationById(item.value)]" :key="location?.id ?? 'missing'">
					<div
						v-if="location"
						:class="$style['folder-select-item']"
						data-test-id="move-to-folder-option"
					>
						<ul :class="$style.list">
							<li v-if="location.resource === 'project'" :class="$style.current">
								<N8nText>{{ location.name }}</N8nText>
							</li>
							<template v-else>
								<li v-if="location.path.length > maxPathLength" :class="$style.item">
									<N8nText>...</N8nText>
								</li>
								<li v-if="location.path.length > 0" :class="$style.separator">
									<N8nText>{{ separator }}</N8nText>
								</li>
								<template
									v-for="(fragment, index) in location.path.slice(-maxPathLength)"
									:key="`${location.id}-${index}`"
								>
									<li
										:class="{
											[$style.item]: true,
											[$style.current]: isTopLevelFolder(location, index),
										}"
										:title="fragment"
										:data-resourceid="fragment"
										data-test-id="breadcrumbs-item"
										data-target="folder-breadcrumb-item"
									>
										<N8nText>
											{{ fragment }}
										</N8nText>
									</li>
									<li v-if="!isTopLevelFolder(location, index)" :class="$style.separator">
										<N8nText>{{ separator }}</N8nText>
									</li>
								</template>
							</template>
						</ul>
					</div>
					<N8nText v-else>{{ item.label }}</N8nText>
				</template>
			</template>
		</N8nCombobox>
	</div>
</template>

<style module lang="scss">
.move-folder-dropdown {
	display: flex;
	padding-top: var(--spacing--2xs);
}

.loading-skeleton {
	width: 100%;
	margin: 0;

	:global(.el-skeleton__item) {
		height: 40px;
		margin: 0;
	}
}

.folder-select-item {
	display: flex;
	gap: var(--spacing--2xs);
	align-items: center;
	max-width: 90%;
	overflow: hidden;
	white-space: nowrap;

	li {
		padding: var(--spacing--4xs) var(--spacing--5xs) var(--spacing--5xs);
	}
}

.list {
	display: flex;
	list-style: none;
	align-items: center;
}

.item,
.item * {
	display: block;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;

	color: var(--color--text--tint-1);
	font-size: var(--font-size--sm);
	line-height: var(--line-height--xs);
}

.item {
	max-width: var(--spacing--4xl);
}

.item.current span {
	color: var(--color--text--shade-1);
}

.separator {
	font-size: var(--font-size--sm);
	color: var(--color--text--tint-1);
}
</style>

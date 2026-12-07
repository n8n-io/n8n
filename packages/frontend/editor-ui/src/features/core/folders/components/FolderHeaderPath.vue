<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue';
import { RouterLink, useRouter, type RouteLocationRaw } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import {
	N8nDropdownMenu,
	N8nIconButton,
	N8nInlineTextEdit,
	N8nText,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useFoldersStore } from '../folders.store';
import type { FolderShortInfo } from '../folders.types';

type DropTarget = { id: string; name: string };

const props = defineProps<{
	/** The list page that holds the folders, such as Workflows */
	pageLabel: string;
	pageTo: RouteLocationRaw;
	/** The project of the list: a drop on the page moves the item to the project root */
	project: DropTarget;
	currentFolder: FolderShortInfo;
	folderTo: (folderId: string) => RouteLocationRaw;
	readOnly?: boolean;
}>();

const emit = defineEmits<{
	rename: [name: string];
	folderDrop: [folder: DropTarget];
	projectDrop: [project: DropTarget];
}>();

const i18n = useI18n();
const router = useRouter();
const foldersStore = useFoldersStore();

const isDragging = computed(() => foldersStore.draggedElement !== null);

/**
 * The folders above the current folder, from the top folder down, as far as they are known,
 * and the first folder up the path that is not known yet
 */
const knownPath = computed(() => {
	const ancestors: FolderShortInfo[] = [];
	const seen = new Set<string>([props.currentFolder.id]);
	let parentId = props.currentFolder.parentFolder;
	while (parentId && !seen.has(parentId)) {
		const folder = foldersStore.breadcrumbsCache[parentId];
		if (!folder) return { ancestors, missingId: parentId };
		ancestors.unshift(folder);
		seen.add(parentId);
		parentId = folder.parentFolder;
	}
	return { ancestors, missingId: undefined };
});
const ancestors = computed(() => knownPath.value.ancestors);

// Folders reached by a search or a link are not in the cache. Load their path once, so the
// path does not start in the middle as if that folder were at the project root.
const requestedPaths = new Set<string>();
watch(
	() => knownPath.value.missingId,
	async (missingId) => {
		if (!missingId || requestedPaths.has(missingId)) return;
		requestedPaths.add(missingId);
		try {
			await foldersStore.getFolderPath(props.project.id, missingId);
		} catch {
			// The path shows the known folders only.
		}
	},
	{ immediate: true },
);

// The parent folder shows; the folders above it fold into a menu, so the path stays short.
const parent = computed(() => ancestors.value.at(-1));
const hiddenItems = computed<Array<DropdownMenuItemProps<string>>>(() =>
	ancestors.value.slice(0, -1).map((folder) => ({
		id: folder.id,
		label: folder.name,
		testId: 'folder-header-path-hidden-item',
	})),
);

function onHiddenItemSelect(folderId: string) {
	void router.push(props.folderTo(folderId));
}

// While the user drags, the menu opens on hover, so a hidden folder can take the drop.
function onHiddenItemDrop(item: DropdownMenuItemProps<string>) {
	if (isDragging.value && item.label) emit('folderDrop', { id: item.id, name: item.label });
}

function onTargetEnter(type: 'folder' | 'project', target: DropTarget) {
	if (!isDragging.value) return;
	foldersStore.activeDropTarget = { type, ...target };
}

function onPageDrop() {
	if (isDragging.value) emit('projectDrop', props.project);
}

function onParentDrop() {
	if (isDragging.value && parent.value) {
		emit('folderDrop', { id: parent.value.id, name: parent.value.name });
	}
}

const renameInput = useTemplateRef('renameInput');

defineExpose({
	focusRename: () => renameInput.value?.forceFocus(),
	cancelRename: () => renameInput.value?.forceCancel(),
});
</script>

<template>
	<!-- A drag turns off pointer events everywhere except on elements with data-droppable. -->
	<div :class="[$style.path, { [$style.dragging]: isDragging }]" data-test-id="folder-header-path">
		<RouterLink
			:to="pageTo"
			:class="[$style.link, $style.dropTarget]"
			:title="pageLabel"
			data-test-id="folder-header-path-page"
			data-droppable
			@mouseenter="onTargetEnter('project', project)"
			@mouseup="onPageDrop"
		>
			{{ pageLabel }}
		</RouterLink>
		<template v-if="hiddenItems.length">
			<span :class="$style.separator" aria-hidden="true">/</span>
			<N8nDropdownMenu
				:items="hiddenItems"
				placement="bottom-start"
				:trigger="isDragging ? 'hover' : 'click'"
				content-test-id="folder-header-path-hidden-items"
				@select="onHiddenItemSelect"
			>
				<template #trigger>
					<N8nIconButton
						variant="ghost"
						icon="ellipsis-12"
						size="small"
						:aria-label="i18n.baseText('folders.breadcrumbs.hiddenFolders')"
						data-test-id="folder-header-path-more"
						data-droppable
					/>
				</template>
				<template #item-label="{ item, ui }">
					<N8nText
						:class="ui.class"
						:title="item.label"
						size="medium"
						color="text-dark"
						data-droppable
						@mouseup="onHiddenItemDrop(item)"
					>
						{{ item.label }}
					</N8nText>
				</template>
			</N8nDropdownMenu>
		</template>
		<template v-if="parent">
			<span :class="$style.separator" aria-hidden="true">/</span>
			<RouterLink
				:to="folderTo(parent.id)"
				:class="[$style.link, $style.dropTarget]"
				:title="parent.name"
				data-test-id="folder-header-path-parent"
				data-droppable
				@mouseenter="onTargetEnter('folder', { id: parent.id, name: parent.name })"
				@mouseup="onParentDrop"
			>
				{{ parent.name }}
			</RouterLink>
		</template>
		<span :class="$style.separator" aria-hidden="true">/</span>
		<N8nInlineTextEdit
			ref="renameInput"
			:key="currentFolder.id"
			:class="$style.current"
			:model-value="currentFolder.name"
			:placeholder="i18n.baseText('folders.rename.placeholder')"
			:max-length="30"
			:max-width="320"
			:read-only="readOnly"
			aria-current="page"
			data-test-id="breadcrumbs-item-current"
			@update:model-value="emit('rename', $event)"
		/>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.path {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	min-width: 0;
	font-size: var(--font-size--xl);
	line-height: var(--line-height--sm);
}

// The page and the parent are the way back; the current folder carries the weight.
.link {
	@include utils.utils-ellipsis;
	min-width: 0;
	color: var(--text-color--subtle);
	font-weight: var(--font-weight--medium);
	text-decoration: none;
	border-radius: var(--radius);
	// The links give way first, so the current folder stays readable.
	flex-shrink: 1;

	&:hover {
		color: var(--text-color);
	}
}

// The same slash as the rest of the page path in the project header.
.separator {
	flex-shrink: 0;
	color: var(--text-color--subtler);
	font-weight: var(--font-weight--regular);
	user-select: none;
}

.current {
	flex-shrink: 0;
	color: var(--text-color);
	font-weight: var(--font-weight--medium);
}

// While the user drags a workflow or a folder, the page and the parent take the drop.
.dragging {
	.dropTarget:hover {
		cursor: grabbing;
		color: var(--text-color);
		background-color: var(--callout--color--background--secondary);
		outline: var(--border-width) var(--border-style) var(--color--secondary);
	}

	.current {
		pointer-events: none;
	}
}
</style>

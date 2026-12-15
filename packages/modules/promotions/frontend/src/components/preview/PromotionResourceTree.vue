<script setup lang="ts">
import type {
	PromotionDirection,
	PromotionMissingDependency,
	PromotionResource,
} from '@n8n/api-types';
import {
	N8nBadge,
	N8nButton,
	N8nCheckbox,
	N8nIcon,
	N8nInput,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';

import { usePromotionPreviewLabels } from '../../composables/usePromotionPreviewLabels';
import { blockersOf, type BlockerIndex } from '../../promotionOperation';
import {
	availableKeys,
	groupCheck,
	selectableKeys,
	type GroupCheck,
	selectionCheck,
	type DisabledKeys,
	type Inclusion,
	type ResourceKey,
	type SelectionGraph,
} from '../../promotionPreview.selection';
import { flattenPreviewTree, type PreviewTreeItem } from '../../promotionPreview.tree';

const props = withDefaults(
	defineProps<{
		tree: PreviewTreeItem[];
		graph: SelectionGraph;
		selected: ReadonlySet<ResourceKey>;
		inclusion: Inclusion;
		inspectedKey?: ResourceKey;
		/** Blocked workflows, which users cannot add. */
		disabled: DisabledKeys;
		locked: boolean;
		direction: PromotionDirection;
		blockers: BlockerIndex;
		/**
		 * By workflow: the missing dependencies that the Issues tab lists. A workflow that no blocker
		 * stops gets a muted marker for them. The marker of a workflow that a blocker stops also
		 * counts those that are outside the access of the user.
		 */
		missingDependencies?: ReadonlyMap<ResourceKey, readonly PromotionMissingDependency[]>;
		/** False for a list that users only read, such as a review. Rows then only open their card. */
		selectable?: boolean;
	}>(),
	{ selectable: true },
);

const emit = defineEmits<{
	toggle: [key: ResourceKey];
	toggleGroup: [keys: ResourceKey[]];
	selectAll: [];
	clear: [];
	inspect: [key: ResourceKey];
	showBlockers: [];
}>();

const i18n = useI18n();
const { blockerMessage, changeLabel, missingDependencyMarker, selectLabel } =
	usePromotionPreviewLabels();

/** The color of the change label: green for new, red for removed, amber for the other changes. */
const CHANGE_COLOR = {
	added: 'success',
	modified: 'warning',
	archived: 'danger',
	deleted: 'danger',
	unchanged: 'text-light',
} as const satisfies Record<PromotionResource['change'], string>;

function markers(resource: PromotionResource) {
	const blockers = blockersOf(props.blockers, resource);
	const missing = props.missingDependencies?.get(resource.key);
	const blocked = blockerMessage(resource, blockers, missing);
	const meta =
		resource.type !== 'workflow' && blockers?.some(({ kind }) => kind === 'warning')
			? i18n.baseText('promotions.preview.marker.warning')
			: undefined;
	return {
		blocked,
		meta: blocked ? undefined : meta,
		missing: missing?.length ? missingDependencyMarker(missing, props.direction) : undefined,
	};
}

/**
 * Why a row is locked: the names of the selected resources that need it. Undefined when nothing
 * selected needs the resource, so users can clear it.
 */
function requiredBy(resource: PromotionResource): string | undefined {
	const keys = props.inclusion.requiredBy.get(resource.key);
	if (!keys?.length) return undefined;
	const names = keys.map((key) => props.graph.resources.get(key)?.name ?? key).join(', ');
	return i18n.baseText('promotions.preview.tree.requiredBy', { interpolate: { names } });
}

/**
 * The parent in front of the name: the folder that holds the resource, and `…/` when more folders
 * hold that one. Undefined at the top of a project.
 */
function parentLabel(path: readonly string[] = []): string | undefined {
	if (path.length === 0) return undefined;
	return `${path.length > 1 ? '…/' : ''}${path[path.length - 1]}/`;
}

/** Where the resource sits, from its project to its own name. */
function fullPath(item: PreviewTreeItem): string | undefined {
	if (!item.project && !item.path?.length) return undefined;
	return [item.project, ...(item.path ?? []), item.label].filter(Boolean).join(' / ');
}

/** The tooltip delay of a cut-off path or name, so a pointer that moves past opens nothing. */
const TRUNCATED_TOOLTIP_DELAY = 250;

/** The row whose name is cut off under the pointer. Only that name gets a tooltip. */
const cutOffName = ref<ResourceKey>();

function onNameEnter(event: MouseEvent, key: ResourceKey) {
	const label = event.currentTarget;
	cutOffName.value =
		label instanceof HTMLElement && label.scrollWidth > label.clientWidth ? key : undefined;
}

/** The sections that users closed. Their rows hide, and the heading keeps its checkbox. */
const collapsed = ref(new Set<string>());

function toggleCollapsed(id: string) {
	const next = new Set(collapsed.value);
	if (!next.delete(id)) next.add(id);
	collapsed.value = next;
}

const rows = computed(() => {
	let section: string | undefined;
	return flattenPreviewTree(props.tree).map(({ item, indent }) => {
		if (item.kind === 'section') section = item.id;
		const resource = props.graph.resources.get(item.id);
		return {
			item,
			indent,
			section: item.kind === 'section' ? undefined : section,
			group: item.memberKeys
				? groupCheck(props.graph, props.inclusion, item.memberKeys, props.disabled)
				: undefined,
			resource,
			check: resource
				? selectionCheck(resource, {
						selected: props.selected,
						inclusion: props.inclusion,
						disabled: props.disabled,
						locked: props.locked,
					})
				: undefined,
			marker: resource ? markers(resource) : undefined,
			required: resource && props.selectable ? requiredBy(resource) : undefined,
			parent: parentLabel(item.path),
			location: fullPath(item),
			change: resource ? changeLabel(resource, props.direction) : undefined,
		};
	});
});

/** Filters the rows by name. "Select all" and the section checkboxes still act on every row. */
const search = ref('');
const query = computed(() => search.value.trim().toLocaleLowerCase());

const visibleRows = computed(() => {
	if (!query.value) {
		return rows.value.filter(
			({ section }) => section === undefined || !collapsed.value.has(section),
		);
	}
	// While users search, a match shows even in a collapsed section, under its heading.
	const matches = rows.value.filter(
		({ item }) => item.kind === 'resource' && item.label.toLocaleLowerCase().includes(query.value),
	);
	const sections = new Set(matches.map(({ section }) => section));
	return rows.value.filter((row) => matches.includes(row) || sections.has(row.item.id));
});

/** A closed section with part of it selected shows how much, because its rows are hidden. */
function groupTotal(id: string, { state, included, total }: GroupCheck): string {
	return collapsed.value.has(id) && state === 'indeterminate' ? `${included}/${total}` : `${total}`;
}

const available = computed(() => availableKeys(props.graph, props.disabled));

/** What "Select all" can select at most. A blocked workflow counts, because users can still clear it. */
const selectableTotal = computed(() => selectableKeys(props.graph).length);

const allState = computed(() => {
	if (props.selected.size === 0) return 'unchecked';
	return available.value.every((key) => props.selected.has(key)) ? 'checked' : 'indeterminate';
});
</script>

<template>
	<div :class="$style.tree" data-test-id="promotion-preview-tree">
		<N8nInput
			v-model="search"
			size="small"
			clearable
			:placeholder="i18n.baseText('promotions.preview.tree.search')"
			:aria-label="i18n.baseText('promotions.preview.tree.search')"
			:class="$style.search"
			data-test-id="promotion-preview-tree-search"
		>
			<template #prefix><N8nIcon icon="search" size="small" /></template>
		</N8nInput>
		<template v-if="selectable">
			<div :class="$style.row">
				<N8nCheckbox
					:model-value="allState === 'checked'"
					:indeterminate="allState === 'indeterminate'"
					:disabled="locked || (available.length === 0 && allState === 'unchecked')"
					:aria-label="i18n.baseText('promotions.preview.tree.selectAll')"
					data-test-id="promotion-preview-select-all"
					@update:model-value="allState === 'checked' ? emit('clear') : emit('selectAll')"
				/>
				<N8nText step="xs" bold color="text-dark" :class="$style.selectAllLabel">
					{{ i18n.baseText('promotions.preview.tree.selectAll') }}
					<span data-test-id="promotion-preview-select-all-total">({{ selectableTotal }})</span>
				</N8nText>
			</div>
			<span :class="$style.separator" aria-hidden="true" />
		</template>

		<ul :class="$style.list" role="list">
			<template
				v-for="{
					item,
					indent,
					section,
					resource,
					check,
					marker,
					group,
					required,
					change,
					parent,
					location,
				} in visibleRows"
				:key="item.id"
			>
				<li
					v-if="item.kind === 'section'"
					:class="$style.heading"
					data-test-id="promotion-preview-tree-group"
					:data-group-id="item.id"
				>
					<N8nCheckbox
						v-if="selectable && group"
						:model-value="group.state === 'checked'"
						:indeterminate="group.state === 'indeterminate'"
						:disabled="locked || !group.canToggle"
						:aria-label="
							i18n.baseText('promotions.preview.tree.group.select', {
								interpolate: { group: item.label },
							})
						"
						data-test-id="promotion-preview-group-checkbox"
						@update:model-value="emit('toggleGroup', item.memberKeys ?? [])"
					/>
					<N8nIcon v-if="item.icon" :icon="item.icon" size="small" :class="$style.icon" />
					<N8nText step="xs" bold color="text-dark" :class="$style.groupLabel">
						{{ item.label }}
						<!-- Inside the label, so the total looks like part of the group name. -->
						<span v-if="group" data-test-id="promotion-preview-group-total"
							>({{ groupTotal(item.id, group) }})</span
						>
					</N8nText>
					<N8nButton
						variant="ghost"
						size="xsmall"
						icon-only
						:aria-expanded="!collapsed.has(item.id)"
						:aria-label="
							i18n.baseText(
								collapsed.has(item.id)
									? 'promotions.preview.tree.group.expand'
									: 'promotions.preview.tree.group.collapse',
								{ interpolate: { group: item.label } },
							)
						"
						data-test-id="promotion-preview-group-collapse"
						@click="toggleCollapsed(item.id)"
					>
						<template #icon>
							<N8nIcon
								:icon="collapsed.has(item.id) ? 'chevron-right' : 'chevron-down'"
								size="small"
							/>
						</template>
					</N8nButton>
				</li>
				<li
					v-else-if="resource && check && marker"
					:class="[
						$style.row,
						$style.resource,
						{ [$style.inSection]: section, [$style.inspected]: inspectedKey === item.id },
					]"
					data-test-id="promotion-preview-tree-row"
					:data-resource-key="item.id"
				>
					<N8nCheckbox
						v-if="selectable"
						:model-value="check.checked"
						:indeterminate="check.indeterminate"
						:disabled="check.disabled"
						:aria-label="selectLabel(resource)"
						data-test-id="promotion-preview-tree-checkbox"
						@update:model-value="emit('toggle', resource.key)"
					/>
					<button
						type="button"
						:class="[$style.name, { [$style.muted]: selectable && check.disabled }]"
						:style="{ '--preview-tree--indent': indent }"
						:aria-current="inspectedKey === item.id ? 'true' : undefined"
						:aria-description="location"
						@click="emit('inspect', item.id)"
					>
						<N8nIcon v-if="item.icon" :icon="item.icon" size="small" :class="$style.icon" />
						<span :class="$style.text">
							<!-- The path shows one folder. The tooltip shows the full path, project included. -->
							<N8nTooltip
								v-if="parent"
								placement="top"
								:show-after="TRUNCATED_TOOLTIP_DELAY"
								as-child
							>
								<template #content>{{ location }}</template>
								<N8nText
									step="xs"
									color="text-light"
									:class="$style.path"
									data-test-id="promotion-preview-tree-path"
								>
									{{ parent }}
								</N8nText>
							</N8nTooltip>
							<N8nTooltip
								placement="top"
								:show-after="TRUNCATED_TOOLTIP_DELAY"
								:disabled="cutOffName !== item.id"
								as-child
							>
								<template #content>{{ item.label }}</template>
								<N8nText
									step="xs"
									color="text-dark"
									:class="$style.label"
									@mouseenter="onNameEnter($event, item.id)"
								>
									{{ item.label }}
								</N8nText>
							</N8nTooltip>
							<N8nText v-if="marker.meta" step="2xs" color="text-light" :class="$style.meta">
								{{ marker.meta }}
							</N8nText>
						</span>
					</button>
					<!-- A locked row names the selected resources that need it, so users know why they cannot clear it. -->
					<N8nTooltip v-if="required" placement="right" as-child>
						<template #content>{{ required }}</template>
						<N8nBadge
							tabindex="0"
							:aria-label="required"
							:class="$style.required"
							data-test-id="promotion-preview-tree-required"
						>
							{{ i18n.baseText('promotions.preview.tree.required') }}
						</N8nBadge>
					</N8nTooltip>
					<!-- Only the Issues tab of Apply lists these blockers, so Promote shows a plain marker. As
					the trigger itself, each one opens the tooltip on keyboard focus. -->
					<N8nTooltip v-if="marker.blocked" placement="right" as-child>
						<!-- Plain text: a personal project name such as `Name <email>` is not HTML. -->
						<template #content>{{ marker.blocked }}</template>
						<N8nButton
							v-if="direction === 'apply'"
							variant="ghost"
							size="xsmall"
							icon-only
							:aria-label="marker.blocked"
							data-test-id="promotion-preview-tree-blocker"
							@click="emit('showBlockers')"
						>
							<template #icon>
								<N8nIcon icon="triangle-alert" size="small" color="warning" />
							</template>
						</N8nButton>
						<span
							v-else
							role="img"
							tabindex="0"
							:aria-label="marker.blocked"
							:class="$style.blockerMarker"
							data-test-id="promotion-preview-tree-blocker"
						>
							<N8nIcon icon="triangle-alert" size="small" color="warning" />
						</span>
					</N8nTooltip>
					<!-- A missing dependency does not stop the workflow, so the marker is muted, not amber. -->
					<N8nTooltip v-else-if="marker.missing" placement="right" as-child>
						<template #content>{{ marker.missing }}</template>
						<N8nButton
							variant="ghost"
							size="xsmall"
							icon-only
							:aria-label="marker.missing"
							data-test-id="promotion-preview-tree-dependencies"
							@click="emit('showBlockers')"
						>
							<template #icon>
								<N8nIcon icon="triangle-alert" size="small" color="text-light" />
							</template>
						</N8nButton>
					</N8nTooltip>
					<N8nText
						v-if="change"
						step="2xs"
						:color="CHANGE_COLOR[resource.change]"
						:class="$style.change"
						data-test-id="promotion-preview-tree-change"
					>
						{{ change }}
					</N8nText>
				</li>
			</template>
		</ul>
		<N8nText
			v-if="query && visibleRows.length === 0"
			step="xs"
			color="text-light"
			:class="$style.noMatch"
			data-test-id="promotion-preview-tree-no-match"
		>
			{{ i18n.baseText('promotions.preview.tree.search.empty') }}
		</N8nText>
	</div>
</template>

<style module lang="scss">
.tree {
	display: flex;
	flex-direction: column;
	height: 100%;
	min-height: 0;
	overflow-y: auto;
	padding: var(--spacing--xs) var(--spacing--2xs);
}

.search {
	flex-shrink: 0;
	margin-bottom: var(--spacing--2xs);
}

.noMatch {
	padding: var(--spacing--2xs);
}

.list {
	margin: 0;
	padding: 0;
	list-style: none;
}

.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--height--md);
	padding: 0 var(--spacing--2xs);
	border-radius: var(--radius--3xs);
}

/* The same hover and selection as the inbox list. Both colors are transparent, so they show on
   any page background. */
.resource {
	padding-left: calc(var(--spacing--2xs) + var(--spacing--xs));
}

.resource:hover {
	background-color: var(--background--hover);
}

/* A line along the rows of a section, under the checkbox of its heading. */
.inSection {
	position: relative;

	&::before {
		content: '';
		position: absolute;
		top: 0;
		bottom: 0;
		left: calc(2 * var(--spacing--2xs));
		border-left: var(--border-width) solid var(--border-color);
	}
}

.inspected,
.inspected:hover {
	background-color: var(--background--active);
}

.heading {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--height--sm);
	padding: 0 var(--spacing--2xs);
}

.groupLabel {
	flex: 1;
	font-weight: var(--font-weight--bold);
}

.selectAllLabel {
	flex: 1;
}

.separator {
	display: block;
	height: var(--border-width);
	margin: var(--spacing--2xs) 0;
	background-color: var(--border-color);
}

.name {
	display: flex;
	flex: 1;
	align-items: center;
	gap: var(--spacing--3xs);
	min-width: 0;
	align-self: stretch;
	padding: 0;
	padding-left: calc(var(--preview-tree--indent) * var(--spacing--xs));
	border: none;
	background: none;
	text-align: left;
	cursor: pointer;

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
		outline-offset: calc(-1 * var(--focus--border-width));
	}
}

.icon {
	flex-shrink: 0;
	color: var(--icon-color);
}

.text {
	/* About the width of "…": too narrow for a letter before it. */
	--preview-tree--path-min: 1.2em;

	display: flex;
	align-items: baseline;
	gap: var(--spacing--3xs);
	min-width: 0;
}

.label,
.path {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

/* The path gives way first, down to a lone "…". Only then does the name shrink: it keeps its full
   width, but leaves room for that "…". */
.path {
	flex: 0 1 auto;
	min-width: 0;
}

.label {
	flex: 0 0 auto;
	max-width: 100%;
}

.path + .label {
	max-width: calc(100% - var(--preview-tree--path-min) - var(--spacing--3xs));
}

/* The checkbox mutes its own label when disabled. The name and its icon are a separate button, so they need the same token. */
.muted .icon,
.muted .path,
.muted .label {
	color: var(--checkbox--label--color--disabled);
}

.blockerMarker {
	display: inline-flex;
	align-items: center;
	padding: var(--spacing--5xs);

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
	}
}

.meta {
	flex-shrink: 0;
	white-space: nowrap;
}

.change {
	flex-shrink: 0;
	white-space: nowrap;
}

.required {
	flex-shrink: 0;

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
	}
}
</style>

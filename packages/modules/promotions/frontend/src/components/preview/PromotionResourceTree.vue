<script setup lang="ts">
import type {
	PromotionDirection,
	PromotionMissingDependency,
	PromotionResource,
} from '@n8n/api-types';
import { N8nButton, N8nCheckbox, N8nIcon, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { usePromotionPreviewLabels } from '../../composables/usePromotionPreviewLabels';
import { blockersOf, type BlockerIndex } from '../../promotionOperation';
import {
	availableKeys,
	groupCheck,
	selectionCheck,
	type DisabledKeys,
	type Inclusion,
	type ResourceKey,
	type SelectionGraph,
} from '../../promotionPreview.selection';
import { flattenPreviewTree, isContainer, type PreviewTreeItem } from '../../promotionPreview.tree';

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
	toggleContainer: [key: ResourceKey];
	toggleGroup: [keys: ResourceKey[]];
	selectAll: [];
	clear: [];
	inspect: [key: ResourceKey];
	showBlockers: [];
}>();

const i18n = useI18n();
const { blockerMessage, missingDependencyMarker, selectLabel, lockedReason } =
	usePromotionPreviewLabels();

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

const rows = computed(() =>
	flattenPreviewTree(props.tree).map(({ item, indent }) => {
		const resource = props.graph.resources.get(item.id);
		return {
			item,
			indent,
			group: item.memberKeys
				? groupCheck(props.graph, props.inclusion, item.memberKeys, props.disabled)
				: undefined,
			resource,
			check: resource
				? selectionCheck(props.graph, resource, {
						selected: props.selected,
						inclusion: props.inclusion,
						disabled: props.disabled,
						locked: props.locked,
					})
				: undefined,
			marker: resource ? markers(resource) : undefined,
		};
	}),
);

const available = computed(() => availableKeys(props.graph, props.disabled));

const allState = computed(() => {
	if (props.selected.size === 0) return 'unchecked';
	return available.value.every((key) => props.selected.has(key)) ? 'checked' : 'indeterminate';
});

// The row of the projects that users may not know holds more than one project.
function projectLockedReason(plain: PreviewTreeItem['plain']) {
	return i18n.baseText(
		plain === 'otherProjects'
			? 'promotions.preview.tree.otherProjects.locked'
			: 'promotions.preview.tree.project.locked',
	);
}

function onToggle(resource: PromotionResource) {
	if (isContainer(resource)) emit('toggleContainer', resource.key);
	else emit('toggle', resource.key);
}
</script>

<template>
	<div :class="$style.tree" data-test-id="promotion-preview-tree">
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
				</N8nText>
			</div>
			<span :class="$style.separator" aria-hidden="true" />
		</template>

		<ul :class="$style.list" role="list">
			<template
				v-for="({ item, indent, resource, check, marker, group }, index) in rows"
				:key="item.id"
			>
				<li
					v-if="item.kind === 'section' && index > 0"
					:class="$style.separatorItem"
					role="presentation"
				>
					<span :class="$style.separator" aria-hidden="true" />
				</li>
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
					<N8nText step="xs" bold color="text-dark" :class="$style.groupLabel">
						{{ item.label }}
						<!-- Inside the label, so the total looks like part of the group name. -->
						<span v-if="group" data-test-id="promotion-preview-group-total"
							>({{ group.total }})</span
						>
					</N8nText>
				</li>
				<li
					v-else-if="item.plain"
					:class="[$style.row, $style.resource]"
					data-test-id="promotion-preview-tree-label-row"
				>
					<!-- The same checkbox as the project rows, so the names line up. Users cannot select this row. -->
					<N8nCheckbox
						v-if="selectable"
						:model-value="false"
						disabled
						:aria-label="item.label"
						data-test-id="promotion-preview-tree-checkbox"
					/>
					<span :class="[$style.name, $style.static]" :style="{ '--preview-tree--indent': indent }">
						<N8nIcon v-if="item.icon" :icon="item.icon" size="small" :class="$style.icon" />
						<span :class="$style.text">
							<N8nText step="xs" color="text-dark" :class="[$style.label, $style.muted]">{{
								item.label
							}}</N8nText>
						</span>
					</span>
					<N8nTooltip placement="right" as-child>
						<template #content>{{ projectLockedReason(item.plain) }}</template>
						<span
							role="img"
							tabindex="0"
							:aria-label="projectLockedReason(item.plain)"
							:class="$style.lock"
							data-test-id="promotion-preview-tree-lock"
						>
							<N8nIcon icon="lock" size="small" color="text-light" />
						</span>
					</N8nTooltip>
				</li>
				<li
					v-else-if="item.locked && !resource"
					:class="[$style.row, $style.resource]"
					data-test-id="promotion-preview-tree-locked-row"
					:data-locked-id="item.id"
				>
					<N8nCheckbox
						v-if="selectable"
						:model-value="false"
						disabled
						:aria-label="selectLabel({ name: item.label } as PromotionResource)"
						data-test-id="promotion-preview-tree-checkbox"
					/>
					<span :class="[$style.name, $style.static]" :style="{ '--preview-tree--indent': indent }">
						<N8nIcon v-if="item.icon" :icon="item.icon" size="small" :class="$style.icon" />
						<span :class="$style.text">
							<N8nText step="xs" color="text-dark" :class="[$style.label, $style.muted]">{{
								item.label
							}}</N8nText>
						</span>
					</span>
					<N8nTooltip placement="right" as-child>
						<template #content>{{ lockedReason(item.locked) }}</template>
						<span
							role="img"
							tabindex="0"
							:aria-label="lockedReason(item.locked)"
							:class="$style.lock"
							data-test-id="promotion-preview-tree-lock"
						>
							<N8nIcon icon="lock" size="small" color="text-light" />
						</span>
					</N8nTooltip>
				</li>
				<li
					v-else-if="resource && check && marker"
					:class="[$style.row, $style.resource, { [$style.inspected]: inspectedKey === item.id }]"
					data-test-id="promotion-preview-tree-row"
					:data-resource-key="item.id"
				>
					<!-- A disabled checkbox cannot say why. The wrapper shows the reason of the marker. -->
					<N8nTooltip
						v-if="selectable"
						:disabled="!check.disabled || !marker.blocked"
						placement="top"
						as-child
					>
						<template #content>{{ marker.blocked }}</template>
						<span :class="$style.checkboxHint" data-test-id="promotion-preview-tree-checkbox-hint">
							<N8nCheckbox
								:model-value="check.checked"
								:indeterminate="check.indeterminate"
								:disabled="check.disabled || !!item.locked"
								:aria-label="selectLabel(resource)"
								data-test-id="promotion-preview-tree-checkbox"
								@update:model-value="onToggle(resource)"
							/>
						</span>
					</N8nTooltip>
					<button
						type="button"
						:class="[$style.name, { [$style.muted]: selectable && check.disabled }]"
						:style="{ '--preview-tree--indent': indent }"
						:aria-current="inspectedKey === item.id ? 'true' : undefined"
						@click="emit('inspect', item.id)"
					>
						<N8nIcon v-if="item.icon" :icon="item.icon" size="small" :class="$style.icon" />
						<span :class="$style.text">
							<N8nText
								step="xs"
								color="text-dark"
								:class="[$style.label, { [$style.muted]: item.locked }]"
								>{{ item.label }}</N8nText
							>
							<N8nText v-if="marker.meta" step="2xs" color="text-light" :class="$style.meta">
								{{ marker.meta }}
							</N8nText>
						</span>
					</button>
					<N8nTooltip v-if="item.locked" placement="right" as-child>
						<template #content>{{ lockedReason(item.locked) }}</template>
						<span
							role="img"
							tabindex="0"
							:aria-label="lockedReason(item.locked)"
							:class="$style.lock"
							data-test-id="promotion-preview-tree-lock"
						>
							<N8nIcon icon="lock" size="small" color="text-light" />
						</span>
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
				</li>
			</template>
		</ul>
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

/* The warning icon and the lock end the row. Both sit 4px closer to the right edge, in one column. */
.resource > :last-child:not(.name) {
	margin-right: calc(-1 * var(--spacing--4xs));
}

.resource:hover {
	background-color: var(--background--hover);
}

.inspected,
.inspected:hover {
	background-color: var(--background--active);
}

/* The wrapper is the tooltip trigger, because a disabled checkbox does not get pointer events in
   all browsers. */
.checkboxHint {
	display: flex;
	align-items: center;

	[data-disabled] {
		pointer-events: none;
	}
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

.separatorItem {
	list-style: none;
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
	display: flex;
	align-items: baseline;
	gap: var(--spacing--3xs);
	min-width: 0;
}

.label {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

/* The checkbox mutes its own label when disabled. The name and its icon are a separate button, so they need the same token. */
.muted .icon,
.muted .label {
	color: var(--checkbox--label--color--disabled);
}

/* A row that users cannot open is not a button, so it keeps the default cursor. */
.static {
	cursor: default;
}

/* A locked row mutes its label element itself. */
.label.muted {
	color: var(--checkbox--label--color--disabled);
}

.lock {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	/* The same box as the ghost button of the warning icon, so the icons line up in one column. */
	flex-shrink: 0;
	width: var(--height--xs);
	height: var(--height--xs);

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
	}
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
</style>

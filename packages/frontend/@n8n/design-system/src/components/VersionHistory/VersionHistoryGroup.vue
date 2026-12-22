<script setup lang="ts">
import { useTemplateRef, watch } from 'vue';

import N8nIcon from '../N8nIcon';
import { N8nListboxItem } from '../N8nListbox';
import N8nText from '../N8nText/Text.vue';
import VersionHistoryRail from './VersionHistoryRail.vue';

defineOptions({ name: 'VersionHistoryGroup' });

const props = defineProps<{
	/** Value for the list row. Unique across versions and groups. */
	id: string;
	label: string;
	expanded: boolean;
	/**
	 * Line from the top of the row content to the chevron.
	 * @default false
	 */
	connectAbove?: boolean;
	/**
	 * Line from the chevron to the bottom of the row content.
	 * @default false
	 */
	connectBelow?: boolean;
}>();

const emit = defineEmits<{
	toggle: [];
}>();

const itemRef = useTemplateRef('item');

// reka-ui ListboxItem redraws only when highlight or selection changes.
// The open state is not one of those, so the option keeps the old aria-expanded and chevron.
// Write both on the existing option. A new option drops the listbox highlight.
function syncExpanded(expanded: boolean) {
	const root = itemRef.value?.$el;
	const option = root instanceof Element ? root : null;
	if (!option) return;

	option.setAttribute('aria-expanded', expanded ? 'true' : 'false');
	for (const icon of option.querySelectorAll('[data-group-chevron]')) {
		if (!(icon instanceof HTMLElement) && !(icon instanceof SVGElement)) continue;
		const open = icon.getAttribute('data-group-chevron') === 'open';
		icon.style.display = open === expanded ? '' : 'none';
	}
}

watch(
	() => props.expanded,
	(expanded) => {
		syncExpanded(expanded);
	},
	{ flush: 'post' },
);

function onSelect(event: Event) {
	event.preventDefault();
	emit('toggle');
}

// The chevron stays at the smallest icon size so the timeline meets a 10px mark.
const iconProps = {
	size: 'xsmall' as const,
};
</script>

<template>
	<N8nListboxItem
		ref="item"
		:value="id"
		:class="$style.group"
		:aria-expanded="expanded"
		data-test-id="version-history-group"
		@select="onSelect"
	>
		<!-- The item stacks slot children. One row keeps the mark and the label on one line. -->
		<span :class="$style.row">
			<VersionHistoryRail mark="icon" :connect-above="connectAbove" :connect-below="connectBelow">
				<span :class="$style.chevron">
					<!-- Both marks stay mounted. The list item does not redraw this slot on toggle. -->
					<N8nIcon
						v-show="!expanded"
						v-bind="iconProps"
						icon="chevron-right"
						data-group-chevron="closed"
					/>
					<N8nIcon
						v-show="expanded"
						v-bind="iconProps"
						icon="chevron-down"
						data-group-chevron="open"
					/>
				</span>
			</VersionHistoryRail>
			<N8nText size="small" color="text-base" :class="$style.label">{{ label }}</N8nText>
		</span>
	</N8nListboxItem>
</template>

<style lang="scss" module>
@use '../../css/mixins/utils';

.row {
	display: flex;
	align-items: center;
	width: 100%;
	box-sizing: border-box;
	margin: 0;
	// Taller than the label so the track can stop short of the chevron.
	// Vertical space sits on the label. Padding on this row shrinks the rail.
	min-height: var(--height--xs);
	// Match the version row inset so the rail lines up.
	padding-inline: var(--version-history--body-pad, var(--spacing--3xs));
	text-align: start;
}

.label {
	min-width: 0;
	padding-block: var(--spacing--2xs);
	@include utils.utils-ellipsis;
}

.chevron {
	display: flex;
	color: var(--text-color--subtler);
}

.group[data-highlighted] .chevron {
	color: var(--color--text--shade-1);
}
</style>

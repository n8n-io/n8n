<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from '@n8n/i18n';
import { N8nButton, N8nInput, N8nText } from '@n8n/design-system';
import { createUrlDraft, type UrlDraft } from '../redirect-uris.utils';

const drafts = defineModel<UrlDraft[]>('drafts', { required: true });

const props = defineProps<{
	label: string;
	placeholder: string;
	addLabel: string;
	/** Validation message shown below the rows. */
	error?: string | null;
	/** The most rows the list can have. The add button is disabled at this count. */
	maxCount?: number;
	/** Prefix of the test ids: `<prefix>-row`, `-input`, `-remove`, `-add` and `-error`. */
	testIdPrefix: string;
}>();

const i18n = useI18n();

const atMaxCount = computed(
	() => props.maxCount !== undefined && drafts.value.length >= props.maxCount,
);

const addUrlRow = ref<HTMLElement | null>(null);

const addUrl = () => {
	if (atMaxCount.value) return;
	drafts.value = [...drafts.value, createUrlDraft()];
};

const updateUrl = (id: number, value: string) => {
	drafts.value = drafts.value.map((draft) => (draft.id === id ? { ...draft, value } : draft));
};

const removeUrl = (id: number) => {
	// The list never goes empty. Clearing the last row keeps its identity, so the
	// input just empties instead of leaving and re-entering.
	if (drafts.value.length === 1) {
		updateUrl(id, '');
		return;
	}
	drafts.value = drafts.value.filter((draft) => draft.id !== id);
};

/** The dialog body that actually scrolls, if this node sits inside one. */
function scrollParent(node: HTMLElement): HTMLElement | null {
	let current = node.parentElement;
	while (current) {
		const { overflowY } = getComputedStyle(current);
		if (overflowY === 'auto' || overflowY === 'scroll') return current;
		current = current.parentElement;
	}
	return null;
}

// The new row grows in after the click. Once that motion ends, bring the add
// button back if the list now runs past the dialog body. Reduced-motion users
// get an instant jump; the row transitions already drop their motion too.
function keepAddButtonInView() {
	const row = addUrlRow.value;
	if (!row) return;
	const scroller = scrollParent(row);
	if (!scroller || scroller.scrollHeight <= scroller.clientHeight) return;
	const rowRect = row.getBoundingClientRect();
	const scrollerRect = scroller.getBoundingClientRect();
	if (rowRect.bottom <= scrollerRect.bottom) return;
	const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches
		? 'auto'
		: 'smooth';
	scroller.scrollTo({ top: scroller.scrollHeight - scroller.clientHeight, behavior });
}
</script>

<template>
	<div :class="$style.editor">
		<N8nText size="small" color="text-dark" bold :class="$style.label">
			{{ label }}
		</N8nText>
		<!-- Rows grow in and shrink out with the settings-surface motion, so adding
		     or removing a URL never snaps the dialog to a new height. -->
		<TransitionGroup
			tag="div"
			:class="$style['url-list']"
			:enter-from-class="$style['slot-collapsed']"
			:enter-active-class="$style['slot-animating']"
			:leave-active-class="$style['slot-animating']"
			:leave-to-class="$style['slot-collapsed']"
			@after-enter="keepAddButtonInView"
		>
			<div
				v-for="draft in drafts"
				:key="draft.id"
				:class="$style.slot"
				:data-test-id="`${testIdPrefix}-row`"
			>
				<div :class="$style['slot-clip']">
					<div :class="$style['url-row']">
						<N8nInput
							:model-value="draft.value"
							type="text"
							:placeholder="placeholder"
							:aria-label="label"
							:data-test-id="`${testIdPrefix}-input`"
							@update:model-value="updateUrl(draft.id, String($event ?? ''))"
						/>
						<N8nButton
							v-if="drafts.length > 1 || draft.value.length > 0"
							variant="ghost"
							size="small"
							icon-only
							icon="x"
							:aria-label="i18n.baseText('generic.delete')"
							:data-test-id="`${testIdPrefix}-remove`"
							@click="removeUrl(draft.id)"
						/>
					</div>
				</div>
			</div>
		</TransitionGroup>
		<Transition
			:enter-from-class="$style['slot-collapsed']"
			:enter-active-class="$style['slot-animating']"
			:leave-active-class="$style['slot-animating']"
			:leave-to-class="$style['slot-collapsed']"
		>
			<div v-if="error" :class="$style.slot">
				<div :class="$style['slot-clip']">
					<N8nText
						size="small"
						color="danger"
						:class="$style.error"
						:data-test-id="`${testIdPrefix}-error`"
					>
						{{ error }}
					</N8nText>
				</div>
			</div>
		</Transition>
		<div ref="addUrlRow">
			<N8nButton
				variant="outline"
				size="small"
				icon="plus"
				:label="addLabel"
				:disabled="atMaxCount"
				:data-test-id="`${testIdPrefix}-add`"
				@click="addUrl"
			/>
		</div>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/motion';

// The settings-surface blur motion, shared with N8nSettingsRow's expand region,
// so the rows and the surrounding sections move as one.
$slot-duration: motion.$blur-motion-duration;
$slot-easing: motion.$blur-motion-easing;

/* No gap between the children: every animated slot carries its own spacing
   inside the animated height (see .url-row / .error), so a row's gap shrinks
   away with the row instead of snapping shut when it unmounts. */
.editor {
	display: flex;
	flex-direction: column;
}

.label {
	margin-block-end: var(--spacing--2xs);
}

.url-list {
	display: flex;
	flex-direction: column;
}

/* A slot animates its real height with the grid 0fr→1fr technique (no
   `height: auto` to interpolate), paired with the opacity fade and subtle blur
   of the settings-surface motion. Identical to N8nSettingsRow's expand region. */
.slot {
	display: grid;
	grid-template-rows: 1fr;
	opacity: 1;
	/* `none`, not `blur(0)`: a non-none filter would keep a stacking context
	 * active on every settled row. `blur(4px) → none` still animates. */
	filter: none;
}

.slot-collapsed {
	grid-template-rows: 0fr;
	opacity: 0;
	filter: blur(4px);
}

.slot-animating {
	transition:
		grid-template-rows $slot-duration $slot-easing,
		opacity $slot-duration $slot-easing,
		filter $slot-duration $slot-easing;
}

/* `min-height: 0` lets the grid track shrink below the content. Clipping only
   applies while a slot animates: at rest the inputs' focus ring must not be cut,
   and while animating the clip box is widened past the ring. */
.slot-clip {
	min-height: 0;
	margin-inline: calc(-1 * var(--spacing--3xs));
	padding-inline: var(--spacing--3xs);
}

.slot-animating .slot-clip {
	overflow: hidden;
}

.url-row {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding-block-end: var(--spacing--2xs);
}

.error {
	display: block;
	padding-block-end: var(--spacing--2xs);
}

@media (prefers-reduced-motion: reduce) {
	/* Drop the blur and the height animation; keep only a simple, quick fade. */
	.slot-collapsed {
		filter: none;
	}

	.slot-animating {
		transition: opacity $slot-duration linear;
	}
}
</style>

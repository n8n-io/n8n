<script setup lang="ts">
/**
 * A read-only "Typically includes" section above the form that connects a provider:
 * the provider's models in the public catalog. It is the picker's own list, read-only,
 * so the columns, the sorting and the features are the same. The provider confirms
 * the list after the user connects it.
 */
import { N8nScrollArea, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import {
	AGENT_MODEL_PROVIDER_DEFINITIONS,
	type AgentModelProvider,
} from '@/features/agents/model-providers';
import type { ModelPickerModel } from './modelPicker.utils';
import ModelPickerList from './ModelPickerList.vue';
import type { ModelPickerMaxima } from './ModelPickerList.vue';
import { getProviderPreview } from './modelPickerPreview';

/**
 * The header and three rows, so the credential form below keeps its first fields on
 * screen. A shorter list takes only the height it needs.
 */
const MAX_HEIGHT = 'calc(var(--spacing--xl) * 3 + var(--spacing--2xs) * 3 + var(--spacing--2xl))';

/** Rows the list draws at first, and adds each time its end scrolls into view, like the picker. */
const PAGE_SIZE = 100;

const props = defineProps<{
	provider: AgentModelProvider;
	/** The whole catalogue. */
	models: ModelPickerModel[];
	/** Largest value of each metric in the catalogue. The bars scale against it, as in the picker. */
	maxima: ModelPickerMaxima;
	/** The catalogue still loads. */
	loading?: boolean;
}>();

const i18n = useI18n();

const preview = computed(() => getProviderPreview(props.models, props.provider));
const rows = computed(() => preview.value.all.map((model) => ({ model })));

/** An empty catalogue means that it did not load, not that the provider has no models. */
const captionKey = computed(() => {
	if (rows.value.length > 0) return 'agents.modelPicker.preview.caption';
	if (props.loading) return 'agents.modelPicker.preview.captionLoading';
	if (props.models.length === 0) return 'agents.modelPicker.preview.captionFailed';
	return 'agents.modelPicker.preview.captionNone';
});

const listLabel = computed(() =>
	i18n.baseText('agents.modelPicker.preview.listLabel', {
		interpolate: { provider: AGENT_MODEL_PROVIDER_DEFINITIONS[props.provider].displayName },
	}),
);
</script>

<template>
	<section :class="$style.preview" data-testid="agent-model-picker-provider-preview">
		<!-- The scroll area's viewport takes focus for the keyboard. The frame around it shows the focus. -->
		<div
			v-if="rows.length > 0"
			:class="$style.frame"
			role="group"
			:aria-label="listLabel"
			data-testid="agent-model-picker-provider-preview-list"
		>
			<N8nScrollArea edge-fade="bottom" :max-height="MAX_HEIGHT" :class="$style.scroller">
				<ModelPickerList
					readonly
					:rows="rows"
					:label="listLabel"
					:model-label="i18n.baseText('agents.modelPicker.preview.heading')"
					:maxima="props.maxima"
					:page-size="PAGE_SIZE"
				/>
			</N8nScrollArea>
		</div>
		<N8nText size="small" color="text-light" :class="$style.caption">
			{{ i18n.baseText(captionKey) }}
		</N8nText>
	</section>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/focus';

/* A subtle line sets the preview apart from the credential form below, like the dividers of the picker. */
.preview {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding-bottom: var(--spacing--sm);
	border-bottom: var(--border-width) var(--border-style) var(--border-color--subtle);
}

/* The fade would hide a focus ring on the viewport itself, so the frame around it draws it. */
.frame {
	border-radius: var(--radius--2xs);

	&:has(:focus-visible) {
		@include focus.focus-ring;
	}
}

/* The rows fade out while the list scrolls on, over the same length as the picker's other lists. */
.scroller {
	--scroll-area--fade-size: calc(var(--spacing--xl) * 3);

	/* The scrollbar starts below the list's sticky header, as in the picker. */
	> [data-orientation='vertical'] {
		margin-top: var(--height--md);
	}

	/* Its thumb looks like the provider column's scrollbar: as wide, as round, in the scrollbar colour. */
	&.scroller > [data-orientation='vertical'] {
		&,
		&:hover {
			width: var(--spacing--3xs);
			padding: 0;
			background: transparent;
		}

		> * {
			border-radius: var(--radius--2xs);
			background-color: var(--color--text--tint-2);

			&:hover,
			&:active {
				background-color: var(--color--text--tint-1);
			}
		}
	}
}

.caption {
	padding: 0 var(--spacing--xs);
}
</style>

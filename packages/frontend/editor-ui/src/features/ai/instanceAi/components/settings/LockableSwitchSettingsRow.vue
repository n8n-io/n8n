<script setup lang="ts">
import { computed, useId } from 'vue';
import {
	N8nExternalLink,
	N8nPreviewBadge,
	N8nSettingsRow,
	N8nSwitch,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

/**
 * A settings row with a switch that something outside the page can lock, such as an env var.
 * A locked switch shows its reason under the description, in a tooltip, and to screen readers.
 */
const props = withDefaults(
	defineProps<{
		title: string;
		description: string;
		enabled: boolean;
		disabled?: boolean;
		maxDescriptionLines?: number;
		/** Why the switch is locked. The switch is editable when unset. */
		lockReason?: string;
		switchTestId?: string;
		reasonTestId?: string;
		/** Shows a Preview badge next to the title. */
		preview?: boolean;
		/** Adds a "Learn more" link after the description. */
		docsUrl?: string;
	}>(),
	{
		disabled: false,
		preview: false,
		docsUrl: undefined,
		maxDescriptionLines: undefined,
		lockReason: undefined,
		switchTestId: undefined,
		reasonTestId: undefined,
	},
);

const emit = defineEmits<{ 'update:enabled': [value: boolean] }>();

const i18n = useI18n();
const reasonId = useId();

// The locked row replaces the row's own description, so it clamps the text the same way.
const descriptionLines = computed(() =>
	props.maxDescriptionLines === undefined
		? undefined
		: Math.min(Math.max(props.maxDescriptionLines, 1), 3),
);
</script>

<template>
	<N8nSettingsRow
		:title="props.title"
		:description="props.description"
		:max-description-lines="props.maxDescriptionLines"
	>
		<template v-if="lockReason || preview || docsUrl" #info>
			<N8nText bold step="sm" color="text-dark">
				{{ title }}
				<N8nPreviewBadge v-if="preview" :class="$style.badge" />
			</N8nText>
			<N8nText
				:class="{ [$style.clamped]: descriptionLines }"
				:style="
					descriptionLines ? { '--lockable-row--description-lines': descriptionLines } : undefined
				"
				step="sm"
				color="text-light"
				data-test-id="lockable-row-description"
			>
				{{ description }}
				<N8nExternalLink
					v-if="docsUrl"
					:class="$style.docsLink"
					inline
					size="xsmall"
					:href="docsUrl"
				>
					{{ i18n.baseText('generic.learnMore') }}
				</N8nExternalLink>
			</N8nText>
			<N8nText
				v-if="lockReason"
				:id="reasonId"
				step="sm"
				color="text-light"
				:data-test-id="reasonTestId"
			>
				{{ lockReason }}
			</N8nText>
		</template>
		<template #action>
			<N8nTooltip :disabled="!lockReason" :content="lockReason">
				<N8nSwitch
					:model-value="enabled"
					:disabled="disabled || !!lockReason"
					:aria-label="title"
					:aria-describedby="lockReason ? reasonId : undefined"
					:data-test-id="switchTestId"
					@update:model-value="emit('update:enabled', $event)"
				/>
			</N8nTooltip>
		</template>
	</N8nSettingsRow>
</template>

<style lang="scss" module>
.badge {
	margin-inline-start: var(--spacing--4xs);
}

// Stays clickable when a dimmed row turns off pointer events.
.docsLink {
	pointer-events: auto;
}

.clamped {
	display: -webkit-box;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: var(--lockable-row--description-lines);
	overflow: hidden;
	overflow-wrap: anywhere;
}
</style>

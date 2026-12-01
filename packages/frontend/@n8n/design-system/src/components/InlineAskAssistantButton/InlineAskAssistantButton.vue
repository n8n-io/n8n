<script setup lang="ts">
import { computed } from 'vue';

import { useI18n } from '../../composables/useI18n';
import N8nIcon from '../N8nIcon';
import AssistantText from '../AskAssistantText/AssistantText.vue';

const { t } = useI18n();

interface Props {
	size?: 'small' | 'medium';
	static?: boolean;
	asked?: boolean;
	/** Overrides the default "n8n AI" label (e.g. "Ask AI Assistant"). */
	label?: string;
}

const props = withDefaults(defineProps<Props>(), {
	size: 'medium',
	static: false,
	asked: false,
});

const emit = defineEmits<{
	click: [];
}>();

const sizes = {
	medium: {
		padding: '0px 12px',
		height: '28px',
	},
	small: {
		padding: '0px 6px',
		height: '18px',
	},
};

const hoverable = computed(() => !props.static && !props.asked);

const onClick = () => {
	if (hoverable.value) {
		emit('click');
	}
};
// todo hoverable class not clean below
</script>

<template>
	<button
		:class="{ [$style.button]: true, [$style.hoverable]: hoverable, [$style.asked]: asked }"
		:style="{ height: sizes[size].height }"
		:disabled="asked"
		:tabindex="static ? '-1' : ''"
		data-test-id="ask-assistant-button"
		@click="onClick"
	>
		<div :style="{ padding: sizes[size].padding }">
			<N8nIcon
				icon="n8n-assistant"
				:size="size === 'small' ? 10 : 12"
				:class="$style.icon"
				:color="asked ? '--text-color--subtler' : undefined"
			/>
			<span v-if="asked">{{ t('inlineAskAssistantButton.asked') }}</span>
			<AssistantText v-else :size="size" :text="label ?? t('askAssistantButton.askAssistant')" />
		</div>
	</button>
</template>

<style lang="scss" module>
.button {
	border-radius: var(--radius);
	position: relative;
	border: 1px solid transparent;
	padding: 0;
	overflow: hidden;

	background:
		var(--assistant--button--color--background--gradient) padding-box,
		var(--assistant--color--highlight-gradient) border-box;

	> div {
		height: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
		line-height: unset;
	}
}

.hoverable {
	&:hover {
		cursor: pointer;
		background:
			var(--assistant--button--color--background--gradient--hover) padding-box,
			var(--assistant--color--highlight-gradient--reverse) border-box;

		> div {
			background: var(--assistant--button--color--background--hover);
		}
	}

	&:active {
		background:
			var(--assistant--button--color--background--gradient--active) padding-box,
			var(--assistant--color--highlight-gradient--reverse) border-box;

		> div {
			background: var(--assistant--button--color--background--active);
		}
	}
}

.asked {
	cursor: not-allowed;
	background: light-dark(var(--color--neutral-200), var(--color--neutral-800));
	color: var(--text-color--subtler);
}

.icon {
	margin-right: var(--spacing--3xs);
}
</style>

<script setup lang="ts">
import { useClipboard } from '@n8n/composables/useClipboard';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';

import { N8nInputLabel } from '@n8n/design-system';
type Props = {
	label?: string;
	hint?: string;
	value?: string;
	copyButtonText?: string;
	toastTitle?: string;
	toastMessage?: string;
	size?: 'medium' | 'large';
	collapse?: boolean;
	redactValue?: boolean;
	disableCopy?: boolean;
	truncate?: 'start' | 'end';
};

const props = withDefaults(defineProps<Props>(), {
	value: '',
	placeholder: '',
	label: '',
	hint: '',
	size: 'medium',
	copyButtonText: useI18n().baseText('generic.copy'),
	toastTitle: useI18n().baseText('generic.copiedToClipboard'),
	disableCopy: false,
	truncate: 'end',
});
const emit = defineEmits<{
	copy: [];
}>();

const clipboard = useClipboard();
const { showMessage } = useToast();

function copy() {
	if (props.disableCopy) return;

	emit('copy');
	void clipboard.copy(props.value ?? '');

	showMessage({
		title: props.toastTitle,
		message: props.toastMessage,
		type: 'success',
	});
}
</script>

<template>
	<div>
		<N8nInputLabel :label="label">
			<div
				:class="{
					[$style.copyText]: true,
					[$style[size]]: true,
					[$style.collapsed]: collapse,
					[$style.truncateStart]: truncate === 'start',
					[$style.noHover]: disableCopy,
					'ph-no-capture': redactValue,
				}"
				data-test-id="copy-input"
				@click="copy"
			>
				<span ref="copyInputValue">{{ value }}</span>
				<div v-if="!disableCopy" :class="$style.copyButton">
					<span>{{ copyButtonText }}</span>
				</div>
			</div>
		</N8nInputLabel>
		<div v-if="hint" :class="$style.hint">{{ hint }}</div>
	</div>
</template>

<style lang="scss" module>
.copyText {
	span {
		font-family: Monaco, Consolas;
		color: var(--text-color--subtle);
		overflow-wrap: break-word;
	}

	padding: var(--spacing--xs);
	background-color: light-dark(var(--color--neutral-50), var(--color--neutral-950));
	border: var(--border);
	border-radius: var(--radius);
	cursor: pointer;
	position: relative;
	font-weight: var(--font-weight--regular);

	&:hover {
		/* stylelint-disable-next-line @n8n/css-var-naming */
		--display-copy-button: flex;
		width: 100%;
	}
}

.noHover {
	cursor: default;
}

.large {
	span {
		font-size: var(--font-size--sm);
		line-height: 1.5;
	}
}

.medium {
	span {
		font-size: var(--font-size--xs);
		line-height: 1;
	}
}

.collapsed {
	white-space: nowrap;
	overflow: hidden;
}

.truncateStart {
	white-space: nowrap;
	overflow: hidden;
	direction: rtl;
	text-align: left;
	text-overflow: ellipsis;

	> span {
		direction: ltr;
		unicode-bidi: isolate;
	}
}

.copyButton {
	/* stylelint-disable-next-line @n8n/css-var-naming */
	display: var(--display-copy-button, none);
	position: absolute;
	top: 0;
	right: 0;
	padding: var(--spacing--xs);
	background-color: light-dark(var(--color--neutral-50), var(--color--neutral-950));
	height: 100%;
	align-items: center;
	border-radius: var(--radius);

	span {
		font-family: unset;
	}
}

.hint {
	margin-top: var(--spacing--2xs);
	font-size: var(--font-size--2xs);
	line-height: var(--line-height--lg);
	font-weight: var(--font-weight--regular);
	word-break: normal;
}
</style>

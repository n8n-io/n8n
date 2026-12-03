<script setup lang="ts">
import { N8nIconButton } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

defineProps<{
	canCopy: boolean;
	copied: boolean;
	sharing: boolean;
	canShare: boolean;
}>();

defineEmits<{ copy: []; save: []; share: [] }>();

const i18n = useI18n();
</script>

<template>
	<div :class="$style.actions" role="toolbar" data-test-id="agent-chat-block-actions">
		<N8nIconButton
			v-if="canCopy"
			:icon="copied ? 'check' : 'copy'"
			variant="ghost"
			size="small"
			:aria-label="i18n.baseText(copied ? 'generic.copiedToClipboard' : 'generic.copy')"
			data-test-id="agent-chat-block-copy"
			@click="$emit('copy')"
		/>
		<N8nIconButton
			icon="download"
			variant="ghost"
			size="small"
			:aria-label="i18n.baseText('generic.save')"
			data-test-id="agent-chat-block-save"
			@click="$emit('save')"
		/>
		<N8nIconButton
			v-if="canShare"
			icon="share"
			variant="ghost"
			size="small"
			:loading="sharing"
			:disabled="sharing"
			:aria-label="i18n.baseText('agents.chat.richBlock.share')"
			data-test-id="agent-chat-block-share"
			@click="$emit('share')"
		/>
	</div>
</template>

<style lang="scss" module>
.actions {
	position: absolute;
	top: var(--spacing--2xs);
	right: var(--spacing--2xs);
	z-index: 1;
	display: flex;
	gap: var(--spacing--5xs);
	padding: var(--spacing--5xs);
	border: var(--border-width) solid var(--border-color);
	border-radius: var(--radius);
	background: var(--color--background--light-2);
	box-shadow: var(--shadow--sm, 0 1px 4px rgb(0 0 0 / 20%));
}
</style>

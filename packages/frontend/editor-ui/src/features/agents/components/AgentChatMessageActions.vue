<script setup lang="ts">
import { computed } from 'vue';
import { N8nChatActions, N8nIconButton, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const props = defineProps<{
	content: string;
	canSendToAssistant?: boolean;
}>();

const emit = defineEmits<{
	sendToAssistant: [];
}>();

defineSlots<{
	/** Extra actions after the default ones, for example the host `message-actions`. */
	'extra-actions'?: () => unknown;
}>();

const i18n = useI18n();
/** A run can end with no response text. The host actions then show without Copy and Read aloud. */
const hasContent = computed(() => props.content.trim().length > 0);
</script>

<template>
	<N8nChatActions
		:content="props.content"
		:show-copy="hasContent"
		:show-read-aloud="hasContent"
		data-test-id="agent-chat-message-actions"
		copy-test-id="agent-chat-message-copy"
		read-aloud-test-id="agent-chat-message-read-aloud"
	>
		<N8nTooltip
			v-if="canSendToAssistant"
			placement="bottom"
			:show-after="300"
			:content="i18n.baseText('agents.builder.preview.sendToAssistant')"
		>
			<N8nIconButton
				variant="ghost"
				icon="square-arrow-out-up-right"
				size="small"
				icon-size="medium"
				data-test-id="agent-chat-message-send-to-assistant"
				:aria-label="i18n.baseText('agents.builder.preview.sendToAssistant')"
				@click="emit('sendToAssistant')"
			/>
		</N8nTooltip>
		<slot name="extra-actions" />
	</N8nChatActions>
</template>

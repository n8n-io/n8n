<script setup lang="ts">
import HintPopover from '@/app/components/HintPopover.vue';
import { N8N_CHAT_HINT_DISMISSED_STORAGE_KEYS } from '../constants';
import { useAgentTelemetry, type N8nChatHint } from '../composables/useAgentTelemetry';

const props = withDefaults(
	defineProps<{
		hint: N8nChatHint;
		/** The caller's condition for the hint; it still never shows again once dismissed. */
		active: boolean;
		title: string;
		body: string;
		agentId?: string;
		side?: 'top' | 'right' | 'bottom' | 'left';
		align?: 'start' | 'center' | 'end';
		sideOffset?: number;
	}>(),
	{ agentId: undefined, side: 'bottom', align: 'start', sideOffset: undefined },
);

const agentTelemetry = useAgentTelemetry();
</script>

<template>
	<HintPopover
		:storage-key="N8N_CHAT_HINT_DISMISSED_STORAGE_KEYS[props.hint]"
		:active="props.active"
		dismiss-on-click-outside
		:title="props.title"
		:body="props.body"
		:test-id="`n8n-chat-hint-${props.hint}`"
		:side="props.side"
		:align="props.align"
		:side-offset="props.sideOffset"
		@viewed="agentTelemetry.trackViewedN8nChatHint({ hint: props.hint, agentId: props.agentId })"
		@dismissed="
			agentTelemetry.trackDismissedN8nChatHint({ hint: props.hint, agentId: props.agentId })
		"
	>
		<slot />
	</HintPopover>
</template>

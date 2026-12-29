<script setup lang="ts">
import { N8nChatToken } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { splitChatTokens } from '@n8n/utils/chat-tokens';
import { computed, inject } from 'vue';

import { AGENT_ATTACHMENT_URL_KEY } from './agentChatInjectionKeys';
import type { ChatMessageAttachment } from '@/features/ai/shared/agentsChat/types';
import { useAttachmentPreviews } from '@/features/ai/shared/composables/useAttachmentPreviews';
import { useChatTokenLogo } from '@/features/ai/shared/composables/useChatTokenLogo';
import { chatResourceTokenIcon } from '@/features/ai/shared/utils/chatResourceTokens';

/** The text of a user message, with each inline token, such as an @-mention, as a chip in place. */
const props = defineProps<{
	text: string;
	attachments?: ChatMessageAttachment[];
	imagesOnly?: boolean;
}>();

const i18n = useI18n();
const attachmentUrl = inject(AGENT_ATTACHMENT_URL_KEY, null);
const images = computed(() =>
	(props.attachments ?? []).filter(({ mimeType }) => mimeType.startsWith('image/')),
);
const { previewUrl } = useAttachmentPreviews(() =>
	images.value.flatMap(({ file }) => (file ? [file] : [])),
);
const thumbnails = computed(() =>
	images.value.map(({ fileId, file }) =>
		fileId && attachmentUrl ? attachmentUrl(fileId) : file && previewUrl(file),
	),
);
const tokenLogo = useChatTokenLogo(() => props.text);
const segments = computed(() => splitChatTokens(props.text, images.value.length, props.imagesOnly));
</script>

<template>
	<span>
		<template v-for="(segment, index) in segments" :key="index">
			<N8nChatToken
				v-if="segment.type === 'token'"
				:label="segment.label"
				:icon="chatResourceTokenIcon(segment.href)"
				:icon-url="tokenLogo(segment.href)"
				data-testid="agent-chat-message-token"
			/>
			<template v-else-if="segment.type === 'image'">
				<N8nChatToken
					v-if="thumbnails[segment.imageNumber - 1]"
					:label="
						i18n.baseText('agents.chat.attachments.image', {
							interpolate: { number: String(segment.imageNumber) },
						})
					"
					:thumbnail="thumbnails[segment.imageNumber - 1]"
					data-testid="agent-chat-message-token"
				/>
				<template v-else>[Image {{ segment.imageNumber }}]</template>
			</template>
			<template v-else>{{ segment.text }}</template>
		</template>
	</span>
</template>

<script setup lang="ts">
import { truncate } from '@n8n/utils/string/truncate';
import { N8nHeading } from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { type ChatModelDto } from '@n8n/api-types';
import { computed } from 'vue';
import { isLlmProviderModel } from '../chat.utils';
import ChatHubAgentAvatar from './ChatHubAgentAvatar.vue';
import ChatHubSuggestedPrompts from './ChatHubSuggestedPrompts.vue';

const props = defineProps<{
	selectedAgent: ChatModelDto | null;
	loading?: boolean;
}>();

const emit = defineEmits<{
	'select-prompt': [prompt: string];
}>();

const i18n = useI18n();

const isAgentModel = computed(
	() => props.selectedAgent && !isLlmProviderModel(props.selectedAgent.model),
);
</script>

<template>
	<div key="greetings" :class="$style.greetings">
		<template v-if="isAgentModel && selectedAgent">
			<div :class="$style.agentCard">
				<template v-if="loading">
					<N8nLoading variant="circle" />
					<N8nLoading :rows="1" variant="p" :class="$style.skeletonName" />
				</template>
				<template v-else>
					<ChatHubAgentAvatar :agent="selectedAgent" size="xl" />
					<N8nHeading tag="h2" size="xlarge" :class="$style.agentName">
						{{ truncate(selectedAgent.name, 40) }}
					</N8nHeading>
				</template>
				<template v-if="loading">
					<N8nLoading
						:rows="3"
						variant="p"
						:shrink-last="false"
						:class="$style.skeletonDescription"
					/>
					<div :class="[$style.suggestions, $style.skeletonPrompts]">
						<N8nLoading :rows="1" variant="p" :class="$style.skeletonChip" />
						<N8nLoading :rows="1" variant="p" :class="$style.skeletonChip" />
					</div>
				</template>
				<template v-else>
					<p v-if="selectedAgent.description" :class="$style.agentDescription">
						{{ selectedAgent.description }}
					</p>
					<ChatHubSuggestedPrompts
						v-if="selectedAgent.suggestedPrompts?.length"
						:class="$style.suggestions"
						:prompts="selectedAgent.suggestedPrompts"
						@select="emit('select-prompt', $event)"
					/>
				</template>
			</div>
		</template>
		<template v-else>
			<div :class="$style.header">
				<template v-if="selectedAgent">
					<N8nHeading tag="h2">{{ i18n.baseText('chatHub.chat.greeting') }}</N8nHeading>
					<ChatHubAgentAvatar :agent="selectedAgent" size="md" :class="$style.inlineIcon" />
					<N8nHeading bold>{{ truncate(selectedAgent.name, 40) }}</N8nHeading>
				</template>
				<template v-else>
					<N8nHeading tag="h2">{{ i18n.baseText('chatHub.chat.greeting.fallback') }}</N8nHeading>
				</template>
			</div>
		</template>
	</div>
</template>

<style lang="scss" module>
.greetings {
	display: flex;
	flex-direction: column;
	align-items: center;
	align-self: center;
}

.agentCard {
	display: flex;
	flex-direction: column;
	align-items: center;
	max-width: 640px;
	text-align: center;
}
.agentName {
	margin-top: var(--spacing--2xs);
	color: var(--color--text--shade-1);
	font-size: 24px;
	font-weight: var(--font-weight--medium);
	line-height: 32px;
}

.agentDescription {
	display: -webkit-box;
	line-clamp: 9;
	-webkit-line-clamp: 8;
	-webkit-box-orient: vertical;
	overflow: hidden;
	color: var(--color--text--tint-1);
	font-size: var(--font-size--sm);
}

.suggestions {
	margin-top: var(--spacing--md);
}

.skeletonName {
	width: 160px;
	margin-top: var(--spacing--2xs);
}

.skeletonDescription {
	width: 300px;
	margin-top: var(--spacing--2xs);
}

.skeletonPrompts {
	display: flex;
	gap: var(--spacing--3xs);
	justify-content: center;
}

.skeletonChip {
	width: 140px;
}

.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.inlineIcon {
	flex-shrink: 0;
	margin-block: -4px;
}
</style>

<script setup lang="ts">
/**
 * A stored session in the side test pane, in place of the test chat. Closing it brings the test
 * chat back as it was. The session shows read-only.
 *
 * The Improve tab opens it from the page of a model. A design demo test has no stored session, so
 * the pane shows its conversation with the message list of the test chat.
 *
 * It looks like the test pane: full height, flush with the page edge, with the same header line.
 */
import { N8nIcon, N8nIconButton, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import AgentSessionTimelinePanel from '@/features/agents/components/AgentSessionTimelinePanel.vue';
import type { ImproveExampleTile } from '@/features/agents/components/improve/AgentImproveModelPage.vue';
import AgentChatMessageList from '@/features/agents/components/AgentChatMessageList.vue';
import type { ChatMessage } from '@/features/ai/shared/agentsChat/types';

const props = defineProps<{
	projectId: string;
	agentId: string;
	threadId?: string;
	title: string;
	agentName?: string;
	/** Design demo only: a card without a stored session. */
	demoTile?: ImproveExampleTile;
}>();

const emit = defineEmits<{ close: [] }>();

const i18n = useI18n();

const conversation = computed(() => props.demoTile?.conversation);

/** The demo test as the two messages of a test chat: the question, then the tool step and reply. */
const messages = computed<ChatMessage[]>(() => {
	const item = conversation.value;
	if (!item || !props.demoTile) return [];
	const id = props.demoTile.id;
	return [
		{ id: `${id}:user`, role: 'user', content: item.question },
		{
			id: `${id}:agent`,
			role: 'assistant',
			content: item.reply,
			status: 'success',
			toolCalls: [{ tool: item.tool, toolCallId: `${id}:tool`, state: 'done' }],
		},
	];
});
</script>

<template>
	<div :class="$style.frame">
		<aside :class="$style.pane" :aria-label="title" data-test-id="agent-run-side-pane">
			<header :class="$style.header">
				<div :class="$style.heading">
					<N8nText tag="h3" step="sm" color="text-dark" :class="$style.title">{{ title }}</N8nText>
					<N8nText step="2xs" color="text-light" :class="$style.readOnly">{{
						i18n.baseText('agentQuality.runPane.readOnly')
					}}</N8nText>
				</div>
				<N8nIconButton
					icon="x"
					variant="ghost"
					size="small"
					:aria-label="i18n.baseText('agentQuality.runPane.close')"
					data-test-id="agent-run-side-pane-close"
					@click="emit('close')"
				/>
			</header>
			<div :class="$style.body">
				<AgentSessionTimelinePanel
					v-if="threadId"
					:key="threadId"
					:project-id="projectId"
					:agent-id="agentId"
					:thread-id="threadId"
					:agent-name="agentName"
				/>
				<div
					v-else-if="conversation"
					:class="$style.demo"
					data-test-id="agent-run-side-pane-demo"
				>
					<N8nText step="2xs" color="text-light" :class="$style.model">{{
						i18n.baseText('agentImprove.testPane.model', {
							interpolate: { model: conversation.model },
						})
					}}</N8nText>
					<AgentChatMessageList :messages="messages" messaging-state="idle" />
					<div
						:class="[$style.verdict, $style[conversation.verdict]]"
						data-test-id="agent-run-side-pane-verdict"
					>
						<N8nIcon
							:icon="conversation.verdict === 'achieved' ? 'circle-check' : 'circle-x'"
							:size="16"
						/>
						<N8nText step="xs" color="text-dark">{{
							i18n.baseText(
								conversation.verdict === 'achieved'
									? 'agentImprove.testPane.reached'
									: 'agentImprove.testPane.missed',
								{ interpolate: { goal: conversation.goal } },
							)
						}}</N8nText>
					</div>
				</div>
			</div>
		</aside>
	</div>
</template>

<style module lang="scss">
// The same frame as the test pane: full height, flush with the page edge, one border on the start.
.frame {
	display: flex;
	height: 100%;
	min-height: 0;
}

.pane {
	display: flex;
	flex-direction: column;
	flex: 1;
	min-width: 0;
	min-height: 0;
	overflow: hidden;
	background-color: var(--background--surface);
	border-left: var(--border);
}

// The header of the test pane: one compact line, no divider.
.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	flex-shrink: 0;
	padding: var(--spacing--2xs) var(--spacing--xs);
}

.heading {
	display: flex;
	align-items: baseline;
	gap: var(--spacing--2xs);
	flex: 1;
	min-width: 0;
}

.readOnly {
	flex: none;
}

.title {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

// The same inner padding as the test pane, so the session does not touch the pane edges.
.body {
	position: relative;
	flex: 1;
	min-height: 0;
	padding-inline: var(--spacing--sm);
	overflow: hidden;
}

.demo {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	height: 100%;
	padding-block: var(--spacing--sm);
	overflow-y: auto;
}

.model {
	align-self: center;
}

// The goal check under the reply, as a quiet line with the verdict icon.
.verdict {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	padding-top: var(--spacing--xs);
	border-top: var(--border);
}

.achieved {
	color: var(--color--success);
}

.not_achieved {
	color: var(--color--danger);
}
</style>

<script setup lang="ts">
/**
 * A stored session in the side test pane, in place of the test chat. Closing it brings the test
 * chat back as it was. The session shows read-only.
 *
 * The Improve tab opens it from the page of a model. A design demo card has no stored session, so
 * the pane shows the card itself.
 *
 * The Quality tab opened it first, so the pane floats: inset from the page edges,
 * with the radius and the shadow of the floating panels. Its content keeps the inner padding of
 * the test pane.
 */
import { N8nIconButton, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import AgentSessionTimelinePanel from '@/features/agents/components/AgentSessionTimelinePanel.vue';
import type { ImproveExampleTile } from '@/features/agents/components/improve/AgentImproveModelPage.vue';
import AgentRunTile from '@/features/agents/components/runs/AgentRunTile.vue';

defineProps<{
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
</script>

<template>
	<div :class="$style.frame">
		<aside :class="$style.pane" :aria-label="title" data-test-id="agent-run-side-pane">
			<header :class="$style.header">
				<div :class="$style.heading">
					<N8nText tag="h3" step="sm" :bold="true" :class="$style.title">{{ title }}</N8nText>
					<N8nText step="2xs" color="text-light">{{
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
				<div v-else-if="demoTile" :class="$style.demo" data-test-id="agent-run-side-pane-demo">
					<AgentRunTile
						:title="demoTile.title"
						:phase="demoTile.phase"
						:lines="demoTile.lines"
						:started-at="demoTile.startedAt"
						layout="stack"
						plain
					/>
				</div>
			</div>
		</aside>
	</div>
</template>

<style module lang="scss">
// The space around the floating pane: top, end and bottom. Its start edge holds the resize handle.
.frame {
	display: flex;
	height: 100%;
	min-height: 0;
	padding-block: var(--spacing--xs);
	padding-inline-end: var(--spacing--xs);
}

.pane {
	display: flex;
	flex-direction: column;
	flex: 1;
	min-width: 0;
	min-height: 0;
	overflow: hidden;
	background: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius--lg);
	box-shadow: var(--shadow--md);
}

.header {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--xs);
	padding: var(--spacing--sm) var(--spacing--sm) var(--spacing--xs);
	border-bottom: var(--border);
}

.heading {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	flex: 1;
	min-width: 0;
}

.title {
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
	height: 100%;
	padding-block: var(--spacing--sm);
	overflow-y: auto;
}
</style>

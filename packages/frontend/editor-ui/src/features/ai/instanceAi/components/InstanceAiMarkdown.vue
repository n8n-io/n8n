<script lang="ts" setup>
import ChatMarkdown from '@/features/ai/shared/components/ChatMarkdown/ChatMarkdown.vue';
import { GEN_UI_SEND_MESSAGE_KEY } from '@/features/ai/shared/genUi/genUiCatalog';
import type { AgentTestTarget } from '@/features/agents/utils/agentTestUrl';
import { inject, provide } from 'vue';
import { useThread } from '../instanceAi.store';
import { useArtifactLinks } from '../artifactLinks';
import { INSTANCE_AI_PREFILL_TYPE_FALLBACK } from '../prefills';

const props = defineProps<{
	content: string;
	agentPreviewTarget?: AgentTestTarget;
	/**
	 * True while the source text is still streaming in. While streaming we skip
	 * the resource-name decoration — O(content × resources), re-run on every
	 * token — and apply it once the block settles. Markdown formatting still
	 * renders live, and the post-render DOM link walk keeps running so links
	 * the AI writes directly (e.g. `[name](/workflow/abc)`) stay safe to click
	 * mid-stream (target="_blank" instead of same-tab SPA navigation).
	 */
	streaming?: boolean;
}>();
const thread = useThread();
const artifactLinks = useArtifactLinks();

provide(GEN_UI_SEND_MESSAGE_KEY, (text: string) => {
	if (thread.isStreaming || thread.isSendingMessage) return;
	void thread.sendMessage(text, {
		authorship: { kind: 'prefill', prefillType: INSTANCE_AI_PREFILL_TYPE_FALLBACK },
	});
});
const openWorkflowPreview = inject<((id: string) => boolean) | undefined>(
	'openWorkflowPreview',
	undefined,
);
const openDataTablePreview = inject<((id: string, projectId: string) => boolean) | undefined>(
	'openDataTablePreview',
	undefined,
);
const openAgentPreview = inject<((id: string, projectId: string) => boolean) | undefined>(
	'openAgentPreview',
	undefined,
);
const openAgentChatPreview = inject<((id: string, projectId: string) => boolean) | undefined>(
	'openAgentChatPreview',
	undefined,
);
const openSkillPreview = inject<((id: string) => boolean) | undefined>(
	'openSkillPreview',
	undefined,
);
const openAppPreview = inject<((id: string) => boolean) | undefined>('openAppPreview', undefined);
const openMcpServerPreview = inject<((id: string, projectId?: string) => boolean) | undefined>(
	'openMcpServerPreview',
	undefined,
);
</script>
<template>
	<ChatMarkdown
		:content="props.content"
		:streaming="props.streaming"
		:resources="[...thread.resourceNameIndex.values()]"
		:linkable-resources="[...thread.linkableResourceNameIndex.values()]"
		:agent-preview-target="props.agentPreviewTarget"
		:open-workflow-preview="openWorkflowPreview"
		:open-data-table-preview="openDataTablePreview"
		:open-agent-preview="openAgentPreview"
		:open-agent-chat-preview="openAgentChatPreview"
		:open-skill-preview="openSkillPreview"
		:open-app-preview="openAppPreview"
		:open-mcp-server-preview="openMcpServerPreview"
		:artifact-links="artifactLinks"
		:options="{ math: true, footnotes: 'pill' }"
		:filter-internal-blocks="true"
	/>
</template>

<script setup lang="ts">
import type { useArtifactLinks } from '@/features/ai/instanceAi/artifactLinks';
import { N8nCodeBlock, N8nMarkdown } from '@n8n/design-system';
import ChatResourceLink from './ChatResourceLink.vue';
import ChatRestrictedTypeMarker from './ChatRestrictedTypeMarker.vue';
import { computed } from 'vue';
import type { PluginSimple } from 'markdown-it';
import {
	decorateResourceNames,
	decorateRestrictedTypeMentions,
	parseRestrictedTypeHref,
	type ChatResource,
	type ChatRestrictedType,
} from './ChatMarkdown.utils';
import type { AgentTestTarget } from '@/features/agents/utils/agentTestUrl';
import { useChatMarkdownOptions, type ChatMarkdownOptions } from './useChatMarkdownOptions';

const props = withDefaults(
	defineProps<{
		content: string;
		options?: ChatMarkdownOptions;
		singlePre?: boolean;
		plugins?: PluginSimple[];
		streaming?: boolean;
		filterInternalBlocks?: boolean;
		resources?: readonly ChatResource[];
		linkableResources?: readonly ChatResource[];
		/** The types that a policy blocks. A mention of one gets the restriction marker. */
		restrictedTypes?: readonly ChatRestrictedType[];
		/** Set it to `false` where a plugin turns off the links of bare domains, such as `example.org`. */
		domainLinks?: boolean;
		agentPreviewTarget?: AgentTestTarget;
		openWorkflowPreview?: (id: string) => boolean;
		openDataTablePreview?: (id: string, projectId: string) => boolean;
		openAgentPreview?: (id: string, projectId: string) => boolean;
		openAgentChatPreview?: (id: string, projectId: string) => boolean;
		openSkillPreview?: (id: string) => boolean;
		openAppPreview?: (id: string) => boolean;
		openMcpServerPreview?: (id: string, projectId?: string) => boolean;
		artifactLinks?: Pick<
			ReturnType<typeof useArtifactLinks>,
			'artifactHref' | 'routerPathHref' | 'toRouterPath'
		>;
	}>(),
	{ options: () => ({}), singlePre: false, domainLinks: true },
);
const processedContent = computed(() => {
	const content = props.filterInternalBlocks
		? props.content
				.replace(
					/<(planning-blueprint|planned-task-follow-up|background-task-completed|running-tasks)\b[^>]*>[\s\S]*?<\/\1>/g,
					'',
				)
				.trim()
		: props.content;
	if (props.streaming) return content;
	const marked = decorateRestrictedTypeMentions(content, props.restrictedTypes ?? []);
	return decorateResourceNames(marked, props.linkableResources ?? [], {
		domainLinks: props.domainLinks,
	});
});
const markdown = useChatMarkdownOptions(() => props.options);
</script>

<template>
	<N8nMarkdown
		:content="processedContent"
		class="n8n-markdown"
		:class="{ 'n8n-markdown--single-pre': props.singlePre }"
		:options="markdown.options"
		:plugins="[...markdown.plugins.value, ...(props.plugins ?? [])]"
	>
		<template #link="link">
			<ChatRestrictedTypeMarker
				v-if="parseRestrictedTypeHref(link.href) !== undefined"
				:label="link.label"
				:href="link.href"
				:restricted-types="props.restrictedTypes ?? []"
			/>
			<ChatResourceLink
				v-else
				v-bind="link"
				:resources="props.resources"
				:agent-preview-target="props.agentPreviewTarget"
				:open-workflow-preview="props.openWorkflowPreview"
				:open-data-table-preview="props.openDataTablePreview"
				:open-agent-preview="props.openAgentPreview"
				:open-agent-chat-preview="props.openAgentChatPreview"
				:open-skill-preview="props.openSkillPreview"
				:open-app-preview="props.openAppPreview"
				:open-mcp-server-preview="props.openMcpServerPreview"
				:artifact-links="props.artifactLinks"
			/>
		</template>
		<template #code-block="{ code, language }">
			<N8nCodeBlock :code="code" :language="language || 'auto'" />
		</template>
	</N8nMarkdown>
</template>

<style lang="scss">
@use '@n8n/design-system/css/markdown.scss';
</style>

<style scoped>
.n8n-markdown :deep(.n8n-markdown-footnote-block) {
	display: none;
}
</style>

<script setup lang="ts">
import ChatMarkdown from '@/features/ai/shared/components/ChatMarkdown/ChatMarkdown.vue';
import { AGENT_PREVIEW_BUILD_HREF, AGENT_PREVIEW_EDIT_HREF } from '@n8n/api-types';
import type { PluginSimple } from 'markdown-it';
import { computed, inject } from 'vue';
import { useRouter } from 'vue-router';
import { AGENT_BUILDER_STANDALONE_KEY } from './agentBuilderInjectionKeys';
import {
	AGENT_CHAT_MARKDOWN_HOST_KEY,
	AGENT_CHAT_RICH_REPLIES_KEY,
} from './agentChatInjectionKeys';
import AgentChatRichBlock from './AgentChatRichBlock.vue';
import { openFenceCode } from '../utils/agentRichBlock';
import { resolveAgentTestLink } from '../utils/agentTestUrl';

const props = defineProps<{
	source: string;
	canOpenBuild?: boolean;
}>();
const emit = defineEmits<{ 'open-build': [edit: boolean] }>();

const buildLinks: PluginSimple = (parser) => {
	parser.core.ruler.after('inline', 'agent-build-links', (state) => {
		for (const block of state.tokens) {
			let hideLink = false;
			for (const token of block.children ?? []) {
				if (token.type === 'link_open') {
					const href = token.attrGet('href');
					hideLink =
						!props.canOpenBuild &&
						(href === AGENT_PREVIEW_BUILD_HREF || href === AGENT_PREVIEW_EDIT_HREF);
					token.hidden = hideLink;
				} else if (token.type === 'link_close') {
					token.hidden = hideLink;
					hideLink = false;
				}
			}
		}
	});
};

const standaloneBuilder = inject(AGENT_BUILDER_STANDALONE_KEY, false);
const router = useRouter();
const openAgentChatPreview = inject<((agentId: string, projectId: string) => boolean) | undefined>(
	'openAgentChatPreview',
	undefined,
);
// A host such as the Assistant opens the resources of a reply in its own preview.
const markdownHost = inject(AGENT_CHAT_MARKDOWN_HOST_KEY, undefined);
const richReplies = inject(
	AGENT_CHAT_RICH_REPLIES_KEY,
	computed(() => false),
);
const streamingFence = computed(() => openFenceCode(props.source)?.trimEnd());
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
const openSkillPreview = inject<((id: string) => boolean) | undefined>(
	'openSkillPreview',
	undefined,
);
const openAppPreview = inject<((id: string) => boolean) | undefined>('openAppPreview', undefined);
const openMcpServerPreview = inject<((id: string, projectId?: string) => boolean) | undefined>(
	'openMcpServerPreview',
	undefined,
);

function handleLinkClick(event: MouseEvent) {
	if (!(event.target instanceof Element)) return;

	const link = event.target.closest('a');
	if (!link) return;
	const href = link.getAttribute('href');
	if (!href) return;
	if (
		standaloneBuilder &&
		(href === AGENT_PREVIEW_BUILD_HREF || href === AGENT_PREVIEW_EDIT_HREF)
	) {
		event.preventDefault();
		if (props.canOpenBuild) emit('open-build', href === AGENT_PREVIEW_EDIT_HREF);
		return;
	}
	const previewTarget = resolveAgentTestLink(href);
	if (!previewTarget) return;
	link.setAttribute('href', previewTarget.href);
	if (standaloneBuilder && (event.metaKey || event.ctrlKey)) return;

	if (openAgentChatPreview) {
		event.preventDefault();
		openAgentChatPreview(previewTarget.agentId, previewTarget.projectId);
		return;
	}

	if (event.metaKey || event.ctrlKey) return;
	event.preventDefault();
	void router.push(previewTarget.href);
}
</script>

<template>
	<ChatMarkdown
		:content="source"
		:plugins="standaloneBuilder ? [buildLinks] : []"
		:resources="markdownHost?.resources()"
		:linkable-resources="markdownHost?.linkableResources()"
		:artifact-links="markdownHost?.artifactLinks"
		:open-workflow-preview="openWorkflowPreview"
		:open-data-table-preview="openDataTablePreview"
		:open-agent-preview="openAgentPreview"
		:open-skill-preview="openSkillPreview"
		:open-app-preview="openAppPreview"
		:open-mcp-server-preview="openMcpServerPreview"
		@click="handleLinkClick"
	>
		<template v-if="richReplies" #code-block="{ code, language }">
			<AgentChatRichBlock
				:code="code"
				:language="language"
				:streaming="streamingFence !== undefined && code.trimEnd() === streamingFence"
			/>
		</template>
	</ChatMarkdown>
</template>

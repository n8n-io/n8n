<script setup lang="ts">
import { computed } from 'vue';
import { I18nT } from 'vue-i18n';
import type { AgentJsonConfig } from '@n8n/api-types';
import { nodeNameToToolName } from 'n8n-workflow';
import NodeIcon from '@/app/components/NodeIcon.vue';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { N8nApprovalCard, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useApprovalCardLabels } from '@/app/composables/useApprovalCardLabels';
import type { ApprovalInput, ApprovalResume } from '@/features/ai/shared/agentsChat/types';
import ApprovalAskReason from './ApprovalAskReason.vue';

const props = withDefaults(
	defineProps<{
		input: ApprovalInput;
		taskTitle?: string;
		agentName?: string;
		tools?: AgentJsonConfig['tools'];
		disabled?: boolean;
		autoFocus?: boolean;
		/** Show number shortcuts and enable their key events. */
		useKeyShortcuts?: boolean;
	}>(),
	{ autoFocus: true, useKeyShortcuts: true },
);

const emit = defineEmits<{
	submit: [resumeData: ApprovalResume];
}>();

const i18n = useI18n();
const defaultApprovalLabels = useApprovalCardLabels();

const toolLabel = computed(() => props.input.displayName ?? props.input.toolName);
const agentLabel = computed(
	() => props.agentName?.trim() || i18n.baseText('agentSessions.timeline.agent'),
);

/** Set when the card asks to open a site in the cloud browser. */
const browserHostname = computed(() =>
	props.input.cloudBrowser?.kind === 'cloud-browser-hostname'
		? props.input.cloudBrowser.hostname
		: undefined,
);

/** A hostname card asks only about the site, so it shows no tool args. */
const approvalArgs = computed(() => (browserHostname.value ? undefined : props.input.args));

const approvalTitle = computed(() => {
	const hostname = browserHostname.value;
	if (!hostname) {
		return i18n.baseText('agents.chat.approval.description', {
			interpolate: { toolName: toolLabel.value },
		});
	}
	const agentName = agentLabel.value;
	return props.taskTitle
		? i18n.baseText('agents.chat.approval.openHostnameForTask', {
				interpolate: { agentName, hostname, task: props.taskTitle },
			})
		: i18n.baseText('agents.chat.approval.openHostname', {
				interpolate: { agentName, hostname },
			});
});

const approvalLabels = computed(() => {
	const hostname = browserHostname.value;
	if (!hostname) return defaultApprovalLabels.value;
	return {
		...defaultApprovalLabels.value,
		alwaysAllow: i18n.baseText('agents.chat.approval.allowHostname', {
			interpolate: { hostname },
		}),
	};
});

const nodeType = computed(() => {
	const tool = props.tools?.find(
		(tool) => tool.type === 'node' && nodeNameToToolName(tool.name) === props.input.toolName,
	);
	if (tool?.type !== 'node') return null;
	const nodeTypesStore = useNodeTypesStore();
	return (
		nodeTypesStore.getNodeType(tool.node.nodeType, tool.node.nodeTypeVersion) ??
		nodeTypesStore.communityNodeType(tool.node.nodeType)?.nodeDescription ??
		null
	);
});

function submit(key: string) {
	if (props.disabled) return;
	if (key === 'always-allow') {
		emit('submit', { approved: true, scope: 'session' });
		return;
	}
	if (key === 'allow-once' || key === 'deny') {
		emit('submit', { approved: key === 'allow-once' });
	}
}
</script>

<template>
	<N8nApprovalCard
		:title="approvalTitle"
		:labels="approvalLabels"
		:description="input.description"
		:args="approvalArgs"
		:supports-session-approval="input.supportsSessionApproval"
		:disabled="disabled"
		:auto-focus="autoFocus"
		:use-key-shortcuts="useKeyShortcuts"
		data-testid="agent-approval-card"
		@select="submit"
	>
		<template #title>
			<N8nText v-if="browserHostname" step="sm" :class="$style.browserTitle">
				{{ approvalTitle }}
			</N8nText>
			<template v-else>
				<N8nText
					v-if="taskTitle"
					bold
					step="sm"
					:class="$style.taskTitle"
					data-testid="agent-approval-task-title"
				>
					{{
						i18n.baseText('agents.chat.backgroundTasks.approvalFor', {
							interpolate: { title: taskTitle },
						})
					}}
				</N8nText>
				<N8nText step="sm">
					<I18nT keypath="agents.chat.approval.agentDescription" scope="global">
						<template #agentName>{{ agentLabel }}</template>
						<template #toolName>
							<span :class="$style.nameBadge">
								<NodeIcon
									v-if="nodeType"
									:node-type="nodeType"
									:class="$style.toolIcon"
									aria-hidden="true"
								/>
								<N8nIcon v-else icon="wrench" :class="$style.toolIcon" aria-hidden="true" />
								<span>{{ toolLabel }}</span>
							</span>
						</template>
					</I18nT>
				</N8nText>
			</template>
		</template>
		<template v-if="input.askReason" #description>
			<ApprovalAskReason :reason="input.askReason" :description="input.description" />
		</template>
	</N8nApprovalCard>
</template>

<style module lang="scss">
.browserTitle {
	overflow-wrap: anywhere;
}

.taskTitle {
	display: block;
	margin-block-end: var(--spacing--3xs);
	overflow-wrap: anywhere;
}

.nameBadge {
	display: inline-flex;
	align-items: baseline;
	color: var(--text-color);
	gap: var(--spacing--3xs);
	padding-inline: var(--spacing--4xs);
	font-weight: var(--font-weight--medium);
}

.toolIcon {
	--node--icon--size: var(--height--3xs);

	align-self: center;
}
</style>

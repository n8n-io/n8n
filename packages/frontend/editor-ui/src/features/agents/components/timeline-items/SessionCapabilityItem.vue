<script lang="ts" setup>
import NodeIcon from '@/app/components/NodeIcon.vue';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { formatTimelineTime } from '../../utils/timeline-time';
import {
	N8nAiActivityStepButton,
	N8nAiActivityStepChevron,
	N8nAiActivityStepResultSection,
	N8nAnimatedCollapsibleContent,
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nSpinner,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { truncate } from '@n8n/utils/string/truncate';
import { useNow } from '@vueuse/core';
import { jsonParse } from 'n8n-workflow';
import { CollapsibleRoot, CollapsibleTrigger } from 'reka-ui';
import { computed, watch } from 'vue';
import { useRouter } from 'vue-router';
import ToolDataBlock from '@/features/ai/shared/components/ToolDataBlock/ToolDataBlock.vue';
import { formatToolData } from '@/features/ai/shared/components/ToolDataBlock/toolData.utils';
import { useTimelineItemExpansion } from '../../composables/useTimelineItemExpansion';
import type { TimelineItem } from '../../session-timeline.types';
import {
	isErroredToolCallTimelineItem,
	timelineItemErrorMessage,
	timelineItemGuardrailStop,
} from '../../session-timeline.utils';
import { getToolOutputAttachments } from '../../utils/tool-output-files';
import { formatToolNameForDisplay, resolveToolNameForDisplay } from '../../utils/toolDisplayName';
import AgentChatGuardrailStopCallout from '../AgentChatGuardrailStopCallout.vue';
import AgentChatMessageAttachments from '../AgentChatMessageAttachments.vue';
import SessionTimelinePill from '../SessionTimelinePill.vue';
import SessionFixWithAssistantButton from './SessionFixWithAssistantButton.vue';

const props = defineProps<{
	item: TimelineItem;
	selected: boolean;
	searchQuery?: string;
	/** Scope for the download URLs of output files. */
	projectId?: string;
	agentId?: string;
	threadId?: string;
	pendingWakeupIds?: ReadonlySet<string>;
}>();

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();
const router = useRouter();

const fullExecutionHref = computed(() => {
	const item = props.item;
	if (item.kind !== 'workflow' || !item.workflowId || !item.workflowExecutionId) return '';
	return router.resolve({
		name: VIEWS.EXECUTION_PREVIEW,
		params: {
			workflowId: item.workflowId,
			executionId: item.workflowExecutionId,
		},
	}).href;
});

const nodeType = computed(() => {
	if (props.item.kind !== 'node' || !props.item.nodeType) return null;
	return nodeTypesStore.getNodeType(props.item.nodeType, props.item.nodeTypeVersion) ?? null;
});

const hasWakeupTool = computed(() => props.item.toolName === 'wakeup_timers');
const {
	now,
	pause: pauseNow,
	resume: resumeNow,
} = useNow({
	interval: 15_000,
	controls: true,
});
watch(
	hasWakeupTool,
	(active) => {
		if (active) resumeNow();
		else pauseNow();
	},
	{ immediate: true },
);

const label = computed((): string => {
	if (props.item.kind === 'skill') {
		return (
			props.item.skillName ??
			resolveToolNameForDisplay(
				props.item.toolName,
				i18n,
				props.item.toolOutput,
				now.value,
				props.pendingWakeupIds,
			)
		);
	}
	if (props.item.kind === 'workflow') {
		return props.item.workflowName ?? formatToolNameForDisplay(props.item.toolName);
	}
	if (props.item.kind === 'node') {
		return props.item.nodeDisplayName ?? formatToolNameForDisplay(props.item.toolName);
	}
	return resolveToolNameForDisplay(
		props.item.toolName,
		i18n,
		props.item.toolOutput,
		now.value,
		props.pendingWakeupIds,
	);
});

const isRunning = computed(() => props.item.activityStatus === 'running');

const isPendingWakeupTool = computed(() => {
	if (props.item.kind !== 'tool' || props.item.toolName !== 'wakeup_timers') return false;
	const output = props.item.toolOutput;
	if (!output || typeof output !== 'object') return false;
	const record = output as Record<string, unknown>;
	if (record.status !== 'scheduled' || typeof record.wakeAt !== 'string') return false;
	if (typeof record.timerId !== 'string' || !props.pendingWakeupIds?.has(record.timerId)) {
		return false;
	}
	const wakeMs = Date.parse(record.wakeAt);
	return !Number.isNaN(wakeMs) && wakeMs > now.value.getTime();
});

const isInterrupted = computed(() => props.item.activityStatus === 'interrupted');

const canExpand = computed(() => !isRunning.value && !isInterrupted.value);

const guardrailStop = computed(() => timelineItemGuardrailStop(props.item));

const error = computed((): string | undefined => {
	if (
		props.item.activityStatus === 'waiting' ||
		isRunning.value ||
		isInterrupted.value ||
		guardrailStop.value
	) {
		return undefined;
	}
	if (props.item.activityStatus !== 'failed' && !isErroredToolCallTimelineItem(props.item)) {
		return undefined;
	}
	return timelineItemErrorMessage(props.item) || i18n.baseText('agentSessions.timeline.toolError');
});

const errorTooltip = computed(() => (error.value ? truncate(error.value, 160) : ''));

const time = computed(() => formatTimelineTime(props.item.timestamp));

const outputFiles = computed(() => {
	const output = props.item.toolOutput;
	return getToolOutputAttachments(
		typeof output === 'string' ? jsonParse(output, { fallbackValue: output }) : output,
	);
});

const searchableText = computed((): string => {
	return [
		label.value,
		props.item.toolInput !== undefined ? formatToolData(props.item.toolInput).text : '',
		props.item.toolOutput !== undefined ? formatToolData(props.item.toolOutput).text : '',
	].join('\n');
});

const { isOpen } = useTimelineItemExpansion({
	searchQuery: () => props.searchQuery,
	canExpand,
	searchableText,
});
</script>

<template>
	<div
		data-test-id="session-capability-item"
		:data-status="item.activityStatus"
		:class="[$style.step, { [$style.failed]: error, [$style.interrupted]: isInterrupted }]"
	>
		<CollapsibleRoot
			:open="canExpand && isOpen"
			:disabled="!canExpand"
			@update:open="isOpen = canExpand && $event"
		>
			<div :class="$style.header">
				<CollapsibleTrigger as-child>
					<N8nAiActivityStepButton
						:class="$style.activityButton"
						size="small"
						:loading="isRunning"
						:interactive="canExpand"
						:tabindex="canExpand ? undefined : -1"
						:aria-disabled="!canExpand || undefined"
					>
						<template #prefix>
							<span :class="$style.iconContainer">
								<span role="status"></span>
								<N8nSpinner v-if="isRunning || isPendingWakeupTool" type="grid" size="medium" />
								<N8nIcon
									v-else-if="isInterrupted"
									icon="circle-x"
									size="medium"
									:class="$style.interruptedIcon"
								/>
								<N8nIcon
									v-else-if="guardrailStop"
									icon="crosshair"
									size="medium"
									:class="$style.guardrailIcon"
									data-test-id="timeline-guardrail-icon"
								/>
								<N8nTooltip v-else-if="error" placement="top">
									<template #content>{{ errorTooltip }}</template>
									<N8nIcon icon="circle-alert" color="danger" size="medium" />
								</N8nTooltip>
								<NodeIcon v-else-if="nodeType" :node-type="nodeType" :size="20" />
								<SessionTimelinePill
									v-else
									:kind="item.kind"
									:tool-name="item.toolName"
									:label="label"
								/>
							</span>
						</template>
						{{ label }}
						<template v-if="canExpand" #suffix>
							<N8nAiActivityStepChevron :open="isOpen" />
						</template>
					</N8nAiActivityStepButton>
				</CollapsibleTrigger>
				<N8nText step="xs" color="text-light" bold>{{ time }}</N8nText>
			</div>
			<N8nAnimatedCollapsibleContent v-if="canExpand">
				<div :class="$style.content">
					<N8nAiActivityStepResultSection
						v-if="item.toolInput !== undefined"
						:class="$style.toolSection"
					>
						<N8nText step="xs" color="text-light" bold :class="$style.toolTitle">
							{{ i18n.baseText('agentSessions.timeline.input') }}
						</N8nText>
						<ToolDataBlock data-test-id="timeline-tool-input" :value="item.toolInput" />
					</N8nAiActivityStepResultSection>
					<N8nAiActivityStepResultSection v-if="guardrailStop" :class="$style.toolSection">
						<AgentChatGuardrailStopCallout :stop="guardrailStop" :class="$style.errorCallout" />
					</N8nAiActivityStepResultSection>
					<N8nAiActivityStepResultSection v-if="error" :class="$style.toolSection">
						<N8nCallout theme="danger" :class="$style.errorCallout">
							{{ error }}
						</N8nCallout>
						<SessionFixWithAssistantButton
							:class="$style.fixButton"
							data-test-id="timeline-capability-error-fix"
							data-attr="timeline-capability-error-fix"
						/>
					</N8nAiActivityStepResultSection>
					<N8nAiActivityStepResultSection
						v-if="item.toolOutput !== undefined && !error"
						:class="$style.toolSection"
					>
						<N8nText step="xs" color="text-light" bold :class="$style.toolTitle">
							{{ i18n.baseText('agentSessions.timeline.output') }}
						</N8nText>
						<ToolDataBlock data-test-id="timeline-tool-output" :value="item.toolOutput" />
					</N8nAiActivityStepResultSection>
					<N8nAiActivityStepResultSection v-if="fullExecutionHref" :class="$style.toolSection">
						<div :class="$style.executionButton">
							<N8nButton
								variant="outline"
								size="small"
								:label="i18n.baseText('agentSessions.workflowLog.openFull')"
								:href="fullExecutionHref"
								target="_blank"
								rel="noopener noreferrer"
								data-test-id="open-full-execution"
							/>
						</div>
					</N8nAiActivityStepResultSection>
				</div>
			</N8nAnimatedCollapsibleContent>
		</CollapsibleRoot>
		<AgentChatMessageAttachments
			v-if="outputFiles.length > 0 && projectId && agentId"
			:class="$style.outputFiles"
			:attachments="outputFiles"
			:project-id="projectId"
			:agent-id="agentId"
			:thread-id="threadId"
			data-test-id="timeline-tool-output-files"
		/>
	</div>
</template>

<style module lang="scss">
.step .activityButton {
	--n8n-ai-activity-step--padding: var(--spacing--2xs);
	--button--color--background-hover: var(--background--hover);
	--button--color--background-active: var(--background--active);
}

.step {
	margin-inline: var(--spacing--2xs);

	--n8n-ai-activity-step--color: var(--text-color--subtle);
}

.failed {
	--n8n-ai-activity-step--color: var(--color--text--danger);
}

.interrupted {
	--n8n-ai-activity-step--color: var(--text-color--disabled);

	button:hover {
		color: var(--text-color--disabled);
	}
}

.guardrailIcon {
	color: var(--icon-color--info);
}

.interruptedIcon {
	color: var(--icon-color--subtle);
}

.iconContainer {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: var(--height--2xs);
	height: var(--height--2xs);
	flex-shrink: 0;
	border-radius: var(--radius);
}

.header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
	padding-inline-end: var(--spacing--2xs);
	text-align: right;
	font-variant-numeric: tabular-nums;

	> button:disabled {
		pointer-events: none;
	}
}

.outputFiles {
	margin: var(--spacing--4xs) 0 var(--spacing--2xs);
}

.content {
	display: flex;
	flex-direction: column;
}

.toolTitle {
	margin-top: var(--spacing--xs);
}

.toolSection {
	background-color: transparent;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	border: 0;
	padding-inline: var(--spacing--md);
	margin-block: 0;
	border-left: var(--border);
	border-radius: 0;

	/** Vertically aligns the rail with center of icon **/
	transform: translateX(calc(var(--spacing--sm) + 2px));
}

.executionButton {
	padding-top: var(--spacing--xs);
}

.errorCallout {
	margin-top: var(--spacing--xs);
	overflow-wrap: anywhere;
	word-break: break-word;
}

.fixButton {
	align-self: flex-start;
}
</style>

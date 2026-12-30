<script setup lang="ts">
import type { AgentConfigValidationIssue } from '@n8n/api-types';
import { computed, useId, watch } from 'vue';
import { N8nActionDropdown, N8nButton, N8nIconButton } from '@n8n/design-system';
import type { ActionDropdownItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useKeybindings } from '@/app/composables/useKeybindings';
import { useAgentPermissions } from '../composables/useAgentPermissions';
import { useAgentPublish } from '../composables/useAgentPublish';
import type { AgentResource } from '../types';
import { hasBlockingIssues } from '../utils/validationIssues';
import { hasAgentUnpublishedChanges } from '../utils/agentPublication';
import AgentValidationTooltip from './AgentValidationTooltip.vue';

const props = withDefaults(
	defineProps<{
		agent: AgentResource | null;
		projectId: string;
		agentId: string;
		isSaving?: boolean;
		isUnsaved?: boolean;
		showPublishTimeline?: boolean;
		beforeRevertToPublished?: () => Promise<void> | void;
		/**
		 * Static, authoritative readiness result. `null` means unknown/stale
		 * (e.g. still loading, or invalidated by a local edit) and is treated as
		 * not publishable. Defaults to `'valid'` for callers that don't opt into
		 * validation gating.
		 */
		configValidationStatus?: 'valid' | 'invalid' | null;
		configValidationIssues?: AgentConfigValidationIssue[];
		/** The agent is over its knowledge storage limit, so publishing is blocked. */
		isOverStorageLimit?: boolean;
		/**
		 * Runs immediately before the publish request: flushes pending edits and
		 * refreshes the readiness result. Returning `false` aborts the publish —
		 * the backend re-validates independently regardless.
		 */
		beforePublish?: () => Promise<boolean>;
	}>(),
	{ configValidationStatus: 'valid', configValidationIssues: () => [], isOverStorageLimit: false },
);

const { canUpdate, canPublish, canUnpublish } = useAgentPermissions(() => props.projectId);

const emit = defineEmits<{
	'publish-ready': [ready: boolean];
	'open-publish-timeline': [];
	published: [agent: AgentResource];
	unpublished: [agent: AgentResource];
	reverted: [agent: AgentResource];
}>();

const locale = useI18n();
const { publish, unpublish, revertToPublished, publishing } = useAgentPublish();

type AgentPublishState = 'not-published' | 'published-no-changes' | 'published-with-changes';

const publishState = computed((): AgentPublishState => {
	if (!props.agent?.activeVersionId) return 'not-published';
	if (hasAgentUnpublishedChanges(props.agent)) return 'published-with-changes';
	return 'published-no-changes';
});

// `null` (unknown/stale, e.g. still loading or invalidated by a local edit
// that hasn't been re-validated yet) is treated as not publishable — Publish
// must never stay enabled against a result that predates the working copy.
const isConfigInvalid = computed(
	() => props.configValidationStatus === null || hasBlockingIssues(props.configValidationIssues),
);
const invalidConfigTooltip = computed(() =>
	locale.baseText('agents.publish.button.invalidConfigTooltip'),
);

const overStorageLimitTooltip = computed(() =>
	locale.baseText('agents.publish.button.overStorageLimitTooltip'),
);

const blockReasonId = useId();

const buttonConfig = computed(() => {
	switch (publishState.value) {
		case 'not-published':
			return {
				text: locale.baseText('agents.publish.button.publish'),
				enabled: true,
				showIndicator: false,
				indicatorClass: '',
			};
		case 'published-with-changes':
			return {
				text: locale.baseText('agents.publish.button.publish'),
				enabled: true,
				showIndicator: true,
				indicatorClass: 'changes',
			};
		case 'published-no-changes':
		default:
			return {
				text: locale.baseText('agents.publish.button.published'),
				enabled: false,
				showIndicator: true,
				indicatorClass: 'published',
			};
	}
});

const isPublishDisabled = computed(
	() =>
		!buttonConfig.value.enabled ||
		publishing.value ||
		props.isSaving ||
		!canPublish.value ||
		isConfigInvalid.value ||
		props.isOverStorageLimit,
);

// Only a Publish button that could run otherwise explains why it cannot.
const canExplainBlock = computed(
	() => buttonConfig.value.enabled && !props.isSaving && canPublish.value,
);
const showBlockTooltip = computed(
	() => canExplainBlock.value && (isConfigInvalid.value || props.isOverStorageLimit),
);

watch(isPublishDisabled, (disabled) => emit('publish-ready', !disabled), { immediate: true });

const dropdownActions = computed(() => {
	const actions: Array<ActionDropdownItem<string>> = [
		{
			id: 'publish',
			label: locale.baseText('agents.publish.dropdown.publish'),
			shortcut: { shiftKey: true, keys: ['P'] },
			disabled: isPublishDisabled.value,
		},
	];

	if (props.agent?.activeVersionId) {
		actions.push({
			id: 'revert-to-published',
			label: locale.baseText('agents.publish.dropdown.revertToPublished'),
			disabled:
				publishState.value !== 'published-with-changes' ||
				publishing.value ||
				props.isSaving ||
				!canUpdate.value,
		});
	}

	if (props.showPublishTimeline) {
		actions.push({
			id: 'publish-timeline',
			label: locale.baseText('workflowHistory.action.viewTimeline'),
			disabled: !props.agent || props.isUnsaved,
		});
	}

	actions.push({
		id: 'unpublish',
		label: locale.baseText('agents.publish.dropdown.unpublish'),
		disabled:
			!props.agent?.activeVersionId || publishing.value || props.isSaving || !canUnpublish.value,
		divided: true,
	});

	return actions;
});

async function onPublishClick() {
	if (isPublishDisabled.value) return;
	const { projectId, agentId } = props;
	if (props.beforePublish && !(await props.beforePublish())) return;
	if (projectId !== props.projectId || agentId !== props.agentId) return;
	const versionId = props.agent?.versionId;
	if (!versionId) return;
	const updated = await publish(
		projectId,
		agentId,
		undefined,
		() => projectId === props.projectId && agentId === props.agentId,
	);
	if (updated && projectId === props.projectId && agentId === props.agentId)
		emit('published', updated);
}

useKeybindings({
	shift_p: {
		disabled: () => isPublishDisabled.value,
		run: onPublishClick,
	},
});

defineExpose({ publish: onPublishClick });

async function onDropdownSelect(action: string) {
	if (action === 'publish-timeline') {
		if (props.showPublishTimeline && props.agent && !props.isUnsaved) emit('open-publish-timeline');
		return;
	}
	if (action === 'publish') {
		await onPublishClick();
		return;
	}
	if (action === 'revert-to-published') {
		if (publishState.value !== 'published-with-changes' || props.isSaving || !canUpdate.value)
			return;
		await props.beforeRevertToPublished?.();
		const updated = await revertToPublished(props.projectId, props.agentId);
		if (updated) emit('reverted', updated);
		return;
	}
	if (action !== 'unpublish' || !canUnpublish.value) return;
	const updated = await unpublish(props.projectId, props.agentId, props.agent?.name);
	if (updated) emit('unpublished', updated);
}
</script>

<template>
	<div :class="$style.buttonGroup">
		<AgentValidationTooltip
			:disabled="!showBlockTooltip"
			:fallback="isConfigInvalid ? invalidConfigTooltip : overStorageLimitTooltip"
			action="publish"
			:issues="isConfigInvalid ? configValidationIssues : []"
		>
			<N8nButton
				:class="$style.groupButtonLeft"
				:loading="publishing"
				:disabled="isPublishDisabled"
				:focusable-when-disabled="showBlockTooltip"
				:aria-describedby="showBlockTooltip ? blockReasonId : undefined"
				variant="ghost"
				data-testid="publish-agent-button"
				@click="onPublishClick"
			>
				<div :class="$style.flex">
					<span
						v-if="buttonConfig.showIndicator"
						:class="{
							[$style.indicatorDot]: true,
							[$style.indicatorPublished]: buttonConfig.indicatorClass === 'published',
							[$style.indicatorChanges]: buttonConfig.indicatorClass === 'changes',
						}"
					/>
					<span
						:class="{ [$style.indicatorPublishedText]: publishState === 'published-no-changes' }"
					>
						{{ buttonConfig.text }}
					</span>
				</div>
			</N8nButton>
		</AgentValidationTooltip>
		<span v-if="showBlockTooltip" :id="blockReasonId" :class="$style.srOnly">
			{{ isConfigInvalid ? invalidConfigTooltip : overStorageLimitTooltip }}
		</span>
		<N8nActionDropdown
			:items="dropdownActions"
			placement="bottom-end"
			data-testid="agent-publish-dropdown"
			@select="onDropdownSelect"
		>
			<template #activator>
				<N8nIconButton
					:class="$style.groupButtonRight"
					variant="ghost"
					icon="chevron-down"
					:aria-label="locale.baseText('agents.publish.dropdown.ariaLabel')"
					data-testid="agent-publish-dropdown-trigger"
				/>
			</template>
		</N8nActionDropdown>
	</div>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/utils';

.srOnly {
	@include utils.utils-sr-only;
}

.buttonGroup {
	display: inline-flex;
	border: var(--border);
	border-radius: var(--radius--full);
}

.groupButtonLeft,
.groupButtonLeft:disabled,
.groupButtonLeft:hover:disabled {
	border-top-right-radius: 0;
	border-bottom-right-radius: 0;
	border-right-color: transparent;
}

.groupButtonLeft:hover {
	border-right-color: inherit;
}

.groupButtonRight {
	border-top-left-radius: 0;
	border-bottom-left-radius: 0;
	border-left: var(--border);
}

.buttonGroup:has(.groupButtonLeft:not([aria-disabled='true']):hover) .groupButtonRight {
	border-left-color: transparent;
}

.indicatorDot {
	height: var(--spacing--2xs);
	width: var(--spacing--2xs);
	border-radius: 50%;
	display: inline-block;
	margin-right: var(--spacing--2xs);
}

.indicatorPublished {
	background-color: var(--color--mint-600);
}

.indicatorPublishedText {
	color: var(--color--text--tint-1);
}

.indicatorChanges {
	background-color: var(--color--yellow-500);
}

.flex {
	display: flex;
	align-items: center;
}
</style>

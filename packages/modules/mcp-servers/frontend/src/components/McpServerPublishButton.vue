<script setup lang="ts">
import type { McpServerPublishState } from '@n8n/api-types';
import {
	N8nActionDropdown,
	N8nButton,
	N8nIconButton,
	N8nTooltip,
	type ActionDropdownItem,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

// The look of AgentPublishButton in the agent builder. A module cannot import the editor, so
// this file repeats it.
const props = withDefaults(
	defineProps<{
		publishState: McpServerPublishState;
		canPublish: boolean;
		publishing?: boolean;
	}>(),
	{ publishing: false },
);

const emit = defineEmits<{
	publish: [];
	revert: [];
	unpublish: [];
	history: [tab: 'versions' | 'timeline'];
}>();

const i18n = useI18n();

/** A server that was never published has something to publish, like a draft with changes. */
const hasSomethingToPublish = computed(
	() => props.publishState.status === 'unpublished' || props.publishState.hasPendingChanges,
);
/** The changes dot shows only next to a published version. A server that was never published has no dot. */
const published = computed(() => props.publishState.status === 'published');
const canUnpublish = computed(() => published.value && props.canPublish && !props.publishing);
const disabled = computed(
	() => !hasSomethingToPublish.value || !props.canPublish || props.publishing,
);
const label = computed(() =>
	i18n.baseText(
		hasSomethingToPublish.value
			? 'mcpServers.publish.button.publish'
			: 'mcpServers.publish.button.published',
	),
);

type MenuAction = 'publish' | 'revert' | 'versions' | 'timeline' | 'unpublish';

const menuItems = computed<Array<ActionDropdownItem<MenuAction>>>(() => [
	{
		id: 'publish',
		label: i18n.baseText('mcpServers.publish.menu.publish'),
		disabled: disabled.value,
		testId: 'mcp-server-publish-menu-publish',
	},
	{
		id: 'revert',
		label: i18n.baseText('mcpServers.publish.menu.revert'),
		disabled: !canUnpublish.value || !props.publishState.hasPendingChanges,
		testId: 'mcp-server-publish-menu-revert',
	},
	{ id: 'versions', label: i18n.baseText('menuActions.versionHistory') },
	{ id: 'timeline', label: i18n.baseText('workflowHistory.action.viewTimeline') },
	{
		id: 'unpublish',
		label: i18n.baseText('mcpServers.publish.menu.unpublish'),
		disabled: !canUnpublish.value,
		divided: true,
		variant: 'destructive',
		testId: 'mcp-server-publish-menu-unpublish',
	},
]);

function onPublish() {
	if (disabled.value) return;
	emit('publish');
}

function onMenu(action: MenuAction) {
	if (action === 'publish') onPublish();
	else if (action === 'revert') emit('revert');
	else if (action === 'unpublish') emit('unpublish');
	else emit('history', action);
}
</script>

<template>
	<div :class="$style.buttonGroup" data-test-id="mcp-server-publish">
		<N8nTooltip
			as-child
			:disabled="canPublish || !hasSomethingToPublish"
			:content="i18n.baseText('mcpServers.publish.button.noPermission')"
		>
			<N8nButton
				:class="$style.groupButtonLeft"
				variant="ghost"
				size="small"
				:loading="publishing"
				:disabled="disabled"
				:focusable-when-disabled="!canPublish && hasSomethingToPublish"
				data-test-id="mcp-server-publish-button"
				data-attr="mcp-server-publish-button"
				@click="onPublish"
			>
				<span :class="$style.content">
					<span
						v-if="published"
						:class="[
							$style.indicatorDot,
							hasSomethingToPublish ? $style.indicatorChanges : $style.indicatorPublished,
						]"
						:data-state="hasSomethingToPublish ? 'changes' : 'published'"
						data-test-id="mcp-server-publish-indicator"
					/>
					<span :class="{ [$style.publishedText]: !hasSomethingToPublish }">{{ label }}</span>
				</span>
			</N8nButton>
		</N8nTooltip>
		<N8nActionDropdown :items="menuItems" placement="bottom-end" @select="onMenu">
			<template #activator>
				<N8nIconButton
					:class="$style.groupButtonRight"
					variant="ghost"
					size="small"
					icon="chevron-down"
					:aria-label="i18n.baseText('mcpServers.publish.button.menu')"
					data-test-id="mcp-server-publish-menu-trigger"
				/>
			</template>
		</N8nActionDropdown>
	</div>
</template>

<style lang="scss" module>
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

.content {
	display: flex;
	align-items: center;
}

.indicatorDot {
	display: inline-block;
	width: var(--spacing--2xs);
	height: var(--spacing--2xs);
	margin-right: var(--spacing--2xs);
	border-radius: 50%;
}

.indicatorPublished {
	background-color: var(--color--mint-600);
}

.indicatorChanges {
	background-color: var(--color--yellow-500);
}

.publishedText {
	color: var(--color--text--tint-1);
}
</style>

<script setup lang="ts">
import { useStorage } from '@n8n/composables/useStorage';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
} from '@n8n/design-system';
import { MCP_SETTINGS_VIEW, useMCPStore } from '@n8n/frontend-module-mcp';
import { useI18n } from '@n8n/i18n';
import { useDocumentVisibility, useEventListener, useIntervalFn } from '@vueuse/core';
import { computed, watch } from 'vue';
import { useRoute } from 'vue-router';

import { TIME } from '@/app/constants/durations';
import { useUIStore } from '@/app/stores/ui.store';
import McpFirstPrompt from '@/experiments/surfaceMcpToTrialUsers/McpFirstPrompt.vue';
import { useMcpTrialStore } from '@/experiments/surfaceMcpToTrialUsers/stores/mcpTrial.store';

const trial = useMcpTrialStore();
const ui = useUIStore();
const route = useRoute();
const i18n = useI18n();
const visibility = useDocumentVisibility();
const expandedFor = useStorage('N8N_MCP_TRIAL_SIDEBAR_EXPANDED_FOR');

// Consent can be the first page the owner opens in this tab.
watch(
	[() => trial.userId, () => trial.arm],
	([, arm]) => {
		if (arm) void trial.refresh();
	},
	{ immediate: true },
);

// A user can collapse the open first frame before the eligibility response.
watch(
	() => ui.sidebarMenuCollapsed,
	(collapsed) => {
		if (collapsed && trial.userId && trial.arm && !trial.isEnabled)
			expandedFor.value = trial.userId;
	},
);
watch(
	() => trial.isEnabled,
	(enabled) => {
		if (!enabled || !trial.userId || expandedFor.value === trial.userId) return;
		expandedFor.value = trial.userId;
		ui.sidebarMenuCollapsed = false;
	},
	{ immediate: true },
);

const setupOpen = computed(
	() => trial.isTreatment && route.name === MCP_SETTINGS_VIEW && useMCPStore().connectPopoverOpen,
);
const shouldPoll = computed(
	() =>
		visibility.value === 'visible' &&
		(trial.state.status === 'unknown' || trial.shouldShowConsentPrompt),
);
const { pause, resume } = useIntervalFn(
	trial.refresh,
	computed(() => (setupOpen.value ? 5 * TIME.SECOND : TIME.MINUTE)),
	{ immediate: false },
);
watch(
	shouldPoll,
	(poll) => {
		if (poll) resume();
		else pause();
	},
	{ immediate: true },
);
watch(visibility, () => {
	if (shouldPoll.value) void trial.refresh();
});
useEventListener(window, 'focus', () => {
	if (shouldPoll.value) void trial.refresh();
});

// Replace the open setup dialog only after a new successful handshake. Never
// interrupt a user elsewhere, or on an initial visit with an existing client.
watch(
	() => trial.state,
	(_, previous) => {
		if (
			previous.status !== 'assigned' ||
			previous.canUsePrompt ||
			!trial.promptReady ||
			!setupOpen.value
		)
			return;
		const mcp = useMCPStore();
		mcp.closeConnectPopover();
		mcp.resetCurrentUserMCPKey();
		trial.promptSource = 'connected';
	},
);
const showCopiedHint = computed(() => trial.promptSource === 'connected' && trial.hasCopiedPrompt);
</script>

<template>
	<N8nDialog
		v-if="trial.promptSource"
		:open="true"
		size="medium"
		data-test-id="mcp-trial-prompt-dialog"
		@update:open="trial.promptSource = undefined"
	>
		<N8nDialogHeader>
			<N8nDialogTitle>{{ i18n.baseText('experiments.mcpTrial.dialog.title') }}</N8nDialogTitle>
		</N8nDialogHeader>
		<N8nDialogBody>
			<N8nDialogDescription v-if="showCopiedHint">
				{{ i18n.baseText('experiments.mcpTrial.dialog.copied') }}
			</N8nDialogDescription>
			<McpFirstPrompt v-else :source="trial.promptSource" />
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				v-if="showCopiedHint"
				variant="outline"
				data-attr="mcp-trial-view-prompt"
				@click="trial.promptSource = 'reopen'"
			>
				{{ i18n.baseText('experiments.mcpTrial.entry.prompt.sidebar') }}
			</N8nButton>
			<N8nButton data-attr="mcp-trial-close" @click="trial.promptSource = undefined">
				{{ i18n.baseText('generic.done') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<script setup lang="ts">
/**
 * The "Improve" section of the agent Settings tab. For now it holds only when the quality checks of
 * the agent run, and the cap of one check. The other settings of the design (what Improve does with
 * a change, what it tries, who hears about it) come later.
 */
import type { QualityCheckCadence } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { computed, useTemplateRef, watch } from 'vue';

import { useAgentComparisonsStore } from '@/features/agents/agentComparisons.store';
import AgentPanel from '@/features/agents/components/AgentPanel.vue';
import AgentQualityCheckSchedule from '@/features/agents/components/quality/AgentQualityCheckSchedule.vue';
import { useAgentsModelComparisonFlag } from '@/features/agents/composables/useAgentsModelComparisonFlag';

const props = defineProps<{
	projectId: string;
	agentId: string;
	/** Checks run only for a published agent. */
	isPublished: boolean;
	/** The user cannot change the agent. */
	disabled?: boolean;
}>();

const i18n = useI18n();
const toast = useToast();
const comparisonsStore = useAgentComparisonsStore();
const enabled = useAgentsModelComparisonFlag();

const schedule = computed(() => comparisonsStore.schedule);
const form = useTemplateRef<InstanceType<typeof AgentQualityCheckSchedule>>('form');

/** Turning checks off is always fine. Turning them on needs a published agent. */
const disabledReason = computed(() => {
	if (schedule.value && schedule.value.cadence !== 'disabled') return null;
	return props.isPublished ? null : i18n.baseText('agentQuality.check.disabled.unpublished');
});

watch(
	[() => props.projectId, () => props.agentId],
	async ([projectId, agentId]) => {
		if (!enabled.value || !projectId || !agentId) return;
		try {
			await comparisonsStore.loadSchedule(projectId, agentId);
		} catch (error) {
			toast.showError(error, i18n.baseText('agentQuality.check.loadError'));
		}
	},
	{ immediate: true },
);

async function save(body: { cadence: QualityCheckCadence; spendCapUsd: number }) {
	try {
		await comparisonsStore.saveSchedule(props.projectId, props.agentId, body);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentQuality.check.saveError'));
		// The schedule did not change, so the form shows the saved cap again.
		form.value?.resetCap();
	}
}
</script>

<template>
	<AgentPanel
		v-if="enabled"
		:header="i18n.baseText('agentQuality.settings.section')"
		data-test-id="agent-quality-settings"
	>
		<AgentQualityCheckSchedule
			ref="form"
			:schedule="schedule"
			:disabled-reason="disabledReason"
			:read-only="disabled"
			@save="save"
		/>
	</AgentPanel>
</template>

<script setup lang="ts">
import { WORKFLOW_ACTIVATION_CONFLICTING_WEBHOOK_MODAL_KEY } from '@/app/constants';
import { useUIStore } from '@/app/stores/ui.store';

import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed } from 'vue';
import { CHAT_TRIGGER_NODE_TYPE, FORM_TRIGGER_NODE_TYPE, WEBHOOK_NODE_TYPE } from 'n8n-workflow';

import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nLink,
	N8nText,
} from '@n8n/design-system';

defineOptions({ inheritAttrs: false });
const uiStore = useUIStore();
const rootStore = useRootStore();
const i18n = useI18n();

const props = defineProps<{
	data: {
		workflowName: string;
		triggerType: string;
		workflowId: string;
		webhookPath: string;
		node: string;
	};
}>();

const { data } = props;

const webhookUrl = computed(() => {
	return rootStore.webhookUrl;
});

const webhookTypeUi = computed((): { title: string; callout: string; suggestion: string } => {
	if (data.triggerType === FORM_TRIGGER_NODE_TYPE)
		return {
			title: i18n.baseText('workflowActivator.conflictingWebhook.triggerType.form.title'),
			callout: i18n.baseText('workflowActivator.conflictingWebhook.triggerType.form.callout'),
			suggestion: i18n.baseText('workflowActivator.conflictingWebhook.suggestion.default'),
		};
	if (data.triggerType === CHAT_TRIGGER_NODE_TYPE)
		return {
			title: i18n.baseText('workflowActivator.conflictingWebhook.triggerType.chat.title'),
			callout: i18n.baseText('workflowActivator.conflictingWebhook.triggerType.chat.callout'),
			suggestion: i18n.baseText('workflowActivator.conflictingWebhook.suggestion.chat'),
		};
	if (data.triggerType === WEBHOOK_NODE_TYPE)
		return {
			title: i18n.baseText('workflowActivator.conflictingWebhook.triggerType.webhook.title'),
			callout: i18n.baseText('workflowActivator.conflictingWebhook.triggerType.webhook.callout'),
			suggestion: i18n.baseText('workflowActivator.conflictingWebhook.suggestion.default'),
		};

	return {
		title: i18n.baseText('workflowActivator.conflictingWebhook.triggerType.trigger.title'),
		callout: i18n.baseText('workflowActivator.conflictingWebhook.triggerType.trigger.callout'),
		suggestion: i18n.baseText('workflowActivator.conflictingWebhook.suggestion.trigger'),
	};
});

const workflowUrl = computed(() => {
	return rootStore.urlBaseEditor + 'workflow/' + data.workflowId;
});

const modalOpen = computed(
	() => uiStore.modalsById[WORKFLOW_ACTIVATION_CONFLICTING_WEBHOOK_MODAL_KEY]?.open === true,
);

const onClick = async () => {
	if (uiStore.modalsById[WORKFLOW_ACTIVATION_CONFLICTING_WEBHOOK_MODAL_KEY]?.open !== true) return;
	uiStore.closeModal(WORKFLOW_ACTIVATION_CONFLICTING_WEBHOOK_MODAL_KEY);
};

function onDialogOpenUpdate(open: boolean) {
	if (!open) void onClick();
}
</script>

<template>
	<N8nDialog
		:open="modalOpen"
		size="large"
		stacked
		:header="
			i18n.baseText('workflowActivator.conflictingWebhook.title', {
				interpolate: { triggerType: webhookTypeUi.title },
			})
		"
		@update:open="onDialogOpenUpdate"
	>
		<N8nDialogBody :class="$style.body" data-test-id="workflowActivationConflictingWebhook-modal">
			<N8nCallout theme="danger" data-test-id="conflicting-webhook-callout">
				{{
					i18n.baseText('workflowActivator.conflictingWebhook.callout', {
						interpolate: {
							triggerType: webhookTypeUi.callout,
							node: data.node,
							workflowName: data.workflowName,
						},
					})
				}}
			</N8nCallout>
			<div>
				<div>
					<N8nText color="text-base">{{
						i18n.baseText('workflowActivator.conflictingWebhook.deactivatePrefix')
					}}</N8nText>
					{{ ' ' }}
					<N8nLink :to="workflowUrl" :underline="true">{{ data.workflowName }}</N8nLink>
					{{ ' ' }}
					<N8nText color="text-base" data-test-id="conflicting-webhook-suggestion">
						{{ webhookTypeUi.suggestion }}
					</N8nText>
				</div>
			</div>
			<div data-test-id="conflicting-webhook-path">
				<N8nText color="text-light"> {{ webhookUrl }}/</N8nText>
				<N8nText color="text-dark" bold>
					{{ data.webhookPath }}
				</N8nText>
			</div>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				:label="i18n.baseText('workflowActivator.conflictingWebhook.done')"
				size="medium"
				float="right"
				data-test-id="close-button"
				@click="onClick"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>
<style module lang="scss">
.body {
	gap: var(--spacing--md);
}
</style>

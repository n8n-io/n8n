<script lang="ts" setup>
import { computed } from 'vue';
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import NodeIcon from '@/app/components/NodeIcon.vue';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { PROVIDER_OPTIONS } from '@/experiments/forceFirstWorkflow/questions';
import {
	MAILBOX_NODE_TYPE,
	SLACK_NODE_TYPE,
	type DigestProvider,
} from '@/experiments/forceFirstWorkflow/workflows/dailyInboxDigest';

const props = defineProps<{
	service: DigestProvider | 'slack';
	isConnecting: boolean;
	hasFailed: boolean;
	/** The account is connected. The button then shows the connection as done. */
	connected?: boolean;
}>();

const emit = defineEmits<{ connect: [] }>();

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();

const nodeType = computed(() =>
	props.service === 'slack' ? SLACK_NODE_TYPE : MAILBOX_NODE_TYPE[props.service],
);
const serviceName = computed(() => {
	if (props.service === 'slack') {
		return i18n.baseText('experiments.forceFirstWorkflow.destination.slack');
	}
	const option = PROVIDER_OPTIONS.find((candidate) => candidate.value === props.service);
	return option ? i18n.baseText(option.labelKey) : '';
});
// The block says why it needs the account, so the chat needs no separate line for it.
const prompt = computed(() =>
	props.service === 'slack'
		? i18n.baseText('experiments.forceFirstWorkflow.connect.promptSlack')
		: i18n.baseText('experiments.forceFirstWorkflow.connect.prompt', {
				interpolate: { provider: serviceName.value },
			}),
);
const buttonKey = computed(() => {
	if (props.service === 'slack') return 'experiments.forceFirstWorkflow.connect.buttonSlack';
	return props.service === 'gmail'
		? 'experiments.forceFirstWorkflow.connect.buttonGoogle'
		: 'experiments.forceFirstWorkflow.connect.buttonMicrosoft';
});
</script>

<template>
	<section :class="$style.card" data-test-id="first-workflow-connect">
		<h2 :class="$style.prompt">{{ prompt }}</h2>

		<!-- The button stays in place and turns into the status, so the step keeps its height. -->
		<N8nButton
			v-if="connected"
			variant="outline"
			size="large"
			disabled
			:class="$style.connect"
			:label="
				i18n.baseText('experiments.forceFirstWorkflow.connect.done', {
					interpolate: { service: serviceName },
				})
			"
			data-test-id="first-workflow-connect-done"
		>
			<template #icon>
				<N8nIcon icon="check" size="small" />
			</template>
		</N8nButton>

		<N8nButton
			v-else
			variant="outline"
			size="large"
			:loading="isConnecting"
			:class="$style.connect"
			:label="i18n.baseText(buttonKey)"
			data-test-id="first-workflow-connect-button"
			data-attr="first-workflow-connect-button"
			@click="emit('connect')"
		>
			<template #icon>
				<NodeIcon :node-type="nodeTypesStore.getNodeType(nodeType)" :size="16" />
			</template>
		</N8nButton>

		<N8nText
			v-if="hasFailed && !connected"
			size="small"
			color="danger"
			data-test-id="first-workflow-connect-error"
		>
			{{
				i18n.baseText('experiments.forceFirstWorkflow.connect.error', {
					interpolate: {
						provider: serviceName,
					},
				})
			}}
		</N8nText>
	</section>
</template>

<style lang="scss" module>
@use '@/experiments/forceFirstWorkflow/styles/step';

.card {
	@include step.step;
}

.prompt {
	@include step.title;
}

.connect {
	@include step.action;
}
</style>

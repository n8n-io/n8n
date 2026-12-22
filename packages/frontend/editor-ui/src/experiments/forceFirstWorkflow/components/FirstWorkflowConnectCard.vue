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
	/** The name of the connected account. The block then shows the connection as done. */
	connectedAs?: string;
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
		<p :class="$style.prompt">{{ prompt }}</p>

		<div v-if="connectedAs" :class="$style.done" data-test-id="first-workflow-connect-done">
			<NodeIcon :node-type="nodeTypesStore.getNodeType(nodeType)" :size="16" />
			<span :class="$style.account">{{ connectedAs }}</span>
			<span :class="$style.status">
				<N8nIcon icon="circle-check" size="small" />
				{{ i18n.baseText('experiments.forceFirstWorkflow.connect.done') }}
			</span>
		</div>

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
			v-if="hasFailed && !connectedAs"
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
@use '@n8n/design-system/css/mixins/utils';

// Like the questions, space above the block separates it from the step before.
.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding-top: var(--spacing--md);

	@media (prefers-reduced-motion: no-preference) {
		animation: rise var(--duration--base) var(--easing--ease-out) both;
	}
}

@keyframes rise {
	from {
		opacity: 0;
		transform: translateY(var(--spacing--2xs));
	}
}

// The line reads like the question titles above it.
.prompt {
	margin: 0;
	font-size: var(--font-size--sm);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--lg);
	color: var(--text-color);
}

// After the connection, the button turns into one quiet row with the account and its status.
.done {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--height--lg);
	padding: 0 var(--spacing--sm);
	font-size: var(--font-size--sm);
	border: var(--border);
	border-radius: var(--radius--full);
}

.account {
	flex: 1;
	min-width: 0;
	@include utils.utils-ellipsis;
}

.status {
	display: inline-flex;
	flex: none;
	align-items: center;
	gap: var(--spacing--4xs);
	font-size: var(--font-size--xs);
	font-weight: var(--font-weight--medium);
	color: var(--text-color--success);
}

.connect {
	width: 100%;
}
</style>

<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue';
import { N8nButton, N8nCombobox2, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import {
	SLACK_CREDENTIAL_TYPE,
	SLACK_NODE_TYPE,
	SLACK_NODE_VERSION,
	type DigestCredential,
	type SlackChannel,
} from '../workflows/dailyInboxDigest';

const props = defineProps<{
	credential: DigestCredential;
	workflowId?: string;
}>();

const emit = defineEmits<{ select: [channel: SlackChannel]; skip: [] }>();

// Slack lists channels a page at a time. This many pages is far more than a first workflow needs.
const MAX_PAGES = 10;

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();

const channels = ref<SlackChannel[]>([]);
const selectedId = ref<string>();
const isLoading = ref(true);
const hasFailed = ref(false);

const items = computed(() =>
	channels.value.map((channel) => ({ value: channel.id, label: `#${channel.name}` })),
);
const selectedChannel = computed(() =>
	channels.value.find((channel) => channel.id === selectedId.value),
);

async function loadChannels() {
	try {
		let paginationToken: string | undefined;

		for (let page = 0; page < MAX_PAGES; page++) {
			const response = await nodeTypesStore.getResourceLocatorResults({
				nodeTypeAndVersion: { name: SLACK_NODE_TYPE, version: SLACK_NODE_VERSION },
				path: 'channelId',
				methodName: 'getChannels',
				currentNodeParameters: {
					authentication: 'oAuth2',
					resource: 'message',
					operation: 'post',
					select: 'channel',
				},
				credentials: { [SLACK_CREDENTIAL_TYPE]: props.credential },
				workflowId: props.workflowId,
				paginationToken,
			});

			channels.value.push(
				...response.results.map((result) => ({ id: String(result.value), name: result.name })),
			);

			if (response.paginationToken === undefined) break;
			paginationToken = String(response.paginationToken);
		}
	} catch {
		hasFailed.value = true;
	} finally {
		isLoading.value = false;
	}
}

function onSelect(value: unknown) {
	selectedId.value = typeof value === 'string' ? value : undefined;
}

function confirm() {
	if (selectedChannel.value) emit('select', selectedChannel.value);
}

onMounted(loadChannels);
</script>

<template>
	<section :class="$style.card" data-test-id="first-workflow-channel">
		<N8nText v-if="isLoading" color="text-light" data-test-id="first-workflow-channel-loading">
			{{ i18n.baseText('experiments.forceFirstWorkflow.channel.loading') }}
		</N8nText>

		<N8nText v-else-if="hasFailed" color="danger" data-test-id="first-workflow-channel-error">
			{{ i18n.baseText('experiments.forceFirstWorkflow.channel.error') }}
		</N8nText>

		<N8nText
			v-else-if="!channels.length"
			color="text-light"
			data-test-id="first-workflow-channel-empty"
		>
			{{ i18n.baseText('experiments.forceFirstWorkflow.channel.empty') }}
		</N8nText>

		<template v-else>
			<N8nCombobox2
				:model-value="selectedId"
				:items="items"
				:placeholder="i18n.baseText('experiments.forceFirstWorkflow.channel.placeholder')"
				:empty-text="i18n.baseText('experiments.forceFirstWorkflow.channel.noMatch')"
				data-test-id="first-workflow-channel-select"
				@update:model-value="onSelect"
			/>
			<N8nButton
				size="large"
				:disabled="!selectedChannel"
				:class="$style.confirm"
				:label="i18n.baseText('experiments.forceFirstWorkflow.channel.confirm')"
				data-test-id="first-workflow-channel-confirm"
				data-attr="first-workflow-channel-confirm"
				@click="confirm"
			/>
		</template>

		<N8nButton
			variant="ghost"
			:label="i18n.baseText('experiments.forceFirstWorkflow.connect.skip')"
			:class="$style.skip"
			data-test-id="first-workflow-channel-skip"
			data-attr="first-workflow-channel-skip"
			@click="emit('skip')"
		/>
	</section>
</template>

<style lang="scss" module>
.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm);
	background: var(--color--background--light-3);
	border: var(--border);
	border-radius: var(--radius--lg);
	box-shadow: var(--shadow--light);
}

.confirm {
	width: 100%;
	border-radius: var(--radius--full);
}

.skip {
	align-self: center;
}
</style>

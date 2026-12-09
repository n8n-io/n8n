<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue';
import { N8nButton, N8nCombobox2, N8nText, type ComboboxItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import {
	SLACK_CREDENTIAL_TYPE,
	SLACK_NODE_TYPE,
	SLACK_NODE_VERSION,
	type DigestCredential,
	type SlackTarget,
} from '../workflows/dailyInboxDigest';

const props = defineProps<{
	credential: DigestCredential;
	workflowId?: string;
}>();

const emit = defineEmits<{ select: [target: SlackTarget]; skip: [] }>();

// Slack lists channels and people a page at a time. This many pages is far more than a first
// workflow needs.
const MAX_PAGES = 10;

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();

const channels = ref<SlackTarget[]>([]);
const people = ref<SlackTarget[]>([]);
const selectedKey = ref<string>();
const isLoading = ref(true);
const hasFailed = ref(false);

const keyOf = (target: SlackTarget) => `${target.kind}:${target.id}`;

const items = computed<ComboboxItem[]>(() => {
	const groups: ComboboxItem[] = [];
	if (people.value.length) {
		groups.push({
			type: 'group',
			label: i18n.baseText('experiments.forceFirstWorkflow.channel.groupPeople'),
			items: people.value.map((target) => ({ value: keyOf(target), label: target.name })),
		});
	}
	if (channels.value.length) {
		groups.push({
			type: 'group',
			label: i18n.baseText('experiments.forceFirstWorkflow.channel.groupChannels'),
			items: channels.value.map((target) => ({ value: keyOf(target), label: `#${target.name}` })),
		});
	}
	return groups;
});

const hasTargets = computed(() => channels.value.length > 0 || people.value.length > 0);
const selectedTarget = computed(() =>
	[...people.value, ...channels.value].find((target) => keyOf(target) === selectedKey.value),
);

/** Reads every page of one list of the Slack node: its channels, or its people. */
async function loadTargets(kind: SlackTarget['kind']): Promise<SlackTarget[]> {
	const targets: SlackTarget[] = [];
	let paginationToken: string | undefined;

	for (let page = 0; page < MAX_PAGES; page++) {
		const response = await nodeTypesStore.getResourceLocatorResults({
			nodeTypeAndVersion: { name: SLACK_NODE_TYPE, version: SLACK_NODE_VERSION },
			path: kind === 'user' ? 'user' : 'channelId',
			methodName: kind === 'user' ? 'getUsers' : 'getChannels',
			currentNodeParameters: {
				authentication: 'oAuth2',
				resource: 'message',
				operation: 'post',
				select: kind,
			},
			credentials: { [SLACK_CREDENTIAL_TYPE]: props.credential },
			workflowId: props.workflowId,
			paginationToken,
		});

		targets.push(
			...response.results.map((result) => ({ kind, id: String(result.value), name: result.name })),
		);

		if (response.paginationToken === undefined) break;
		paginationToken = String(response.paginationToken);
	}
	return targets;
}

async function load() {
	// One list can fail, for example when the app has no access to people. The other still works.
	const [channelsResult, peopleResult] = await Promise.allSettled([
		loadTargets('channel'),
		loadTargets('user'),
	]);

	if (channelsResult.status === 'fulfilled') channels.value = channelsResult.value;
	if (peopleResult.status === 'fulfilled') people.value = peopleResult.value;
	hasFailed.value = channelsResult.status === 'rejected' && peopleResult.status === 'rejected';
	isLoading.value = false;
}

function onSelect(value: unknown) {
	selectedKey.value = typeof value === 'string' ? value : undefined;
}

function confirm() {
	if (selectedTarget.value) emit('select', selectedTarget.value);
}

onMounted(load);
</script>

<template>
	<section :class="$style.card" data-test-id="first-workflow-channel">
		<N8nText v-if="isLoading" color="text-light" data-test-id="first-workflow-channel-loading">
			{{ i18n.baseText('experiments.forceFirstWorkflow.channel.loading') }}
		</N8nText>

		<N8nText v-else-if="hasFailed" color="danger" data-test-id="first-workflow-channel-error">
			{{ i18n.baseText('experiments.forceFirstWorkflow.channel.error') }}
		</N8nText>

		<N8nText v-else-if="!hasTargets" color="text-light" data-test-id="first-workflow-channel-empty">
			{{ i18n.baseText('experiments.forceFirstWorkflow.channel.empty') }}
		</N8nText>

		<template v-else>
			<N8nCombobox2
				:model-value="selectedKey"
				:items="items"
				:placeholder="i18n.baseText('experiments.forceFirstWorkflow.channel.placeholder')"
				:empty-text="i18n.baseText('experiments.forceFirstWorkflow.channel.noMatch')"
				data-test-id="first-workflow-channel-select"
				@update:model-value="onSelect"
			/>
			<N8nButton
				size="large"
				:disabled="!selectedTarget"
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

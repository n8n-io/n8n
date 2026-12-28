<script lang="ts" setup>
import { computed, onMounted, ref, useId } from 'vue';
import { N8nButton, N8nCombobox, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import {
	SLACK_CREDENTIAL_TYPE,
	SLACK_NODE_TYPE,
	SLACK_NODE_VERSION,
	type DigestCredential,
	type SlackTarget,
} from '@/experiments/forceFirstWorkflow/workflows/dailyInboxDigest';

const props = defineProps<{
	/** The list to load: the channels, or the people. The other list is never requested. */
	kind: SlackTarget['kind'];
	credential: DigestCredential;
	workflowId?: string;
	/** The place the user confirmed. It stays in the list, and a new choice applies at once. */
	selected?: SlackTarget;
	locked?: boolean;
}>();

const emit = defineEmits<{ select: [target: SlackTarget] }>();

// Slack lists channels and people a page at a time. This many pages is far more than a first
// workflow needs.
const MAX_PAGES = 10;

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();

const targets = ref<SlackTarget[]>([]);
const selectedId = ref<string | undefined>(props.selected?.id);
const isLoading = ref(true);
const hasFailed = ref(false);
const hasNoChoiceError = ref(false);
const noChoiceErrorId = useId();
const select = ref<InstanceType<typeof N8nCombobox>>();

const isPerson = computed(() => props.kind === 'user');
const items = computed(() =>
	targets.value.map((target) => ({
		value: target.id,
		label: isPerson.value ? target.name : `#${target.name}`,
	})),
);
const selectedTarget = computed(() =>
	targets.value.find((target) => target.id === selectedId.value),
);

async function load() {
	try {
		let paginationToken: string | undefined;

		for (let page = 0; page < MAX_PAGES; page++) {
			const response = await nodeTypesStore.getResourceLocatorResults({
				nodeTypeAndVersion: { name: SLACK_NODE_TYPE, version: SLACK_NODE_VERSION },
				path: isPerson.value ? 'user' : 'channelId',
				methodName: isPerson.value ? 'getUsers' : 'getChannels',
				currentNodeParameters: {
					authentication: 'oAuth2',
					resource: 'message',
					operation: 'post',
					select: props.kind,
				},
				credentials: { [SLACK_CREDENTIAL_TYPE]: props.credential },
				workflowId: props.workflowId,
				paginationToken,
			});

			targets.value.push(
				...response.results.map((result) => ({
					kind: props.kind,
					id: String(result.value),
					name: result.name,
				})),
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
	hasNoChoiceError.value = false;
	// After the first confirm, the list works like the other steps: the new answer counts at once.
	if (props.selected && selectedTarget.value && selectedTarget.value.id !== props.selected.id) {
		emit('select', selectedTarget.value);
	}
}

// The button stays enabled. Without a choice, the card says what is missing and moves the focus to
// the list.
function confirm() {
	if (!selectedTarget.value) {
		hasNoChoiceError.value = true;
		select.value?.focusOnInput();
		return;
	}
	emit('select', selectedTarget.value);
}

onMounted(load);
</script>

<template>
	<section :class="$style.card" data-test-id="first-workflow-channel">
		<h2 :class="$style.title">
			{{
				i18n.baseText(
					isPerson
						? 'experiments.forceFirstWorkflow.channel.promptUser'
						: 'experiments.forceFirstWorkflow.channel.promptChannel',
				)
			}}
		</h2>

		<N8nText v-if="isLoading" color="text-light" data-test-id="first-workflow-channel-loading">
			{{ i18n.baseText('experiments.forceFirstWorkflow.channel.loading') }}
		</N8nText>

		<N8nText v-else-if="hasFailed" color="danger" data-test-id="first-workflow-channel-error">
			{{ i18n.baseText('experiments.forceFirstWorkflow.channel.error') }}
		</N8nText>

		<N8nText
			v-else-if="!targets.length"
			color="text-light"
			data-test-id="first-workflow-channel-empty"
		>
			{{ i18n.baseText('experiments.forceFirstWorkflow.channel.empty') }}
		</N8nText>

		<template v-else>
			<N8nCombobox
				ref="select"
				:model-value="selectedId"
				:aria-invalid="hasNoChoiceError || undefined"
				:aria-describedby="hasNoChoiceError ? noChoiceErrorId : undefined"
				:items="items"
				:disabled="locked"
				:placeholder="
					i18n.baseText(
						isPerson
							? 'experiments.forceFirstWorkflow.channel.placeholderUser'
							: 'experiments.forceFirstWorkflow.channel.placeholderChannel',
					)
				"
				:empty-text="i18n.baseText('experiments.forceFirstWorkflow.channel.noMatch')"
				data-test-id="first-workflow-channel-select"
				@update:model-value="onSelect"
			/>
			<N8nText
				v-if="hasNoChoiceError"
				:id="noChoiceErrorId"
				color="danger"
				data-test-id="first-workflow-channel-no-choice"
			>
				{{
					i18n.baseText(
						isPerson
							? 'experiments.forceFirstWorkflow.channel.chooseUser'
							: 'experiments.forceFirstWorkflow.channel.chooseChannel',
					)
				}}
			</N8nText>
			<N8nButton
				v-if="!selected"
				variant="outline"
				size="large"
				:class="$style.confirm"
				:label="i18n.baseText('experiments.forceFirstWorkflow.channel.confirm')"
				data-test-id="first-workflow-channel-confirm"
				data-attr="first-workflow-channel-confirm"
				@click="confirm"
			/>
		</template>
	</section>
</template>

<style lang="scss" module>
@use '@/experiments/forceFirstWorkflow/styles/step';

.card {
	@include step.step;
}

.title {
	@include step.title;
}

.confirm {
	@include step.action;
}
</style>

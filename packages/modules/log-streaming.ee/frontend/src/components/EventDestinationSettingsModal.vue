<script setup lang="ts">
import {
	computed,
	onBeforeUnmount,
	onMounted,
	provide,
	ref,
	toRaw,
	useTemplateRef,
	watch,
} from 'vue';
import get from 'lodash/get';
import isEqual from 'lodash/isEqual';
import set from 'lodash/set';
import unset from 'lodash/unset';

import type {
	NodeParameterValue,
	MessageEventBusDestinationOptions,
	INodeParameters,
	NodeParameterValueType,
	INodeProperties,
} from 'n8n-workflow';
import {
	deepCopy,
	messageEventBusDestinationTypeNames,
	defaultMessageEventBusDestinationOptions,
	defaultMessageEventBusDestinationWebhookOptions,
	MessageEventBusDestinationTypeNames,
	defaultMessageEventBusDestinationSyslogOptions,
	defaultMessageEventBusDestinationSentryOptions,
	NodeHelpers,
} from 'n8n-workflow';
import type { EventBus } from '@n8n/utils/event-bus';
import {
	capabilities,
	capabilityRegistry,
	componentRegistry,
	type SlotParameterValueChange,
} from '@n8n/frontend-module-sdk';

import { useLogStreamingStore } from '../logStreaming.store';
import { LOG_STREAM_MODAL_KEY } from '../modals';
import { ParameterSelectV2Key } from '@n8n/composables/injectionKeys';
import { useI18n } from '@n8n/i18n';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { destinationToFakeINodeUi, isDestinationComplete } from '../logStreaming.utils';
import type { BaseTextKey } from '@n8n/i18n';
import EventSelection from './EventSelection.vue';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { useRootStore } from '@n8n/stores/useRootStore';

import {
	MODAL_CONFIRM,
	webhookModalDescription,
	sentryModalDescription,
	syslogModalDescription,
} from '../logStreaming.constants';
import { useElementSize } from '@vueuse/core';

import {
	type IMenuItem,
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nIconButton,
	N8nInlineTextEdit,
	N8nInputLabel,
	N8nMenuItem,
	N8nSelect2,
	N8nSpinner,
	N8nText,
	type SelectValue,
} from '@n8n/design-system';
import { useMessage } from '@n8n/design-system/legacy';

defineOptions({ name: 'EventDestinationSettingsModal', inheritAttrs: false });

const props = withDefaults(
	defineProps<{
		modalName: string;
		open?: boolean;
		destination?: MessageEventBusDestinationOptions;
		isNew?: boolean;
		eventBus?: EventBus;
	}>(),
	{
		destination: () => deepCopy(defaultMessageEventBusDestinationOptions),
		isNew: false,
	},
);
const { modalName, destination, isNew, eventBus } = props;

// The settings form reuses node parameter inputs. Opt those selects into
// N8nSelect2 here so the node editor keeps the legacy select.
provide(ParameterSelectV2Key, true);

const i18n = useI18n();
const { confirm } = useMessage();
const { showError } = useToast();
const telemetry = useTelemetry();
const logStreamingStore = useLogStreamingStore();
const rbacStore = useRBACStore();
// The log-streaming settings modal can open outside the workflow editor, where
// no workflow document is provided. `provide: true` re-provides the resolved document
// so the reused NDV parameter components resolve a valid scoped store.
const workflowDocument = capabilityRegistry.use(capabilities.workflowDocument)({
	provide: true,
});
const modalCloser = capabilityRegistry.use(capabilities.modalCloser);
const ParameterInputList = computed(() => componentRegistry.get('parameter-input-list'));
const SaveButton = computed(() => componentRegistry.get('save-button'));

const unchanged = ref(!isNew);
const activeTab = ref('settings');
const hasOnceBeenSaved = ref(!isNew);
const isSaving = ref(false);
let modalClosed = false;
onBeforeUnmount(() => {
	modalClosed = true;
});
const isDeleting = ref(false);
const loading = ref(false);
const typeSelectValue = ref('');
const typeSelectPlaceholder = ref('Destination Type');
const nodeParameters = ref(deepCopy(defaultMessageEventBusDestinationOptions) as INodeParameters);
const webhookDescription = ref(webhookModalDescription);
const sentryDescription = ref(sentryModalDescription);
const syslogDescription = ref(syslogModalDescription);
const headerLabel = ref(destination.label!);
const testMessageSent = ref(false);
const testMessageResult = ref(false);

const typeSelectOptions = computed(() => {
	const options: Array<{ value: string; label: BaseTextKey }> = [];
	for (const t of messageEventBusDestinationTypeNames) {
		if (t === MessageEventBusDestinationTypeNames.abstract) {
			continue;
		}
		options.push({
			value: t,
			label: `settings.log-streaming.${t}` as BaseTextKey,
		});
	}
	return options;
});

const typeSelectItems = computed(() =>
	typeSelectOptions.value.map((option) => ({
		value: option.value,
		label: i18n.baseText(option.label),
	})),
);

const isTypeAbstract = computed(
	() => nodeParameters.value.__type === MessageEventBusDestinationTypeNames.abstract,
);

const isTypeWebhook = computed(
	() => nodeParameters.value.__type === MessageEventBusDestinationTypeNames.webhook,
);

const isTypeSyslog = computed(
	() => nodeParameters.value.__type === MessageEventBusDestinationTypeNames.syslog,
);

const isTypeSentry = computed(
	() => nodeParameters.value.__type === MessageEventBusDestinationTypeNames.sentry,
);

const node = computed(() => destinationToFakeINodeUi(nodeParameters.value));

const typeLabelName = computed(
	() => `settings.log-streaming.${nodeParameters.value.__type}` as BaseTextKey,
);

const sidebarItems = computed(() => {
	const items: IMenuItem[] = [
		{
			id: 'settings',
			label: i18n.baseText('settings.log-streaming.tab.settings'),
			position: 'top',
		},
	];
	if (!isTypeAbstract.value) {
		items.push({
			id: 'events',
			label: i18n.baseText('settings.log-streaming.tab.events'),
			position: 'top',
		});
	}
	return items;
});

const canManageLogStreaming = computed(() => rbacStore.hasScope('logStreaming:manage'));

const isFormValid = computed(() => {
	if (isTypeAbstract.value) return false;

	let parameterDescription: INodeProperties[];
	if (isTypeWebhook.value) {
		parameterDescription = webhookDescription.value;
	} else if (isTypeSentry.value) {
		parameterDescription = sentryDescription.value;
	} else if (isTypeSyslog.value) {
		parameterDescription = syslogDescription.value;
	} else {
		return false;
	}

	const issues = NodeHelpers.getNodeParametersIssues(parameterDescription, node.value, null);

	//	No issues - then we are valid!
	return issues === null;
});

const destinationCredentials = computed(() =>
	workflowDocument.nodeCredentials(destination.id ?? ''),
);

watch(
	() =>
		Object.keys(destinationCredentials.value ?? {}).length === 0
			? null
			: destinationCredentials.value,
	(newCredentials) => {
		unchanged.value = false;
		if (newCredentials) {
			nodeParameters.value.credentials = newCredentials as unknown as NodeParameterValueType;
		} else {
			nodeParameters.value.credentials = {};
		}
	},
);

onMounted(() => {
	setupNode(Object.assign(deepCopy(defaultMessageEventBusDestinationOptions), destination));
});

function onInput() {
	unchanged.value = false;
	testMessageSent.value = false;
}

function onTabSelect(tab: string) {
	activeTab.value = tab;
}

function onLabelChange(value: string) {
	onInput();
	headerLabel.value = value;
	nodeParameters.value.label = value;
}

function setupNode(options: MessageEventBusDestinationOptions) {
	workflowDocument.setActiveNode(destinationToFakeINodeUi(options));
	nodeParameters.value = options as INodeParameters;
	logStreamingStore.items[destination.id!].destination = options;
}

function onTypeSelectInput(value: SelectValue | undefined) {
	const match = messageEventBusDestinationTypeNames.find((name) => name === value);
	if (!match || match === MessageEventBusDestinationTypeNames.abstract) return;
	typeSelectValue.value = match;
}

async function onContinueAddClicked() {
	let newDestination;
	switch (typeSelectValue.value) {
		case MessageEventBusDestinationTypeNames.syslog:
			newDestination = Object.assign(deepCopy(defaultMessageEventBusDestinationSyslogOptions), {
				id: destination.id,
			});
			break;
		case MessageEventBusDestinationTypeNames.sentry:
			newDestination = Object.assign(deepCopy(defaultMessageEventBusDestinationSentryOptions), {
				id: destination.id,
			});
			break;
		case MessageEventBusDestinationTypeNames.webhook:
			newDestination = Object.assign(deepCopy(defaultMessageEventBusDestinationWebhookOptions), {
				id: destination.id,
			});
			break;
	}

	if (newDestination) {
		headerLabel.value = newDestination?.label ?? headerLabel.value;
		setupNode(newDestination);
	}
}

function valueChanged(parameterData: SlotParameterValueChange) {
	unchanged.value = false;
	testMessageSent.value = false;
	const newValue: NodeParameterValue = parameterData.value as string | number;
	const parameterPath = parameterData.name?.startsWith('parameters.')
		? parameterData.name.split('.').slice(1).join('.')
		: parameterData.name || '';

	const nodeParametersCopy = deepCopy(nodeParameters.value);

	if (parameterData.value === undefined && parameterPath.match(/(.*)\[(\d+)\]$/)) {
		const path = parameterPath.match(
			/(.*)\[(\d+)\]$/,
		)?.[1] as keyof MessageEventBusDestinationOptions;
		const index = parseInt(parameterPath.match(/(.*)\[(\d+)\]$/)?.[2] ?? '0', 10);
		const data = get(nodeParametersCopy, path);

		if (Array.isArray(data)) {
			data.splice(index, 1);
			nodeParametersCopy[path] = data as never;
		}
	} else {
		if (newValue === undefined) {
			unset(nodeParametersCopy, parameterPath);
		} else {
			set(nodeParametersCopy, parameterPath, newValue);
		}
	}

	nodeParameters.value = deepCopy(nodeParametersCopy);
	workflowDocument.updateNodeParameters(node.value.name, nodeParameters.value);
	if (hasOnceBeenSaved.value) {
		logStreamingStore.updateDestination(nodeParameters.value);
	}
}

async function sendTestEvent() {
	testMessageResult.value = await logStreamingStore.sendTestMessage(nodeParameters.value);
	testMessageSent.value = true;
}

async function removeThis() {
	const deleteConfirmed = await confirm(
		i18n.baseText('settings.log-streaming.destinationDelete.message', {
			interpolate: { destinationName: destination.label! },
		}),
		i18n.baseText('settings.log-streaming.destinationDelete.headline'),
		{
			type: 'warning',
			confirmButtonText: i18n.baseText(
				'settings.log-streaming.destinationDelete.confirmButtonText',
			),
			cancelButtonText: i18n.baseText('settings.log-streaming.destinationDelete.cancelButtonText'),
		},
	);

	if (deleteConfirmed !== MODAL_CONFIRM) {
		return;
	} else {
		callEventBus('remove', destination.id);
		modalCloser.closeModal(LOG_STREAM_MODAL_KEY);
		workflowDocument.markStateClean();
	}
}

function onModalClose() {
	modalClosed = true;
	if (!hasOnceBeenSaved.value) {
		workflowDocument.removeNode(node.value.name);
		// A pending first save decides whether the new destination stays in the list.
		if (!isSaving.value && nodeParameters.value.id && typeof nodeParameters.value.id !== 'object') {
			logStreamingStore.removeDestination(nodeParameters.value.id.toString());
		}
	}
	workflowDocument.clearActiveNode();
	callEventBus('closing', destination.id);
	workflowDocument.markStateClean();
}

const modalOpen = computed(() => props.open === true);

function closeDialog() {
	onModalClose();
	modalCloser.closeModal(modalName);
}

function onDialogOpenUpdate(open: boolean) {
	if (!open) closeDialog();
}

async function saveDestination() {
	if (modalClosed || isSaving.value || unchanged.value || !destination.id || !isFormValid.value) {
		return;
	}
	const submittedParameters = deepCopy(nodeParameters.value);
	const submittedEvents = logStreamingStore.getSelectedEvents(destination.id);
	isSaving.value = true;
	try {
		const saveResult = await logStreamingStore.saveDestination(submittedParameters);
		if (!saveResult) return;

		// Cards refresh their copy from this event, so it must fire even after close.
		callEventBus('destinationWasSaved', destination.id);
		if (!modalClosed) {
			hasOnceBeenSaved.value = true;
			testMessageSent.value = false;
			unchanged.value =
				isEqual(nodeParameters.value, submittedParameters) &&
				isEqual(logStreamingStore.getSelectedEvents(destination.id), submittedEvents);
			if (unchanged.value) workflowDocument.markStateClean();
		}

		const destinationType = (
			submittedParameters.__type && typeof submittedParameters.__type !== 'object'
				? `${submittedParameters.__type}`
				: 'unknown'
		)
			.replace('$MessageEventBusDestination', '')
			.toLowerCase();

		telemetry.track('User updated log streaming destination', {
			instance_id: useRootStore().instanceId,
			destination_type: destinationType,
			is_complete: isDestinationComplete(submittedParameters),
			is_active: submittedParameters.enabled,
		});
	} catch (error) {
		// A reopened modal or the card swaps the stored object, so then the item is no longer ours.
		const ownsStoreItem =
			toRaw(logStreamingStore.items[destination.id]?.destination) === toRaw(nodeParameters.value);
		if (modalClosed && !hasOnceBeenSaved.value && ownsStoreItem) {
			logStreamingStore.removeDestination(destination.id);
		}
		showError(error, i18n.baseText('settings.log-streaming.destinationSave.error'));
	} finally {
		isSaving.value = false;
	}
}

function callEventBus(event: string, data: unknown) {
	if (eventBus) {
		eventBus.emit(event, data);
	}
}

const defNameRef = useTemplateRef('defNameRef');
const { width } = useElementSize(defNameRef);
</script>

<template>
	<N8nDialog
		:open="modalOpen"
		:size="isTypeAbstract ? 'medium' : '2xlarge'"
		:container-class="isTypeAbstract ? undefined : $style.settingsDialog"
		@update:open="onDialogOpenUpdate"
	>
		<N8nDialogBody v-if="loading">
			<N8nSpinner />
		</N8nDialogBody>
		<template v-else>
			<N8nDialogHeader :class="isTypeAbstract ? undefined : $style.dialogHeader">
				<template v-if="isTypeAbstract">
					<N8nDialogTitle>Add new destination</N8nDialogTitle>
				</template>
				<template v-else>
					<div ref="defNameRef" :class="$style.destinationInfo">
						<N8nDialogTitle as-child>
							<N8nInlineTextEdit
								:max-width="width - 10"
								data-test-id="subtitle-showing-type"
								:model-value="headerLabel"
								@update:model-value="onLabelChange"
							/>
						</N8nDialogTitle>
						<N8nText size="small" tag="p" color="text-light" :class="$style.typeName">
							{{ i18n.baseText(typeLabelName) }}
						</N8nText>
					</div>
					<div :class="$style.destinationActions">
						<N8nButton
							variant="outline"
							v-if="nodeParameters && hasOnceBeenSaved && unchanged"
							:icon="testMessageSent ? (testMessageResult ? 'check' : 'triangle-alert') : undefined"
							:title="
								testMessageSent && testMessageResult
									? 'Event sent and returned OK'
									: 'Event returned with error'
							"
							label="Send Test-Event"
							:disabled="!hasOnceBeenSaved || !unchanged"
							data-test-id="destination-test-button"
							@click="sendTestEvent"
						/>
						<template v-if="canManageLogStreaming">
							<N8nIconButton
								variant="outline"
								v-if="nodeParameters && hasOnceBeenSaved"
								:title="i18n.baseText('settings.log-streaming.delete')"
								icon="trash-2"
								:disabled="isSaving"
								:loading="isDeleting"
								data-test-id="destination-delete-button"
								@click="removeThis"
							/>
							<component
								:is="SaveButton"
								v-if="SaveButton"
								:saved="unchanged && hasOnceBeenSaved"
								:is-saving="isSaving"
								:disabled="unchanged || !isFormValid"
								:saving-label="i18n.baseText('settings.log-streaming.saving')"
								data-test-id="destination-save-button"
								@click="saveDestination"
							/>
						</template>
					</div>
				</template>
			</N8nDialogHeader>
			<N8nDialogBody :class="isTypeAbstract ? undefined : $style.body">
				<div v-if="isTypeAbstract" data-test-id="destination-modal">
					<N8nInputLabel
						:class="$style.typeSelector"
						:label="i18n.baseText('settings.log-streaming.selecttype')"
						:tooltip-text="i18n.baseText('settings.log-streaming.selecttypehint')"
						:bold="false"
						size="medium"
						:underline="false"
					>
						<N8nSelect2
							:model-value="typeSelectValue"
							:items="typeSelectItems"
							:placeholder="typeSelectPlaceholder"
							size="medium"
							data-test-id="select-destination-type"
							name="name"
							@update:model-value="onTypeSelectInput"
						/>
						<div :class="$style.continueRow">
							<N8nButton
								size="large"
								data-test-id="select-destination-button"
								:disabled="!typeSelectValue"
								@click="onContinueAddClicked"
							>
								{{ i18n.baseText(`settings.log-streaming.continue`) }}
							</N8nButton>
						</div>
					</N8nInputLabel>
				</div>
				<div v-else :class="$style.modalLayout" data-test-id="destination-modal">
					<nav :class="$style.sidebar">
						<N8nMenuItem
							v-for="item in sidebarItems"
							:key="item.id"
							:item="item"
							:active="activeTab === item.id"
							@click="() => onTabSelect(item.id)"
						/>
					</nav>
					<div :class="$style.contentArea">
						<div v-if="activeTab === 'settings'" ref="content">
							<template v-if="isTypeWebhook">
								<component
									:is="ParameterInputList"
									v-if="ParameterInputList"
									:parameters="webhookDescription"
									:hide-delete="true"
									:node-values="nodeParameters"
									:is-read-only="!canManageLogStreaming"
									path=""
									@value-changed="valueChanged"
								/>
							</template>
							<template v-else-if="isTypeSyslog">
								<component
									:is="ParameterInputList"
									v-if="ParameterInputList"
									:parameters="syslogDescription"
									:hide-delete="true"
									:node-values="nodeParameters"
									:is-read-only="!canManageLogStreaming"
									path=""
									@value-changed="valueChanged"
								/>
							</template>
							<template v-else-if="isTypeSentry">
								<component
									:is="ParameterInputList"
									v-if="ParameterInputList"
									:parameters="sentryDescription"
									:hide-delete="true"
									:node-values="nodeParameters"
									:is-read-only="!canManageLogStreaming"
									path=""
									@value-changed="valueChanged"
								/>
							</template>
						</div>
						<div v-if="activeTab === 'events'" :class="$style.mainContent">
							<div class="">
								<N8nInputLabel
									class="mb-m mt-m"
									:label="i18n.baseText('settings.log-streaming.tab.events.title')"
									:bold="true"
									size="medium"
									:underline="false"
								/>
								<EventSelection
									:destination-id="destination.id"
									:readonly="!canManageLogStreaming"
									@input="onInput"
									@change="valueChanged"
								/>
							</div>
						</div>
					</div>
				</div>
			</N8nDialogBody>
		</template>
	</N8nDialog>
</template>

<style lang="scss" module>
.continueRow {
	display: flex;
	justify-content: flex-end;
	margin-top: var(--spacing--md);
}

.settingsDialog {
	height: min(650px, calc(100dvh - var(--spacing--lg)));
	max-height: min(650px, calc(100dvh - var(--spacing--lg)));
	--log-stream-dialog-header--height: calc(
		var(--n8n-dialog-region--padding) * 2 + var(--n8n-dialog-title--line) + var(--spacing--4xs) +
			var(--font-size--2xs) * var(--line-height--lg)
	);
	/* Center the close button on the save button. */
	--n8n-dialog-close--inset-block-start: calc(
		(var(--log-stream-dialog-header--height) - var(--n8n-dialog-close--size)) / 2
	);
}

.typeSelector {
	width: 100%;
}

.sidebarSwitches {
	margin-left: 1.5em;
	margin-bottom: 0.5em;
	span {
		color: var(--color--text--shade-1) !important;
	}
}

.tabbar {
	margin-bottom: 1em;
}

.dialogHeader {
	align-items: center;
	min-height: var(--log-stream-dialog-header--height);
	padding-block: var(--n8n-dialog-region--padding);
}

.body {
	--n8n-dialog-body--padding-block-start: 0;
	--n8n-dialog-body--padding-block-end: 0;
	--n8n-dialog-body--padding-inline: 0;
	border-block: var(--border);
}

.modalLayout {
	display: flex;
	flex: 1 1 auto;
	overflow: hidden;
}

.sidebar {
	display: flex;
	flex: 0 0 calc(var(--spacing--4xl) + var(--spacing--3xl));
	flex-direction: column;
	min-height: 0;
	overflow: auto;
	padding: var(--spacing--xs);
	border-inline-end: var(--border);

	ul {
		padding: 0 !important;
	}
}

.contentArea {
	flex: 1 1 auto;
	overflow: auto;
	padding: var(--n8n-dialog-region--padding, var(--spacing--md));
}

.cardTitle {
	font-size: 14px;
	font-weight: var(--font-weight--medium);
}

.destinationInfo {
	display: flex;
	flex: 1 1 auto;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
	overflow: hidden;
}

.typeName {
	margin: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.destinationActions {
	display: flex;
	flex-direction: row;
	align-items: center;
	flex-shrink: 0;
	gap: var(--spacing--2xs);
}
</style>

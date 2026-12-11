<script setup lang="ts">
import { computed } from 'vue';
import { I18nT } from 'vue-i18n';
import isEmpty from 'lodash/isEmpty';
import {
	NodeHelpers,
	type INodeProperties,
	type INodeTypeDescription,
	type NodeParameterValueType,
} from 'n8n-workflow';
import {
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nInlineAskAssistantButton,
	N8nLink,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import type { INodeUi } from '@/Interface';
import {
	CODE_NODE_TYPE,
	HTTP_REQUEST_NODE_TYPE,
	IF_NODE_TYPE,
	MERGE_NODE_TYPE,
	RESPOND_TO_WEBHOOK_NODE_TYPE,
	SCHEDULE_TRIGGER_NODE_TYPE,
	SET_NODE_TYPE,
	SWITCH_NODE_TYPE,
	WAIT_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
} from '@/app/constants';
import { useEditorContext } from '@/app/composables/useEditorContext';
import { useInstanceAiEditorCapability } from '@/app/composables/useInstanceAiEditorCapability';
import { useNodeDocsUrl } from '@/app/composables/useNodeDocsUrl';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { MASK } from '@/app/utils/maskSecret';
import { getInactiveCredentials } from '@/app/utils/nodeTypesUtils';
import type { NodeVersionChange } from '@/features/ndv/shared/ndv.types';
import {
	buildVersionChangeAssistantMessage,
	collectPasswordNames,
	formatVersionChangeValue,
} from '@/features/ndv/settings/nodeVersionPicker.utils';

// Node types with version notes in the docs, mapped to the notes subpage ('' = on the node page).
// Hardcoded until node definition files carry version data.
const VERSION_NOTES_PATH: Record<string, string> = {
	[HTTP_REQUEST_NODE_TYPE]: 'version-history',
	[CODE_NODE_TYPE]: '',
	[IF_NODE_TYPE]: '',
	[MERGE_NODE_TYPE]: '',
	[RESPOND_TO_WEBHOOK_NODE_TYPE]: '',
	[SCHEDULE_TRIGGER_NODE_TYPE]: '',
	[SET_NODE_TYPE]: '',
	[SWITCH_NODE_TYPE]: '',
	[WAIT_NODE_TYPE]: '',
	[WEBHOOK_NODE_TYPE]: '',
};

const props = defineProps<{
	node: INodeUi;
	nodeType: INodeTypeDescription;
	change: NodeVersionChange;
	canUndo?: boolean;
}>();

const emit = defineEmits<{ undo: [] }>();

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();
const settingsStore = useSettingsStore();
const { instanceAi } = useEditorContext();
const instanceAiCapability = useInstanceAiEditorCapability();
const instanceAiReady = useInstanceAiReady();
const { docsUrl } = useNodeDocsUrl({ nodeType: () => props.nodeType });

const versionNotesUrl = computed(() => {
	const path = VERSION_NOTES_PATH[props.node.type];
	if (path === undefined || !docsUrl.value) return undefined;

	const url = new URL(docsUrl.value);
	url.pathname += path;
	url.searchParams.set('utm_medium', 'node_version_change_banner');
	url.hash = `node-version-${props.node.typeVersion}`;
	return url.toString();
});

// The stored issues are empty for a disabled node, but its fields are still highlighted.
const issues = computed(() =>
	NodeHelpers.getNodeParametersIssues(
		props.nodeType.properties,
		{ ...props.node, disabled: false },
		props.nodeType,
	),
);
const hasIssues = computed(() => issues.value !== null);

// An issue key holds only the bare name of a nested field, so it can't tell two collections that
// share a field name apart. Check each top-level parameter on its own to name the one that fails.
const needsAttentionLabels = computed(() => [
	...new Set(
		props.nodeType.properties
			.filter(
				(property) =>
					NodeHelpers.getNodeParametersIssues(
						[property],
						{ ...props.node, disabled: false },
						props.nodeType,
					)?.parameters,
			)
			.map(({ displayName }) => displayName),
	),
]);

// The entry stays on the node, so the line clears when the node uses the type again.
const unusedCredentials = computed(() => {
	const inactive = getInactiveCredentials(props.node, props.nodeType);

	return props.change.droppedCredentials
		.filter((type) => inactive.includes(type))
		.map((type) => ({ type, name: props.node.credentials?.[type]?.name ?? type }));
});

const isDanger = computed(() => hasIssues.value || unusedCredentials.value.length > 0);

const oldType = computed(() =>
	nodeTypesStore.getNodeType(props.node.type, props.change.fromVersion),
);
const oldProperties = computed(() => oldType.value?.properties ?? []);

function format(
	value: NodeParameterValueType,
	path: Array<string | number>,
	properties: INodeProperties[],
	passwordNames = new Set<string>(),
) {
	if (path.length === 1 && typeof value === 'boolean') {
		return i18n.baseText(
			value ? 'nodeSettings.versionChange.on' : 'nodeSettings.versionChange.off',
		);
	}

	return formatVersionChangeValue(value, path, properties, passwordNames);
}

// An empty value gives the user nothing to set again, so the banner leaves it out.
const isBlank = (value: NodeParameterValueType) =>
	value === '' ||
	value === null ||
	value === undefined ||
	(typeof value === 'object' && isEmpty(value));

const setAsideRows = computed(() => {
	// A parameter that is a password in either version is masked.
	const passwordNames = collectPasswordNames([
		...oldProperties.value,
		...props.nodeType.properties,
	]);

	return props.change.setAside
		.filter(({ value }) => !isBlank(value))
		.map(({ name, path, displayName, value }) => ({
			name,
			// Two nested values can share a label, so a nested row shows its full name.
			label: path.length === 1 ? displayName : name,
			// Without the old description, the password parameters are unknown.
			value: oldType.value ? format(value, path, oldProperties.value, passwordNames) : MASK,
		}));
});

// The button helps with a field that needs a value and with values that did not carry over.
// The message carries parameter values, so it obeys the data sharing setting.
// Before the Assistant setup is complete, the hand-off opens the setup and drops the message.
const canFixWithAssistant = computed(
	() =>
		(hasIssues.value || setAsideRows.value.length > 0) &&
		instanceAi.value &&
		instanceAiReady.value &&
		settingsStore.isAiDataSharingEnabled &&
		!!instanceAiCapability.openWorkflow,
);

const changedDefaultRows = computed(() => {
	// A parameter that is a password in either version is masked on both sides.
	const passwordNames = collectPasswordNames([
		...oldProperties.value,
		...props.nodeType.properties,
	]);

	return props.change.changedDefaults.map(({ name, displayName, oldDefault, newDefault }) => ({
		name,
		label: displayName,
		oldValue: format(oldDefault, [name], oldProperties.value, passwordNames),
		newValue: format(newDefault, [name], props.nodeType.properties, passwordNames),
	}));
});

let isHandingOff = false;

async function onFixWithAssistantClick() {
	// The hand-off saves the workflow first, so a second click must not start a second thread.
	if (isHandingOff) return;
	isHandingOff = true;
	try {
		await instanceAiCapability.openWorkflow?.('node_version_banner', {
			message: buildVersionChangeAssistantMessage({
				nodeName: props.node.name,
				fromVersion: props.change.fromVersion,
				toVersion: props.node.typeVersion,
				needsAttention: needsAttentionLabels.value,
				setAside: setAsideRows.value,
				changedDefaults: changedDefaultRows.value,
			}),
			prefillType: 'handoff_node_version_change',
		});
	} finally {
		isHandingOff = false;
	}
}
// "All parameters are set" would contradict the values that did not carry over.
const headlineKey = computed(() => {
	if (hasIssues.value) return 'nodeSettings.versionChange.setHighlighted';
	if (unusedCredentials.value.length > 0) return 'nodeSettings.versionChange.setAuthentication';
	return setAsideRows.value.length > 0
		? 'nodeSettings.versionChange.updated'
		: 'nodeSettings.versionChange.allSet';
});
</script>

<template>
	<N8nCallout
		:theme="isDanger ? 'danger' : 'success'"
		iconless
		aria-atomic="false"
		data-test-id="node-version-change-banner"
	>
		<div :class="$style.content">
			<N8nIcon
				:icon="isDanger ? 'triangle-alert' : 'circle-check'"
				:class="[$style.icon, isDanger ? $style.dangerIcon : $style.successIcon]"
			/>
			<div :class="$style.body">
				<div :class="$style.headline">
					<div>
						{{ i18n.baseText(headlineKey, { interpolate: { version: String(node.typeVersion) } }) }}
					</div>
					<div v-if="canUndo || canFixWithAssistant" :class="$style.actions">
						<N8nButton
							v-if="canUndo"
							variant="outline"
							size="xsmall"
							:aria-label="i18n.baseText('nodeSettings.versionChange.undoAriaLabel')"
							data-test-id="node-version-change-undo"
							@click="emit('undo')"
						>
							<N8nIcon icon="undo-2" size="xsmall" />
							{{ i18n.baseText('nodeSettings.versionChange.undo') }}
						</N8nButton>
						<div v-if="canFixWithAssistant" data-test-id="node-version-change-fix-with-assistant">
							<N8nInlineAskAssistantButton
								:label="i18n.baseText('nodeSettings.versionChange.fixWithAssistant')"
								@click="onFixWithAssistantClick"
							/>
						</div>
					</div>
				</div>

				<details
					v-if="needsAttentionLabels.length > 0"
					:class="$style.bucket"
					data-test-id="node-version-change-needs-attention"
				>
					<summary :class="$style.summary">
						{{
							i18n.baseText('nodeSettings.versionChange.needsAttention.summary', {
								adjustToNumber: needsAttentionLabels.length,
								interpolate: { count: needsAttentionLabels.length },
							})
						}}
						<N8nIcon icon="chevron-down" size="small" :class="$style.chevron" />
					</summary>
					<ul :class="$style.rows" role="list">
						<li v-for="label in needsAttentionLabels" :key="label" :class="$style.row">
							<span>{{ label }}</span>
						</li>
					</ul>
				</details>

				<details
					v-if="setAsideRows.length > 0"
					:class="$style.bucket"
					data-test-id="node-version-change-set-aside"
				>
					<summary :class="$style.summary">
						{{
							i18n.baseText('nodeSettings.versionChange.setAside.summary', {
								adjustToNumber: setAsideRows.length,
								interpolate: { count: setAsideRows.length },
							})
						}}
						<N8nIcon icon="chevron-down" size="small" :class="$style.chevron" />
					</summary>
					<ul :class="$style.rows" role="list">
						<li v-for="row in setAsideRows" :key="row.name" :class="$style.row">
							<span>{{ row.label }}</span>
							<span :class="$style.chip">{{ row.value }}</span>
						</li>
					</ul>
				</details>

				<details
					v-if="changedDefaultRows.length > 0"
					:class="$style.bucket"
					data-test-id="node-version-change-defaults"
				>
					<summary :class="$style.summary">
						{{
							i18n.baseText('nodeSettings.versionChange.changedDefaults.summary', {
								adjustToNumber: changedDefaultRows.length,
								interpolate: { count: changedDefaultRows.length },
							})
						}}
						<N8nIcon icon="chevron-down" size="small" :class="$style.chevron" />
					</summary>
					<ul :class="$style.rows" role="list">
						<li v-for="row in changedDefaultRows" :key="row.name" :class="$style.row">
							<span>{{ row.label }}</span>
							<span :class="$style.chip">{{ row.oldValue }}</span>
							<span>→</span>
							<span :class="$style.chip">{{ row.newValue }}</span>
						</li>
					</ul>
				</details>

				<details
					v-if="change.removedConnections.length > 0"
					:class="$style.bucket"
					data-test-id="node-version-change-connections"
				>
					<summary :class="$style.summary">
						{{
							i18n.baseText('nodeSettings.versionChange.removedConnections.summary', {
								adjustToNumber: change.removedConnections.length,
								interpolate: { count: change.removedConnections.length },
							})
						}}
						<N8nIcon icon="chevron-down" size="small" :class="$style.chevron" />
					</summary>
					<ul :class="$style.rows" role="list">
						<li v-for="(pair, index) in change.removedConnections" :key="index" :class="$style.row">
							<span>{{ pair[0].node }}</span>
							<span>→</span>
							<span>{{ pair[1].node }}</span>
						</li>
					</ul>
				</details>

				<div
					v-for="credential in unusedCredentials"
					:key="credential.type"
					data-test-id="node-version-change-unused-credential"
				>
					<I18nT keypath="nodeSettings.versionChange.unusedCredential" tag="span" scope="global">
						<template #name>
							<span :class="$style.chip">{{ credential.name }}</span>
						</template>
					</I18nT>
				</div>

				<div :class="$style.hint">
					{{ i18n.baseText('nodeSettings.versionChange.behavior') }}
					<N8nLink
						v-if="versionNotesUrl"
						:to="versionNotesUrl"
						theme="secondary"
						size="small"
						new-window
						data-test-id="node-version-change-notes-link"
					>
						{{ i18n.baseText('nodeSettings.versionChange.readWhatChanged') }}
					</N8nLink>
				</div>
			</div>
		</div>
	</N8nCallout>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/_focus.scss' as focus;

.content {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--2xs);
}

.headline {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--spacing--2xs);
}

.actions {
	display: flex;
	flex: none;
	gap: var(--spacing--2xs);
}

.icon {
	flex: none;
	margin-top: var(--spacing--5xs);
}

.dangerIcon {
	color: var(--callout--icon-color--danger);
}

.successIcon {
	color: var(--callout--icon-color--success);
}

.body {
	display: flex;
	flex-direction: column;
	flex: 1;
	gap: var(--spacing--3xs);
	min-width: 0;
	line-height: var(--line-height--md);
}

.summary {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	width: fit-content;
	cursor: pointer;
	text-decoration: underline;
	list-style: none;

	&::-webkit-details-marker {
		display: none;
	}

	@include focus.focus-visible-ring;
}

.chevron {
	.bucket[open] & {
		transform: rotate(180deg);
	}
}

.hint {
	opacity: 0.8;
}

.rows {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	margin-top: var(--spacing--3xs);
	list-style: none;
}

.row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
	overflow-wrap: anywhere;
}

.chip {
	padding: 0 var(--spacing--3xs);
	border: var(--border);
	border-radius: var(--radius);
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--2xs);
	overflow-wrap: anywhere;
}
</style>

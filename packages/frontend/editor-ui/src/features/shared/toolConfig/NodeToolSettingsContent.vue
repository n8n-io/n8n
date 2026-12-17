<script setup lang="ts">
/**
 * Shared "configure a node-as-tool" form.
 *
 * Renders a two-sub-tab view (Parameters + node Settings) over an `INode`,
 * wired to `ParameterInputList` + `NodeCredentials`. Emits validity and name
 * changes so any container (Chat Hub modal, Agents modal, etc.) can drive a
 * Save/Cancel footer.
 *
 * Context marker: we provide `ChatHubToolContextKey` here so the parameter
 * form suppresses features that don't apply when a node is being configured
 * as an LLM tool outside a workflow canvas (see `ParameterOptions`,
 * `ParameterInputFull`). The key name is historical — treat it as the
 * "node-as-tool config" marker; it applies equally to Chat Hub and Agents.
 */
import { mapCurlParametersForNode } from '@/app/utils/curlImport.utils';
import { useNodeHelpers } from '@/app/composables/useNodeHelpers';
import { importCurlEventBus } from '@/app/event-bus';
import { setParameterValue } from '@/app/utils/parameterUtils';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useNodeTypesLoad } from '@/app/composables/useNodeTypesLoad';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import NodeCredentials from '@/features/credentials/components/NodeCredentials.vue';
import ParameterInputList from '@/features/ndv/parameters/components/ParameterInputList.vue';
import {
	collectParametersByTab,
	createCommonNodeSettings,
	removeMismatchedOptionValues,
	resetValuesOfChangedShape,
} from '@/features/ndv/shared/ndv.utils';
import { omitOperationOptions } from '@/features/shared/toolConfig/toolConfig.utils';
import type {
	CurlToJSONResponse,
	INodeUpdatePropertiesInformation,
	ITab,
	IUpdateInformation,
} from '@/Interface';
import { N8nSpinner, N8nTabs, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import {
	NodeHelpers,
	deepCopy,
	type INode,
	type INodeParameters,
	type Workflow,
} from 'n8n-workflow';
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue';
import {
	ChatHubToolContextKey,
	ExpressionLocalResolveContextSymbol,
	ToolConfigCredentialSelectedKey,
	WorkflowDocumentStoreKey,
} from '@/app/constants';
import { HTTP_REQUEST_NODE_TYPE, HTTP_REQUEST_TOOL_NODE_TYPE } from '@/app/constants/nodeTypes';
import type { ExpressionLocalResolveContext } from '@/app/types/expressions';
import useEnvironmentsStore from '@/features/settings/environments.ee/environments.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import {
	createWorkflowDocumentId,
	disposeWorkflowDocumentStore,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { disposeNDVStore, useNDVStore } from '@/features/ndv/shared/ndv.store';

export type ToolSettingsTab = 'params' | 'settings';

const props = defineProps<{
	initialNode: INode;
	existingToolNames?: string[];
	hideAskAssistant?: boolean;
	projectId?: string;
	forAgent?: boolean;
	/** Resource/operation option values to hide from the form (e.g. operations the hosting runtime cannot execute). */
	hiddenOperations?: readonly string[];
	/** `authentication` option values that the hosting runtime cannot use. */
	hiddenAuthentications?: readonly string[];
	/** Parameter names owned by the hosting surface instead of the node form. */
	hiddenParameters?: readonly string[];
	parameterIssues?: Record<string, string[]>;
	fromAiDisabledParameters?: string[];
	/** Keeps standalone Agent tool parameters resolvable through the scoped NDV store. */
	syncNodeToNdv?: boolean;
	readOnly?: boolean;
	/** The host renders the tab bar when it supplies the active tab. */
	activeTab?: ToolSettingsTab;
}>();

const emit = defineEmits<{
	'update:valid': [isValid: boolean];
	'update:node-name': [name: string];
	'update:node': [node: INode];
}>();

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();
const credentialsStore = useCredentialsStore();
const projectsStore = useProjectsStore();
const nodeHelpers = useNodeHelpers();
const environmentsStore = useEnvironmentsStore();
const settingsStore = useSettingsStore();

const node = shallowRef<INode | null>(props.initialNode);
// The defaults come from the node type. Fill them one time, after the node types load.
const { isLoading: nodeTypesLoading } = useNodeTypesLoad();
const userEditedName = ref(false);

const existingToolNames = computed(() => props.existingToolNames ?? []);
// `props.projectId` can be an empty string when the agent scope id has not
// resolved yet (see `useAgentScopeProjectId`), so fall back with `||` rather
// than `??` — otherwise the empty string sticks and the credential fetch below
// is skipped on first open.
const credentialProjectId = computed(() => props.projectId || projectsStore.personalProject?.id);

const nodeTypeDescription = computed(() => {
	if (!props.initialNode) {
		return null;
	}
	const description = nodeTypesStore.getNodeType(props.initialNode.type);
	if (!description) return null;

	const withoutHiddenOperations = props.hiddenOperations?.length
		? omitOperationOptions(description, props.hiddenOperations)
		: description;
	const withFilteredOperations = props.hiddenAuthentications?.length
		? omitOperationOptions(withoutHiddenOperations, props.hiddenAuthentications, ['authentication'])
		: withoutHiddenOperations;
	if (!props.hiddenParameters?.length) return withFilteredOperations;

	const hiddenParameters = new Set(props.hiddenParameters);
	return {
		...withFilteredOperations,
		properties: withFilteredOperations.properties.filter(
			(parameter) => !hiddenParameters.has(parameter.name),
		),
	};
});

const localTab = ref<ToolSettingsTab>('params');
const selectedTab = computed(() => props.activeTab ?? localTab.value);

const parametersByTab = computed(() =>
	collectParametersByTab(nodeTypeDescription.value?.properties ?? [], false),
);

const hasSettings = computed(
	() => nodeSettings.value.length > 0 || parametersByTab.value.settings.length > 0,
);

const tabOptions = computed<Array<ITab<ToolSettingsTab>>>(() => {
	const tabs: Array<ITab<ToolSettingsTab>> = [
		{ label: i18n.baseText('nodeSettings.parameters'), value: 'params' },
	];
	if (hasSettings.value) {
		tabs.push({ label: i18n.baseText('nodeSettings.settings'), value: 'settings' });
	}
	return tabs;
});

const nodeSettings = computed(() =>
	createCommonNodeSettings(
		true,
		i18n.baseText.bind(i18n),
		settingsStore.isOtelCustomSpanAttributesEnabled,
	).filter((s) => s.name !== 'notes' && s.name !== 'notesInFlow'),
);

const settingsNodeValues = computed<INodeParameters>(() => {
	if (!node.value) return { parameters: {} };
	return {
		parameters: deepCopy(node.value.parameters),
		customTelemetryTags: deepCopy(node.value.customTelemetryTags ?? {}),
	};
});

const showNoParametersNotice = computed(
	() => parametersByTab.value.params.filter((item) => item.type !== 'notice').length === 0,
);

const hasParameterIssues = computed(() => {
	if (!nodeTypeDescription.value || !node.value) {
		return false;
	}

	const parameterIssues = NodeHelpers.getNodeParametersIssues(
		nodeTypeDescription.value.properties,
		node.value,
		nodeTypeDescription.value,
	);

	return parameterIssues !== null && Object.keys(parameterIssues.parameters ?? {}).length > 0;
});

const hasCredentialIssues = computed(() => {
	if (!nodeTypeDescription.value || !node.value) {
		return false;
	}

	const credentialIssues = nodeHelpers.getNodeIssues(
		nodeTypeDescription.value,
		node.value,
		{ getNode: () => node.value } as unknown as Workflow,
		['parameters', 'typeUnknown', 'input'],
	);

	return Object.keys(credentialIssues?.credentials ?? {}).length > 0;
});

// The tool document has a local key and no saved workflow ID.
const toolWorkflowDocumentId = createWorkflowDocumentId('', 'node-tool-workflow');
const toolWorkflowStore = useWorkflowDocumentStore(toolWorkflowDocumentId);
const toolNdvStore = useNDVStore(toolWorkflowDocumentId);
const workflowDocumentStore = computed(() => toolWorkflowStore);

watch(
	node,
	(currentNode) => {
		if (currentNode) {
			toolWorkflowStore.setNodes([currentNode]);
			if (props.syncNodeToNdv) {
				toolNdvStore.setActiveNodeName(currentNode.name, 'other');
			}
		}
	},
	{ immediate: true },
);

const expressionResolveCtx = computed<ExpressionLocalResolveContext | undefined>(() => {
	if (!node.value) return undefined;

	return {
		localResolve: true,
		envVars: environmentsStore.variablesAsObject,
		nodeName: node.value.name,
		additionalKeys: {},
		inputNode: undefined,
	};
});

// Agents cannot use personal credentials yet. A saved selection that the
// agent-scoped fetch no longer returns must block saving.
const agentCredentialsLoaded = ref(false);
const hasUnavailableAgentCredential = computed(() => {
	if (!props.forAgent || !agentCredentialsLoaded.value) return false;
	return Object.values(node.value?.credentials ?? {}).some(
		(credential) => credential.id && !credentialsStore.getUsableCredentialById(credential.id),
	);
});

const isValid = computed(() => {
	// Without the node type, the parameters can't be checked and have no defaults yet.
	return (
		!nodeTypesLoading.value &&
		node.value?.name &&
		!hasParameterIssues.value &&
		!hasCredentialIssues.value &&
		!hasUnavailableAgentCredential.value
	);
});

// Provide expression resolve context for dynamic parameter loading
provide(ExpressionLocalResolveContextSymbol, expressionResolveCtx);
provide(WorkflowDocumentStoreKey, workflowDocumentStore);
provide(ChatHubToolContextKey, true);

function makeUniqueName(baseName: string, existingNames: string[]): string {
	if (!existingNames.includes(baseName)) return baseName;
	let counter = 1;
	while (existingNames.includes(`${baseName} (${counter})`)) {
		counter++;
	}
	return `${baseName} (${counter})`;
}

function handleImportCurlParameters(curlParameters: CurlToJSONResponse) {
	if (
		!node.value ||
		props.readOnly ||
		(node.value.type !== HTTP_REQUEST_NODE_TYPE && node.value.type !== HTTP_REQUEST_TOOL_NODE_TYPE)
	) {
		return;
	}

	const nodeType = nodeTypeDescription.value;
	const mapped = mapCurlParametersForNode(curlParameters, node.value);
	const parameters: INodeParameters = deepCopy(node.value.parameters);

	for (const [key, value] of Object.entries(mapped)) {
		const paramPath = key.startsWith('parameters.') ? key.slice('parameters.'.length) : key;
		setParameterValue(parameters, paramPath, value);
	}

	const nextParameters = nodeType
		? (NodeHelpers.getNodeParameters(
				nodeType.properties,
				parameters,
				true,
				false,
				node.value,
				nodeType,
			) ?? parameters)
		: parameters;

	node.value = {
		...node.value,
		parameters: nextParameters,
	};
}

function handleChangeParameter(updateData: IUpdateInformation) {
	if (!node.value) return;

	const nodeType = nodeTypeDescription.value;
	if (!nodeType) {
		const newParameters = deepCopy(node.value.parameters);
		setParameterValue(newParameters, updateData.name, updateData.value);
		node.value = { ...node.value, parameters: newParameters };
		return;
	}

	// Re-derive parameters the same way the NDV does (see
	// `useNodeSettingsParameters.updateNodeParameter`): strip to user-set values,
	// apply the change, drop options and same-named values that no longer match,
	// then refill defaults.
	// This resets a dependent param (e.g. `operation`) to the new resource's
	// default when `resource` changes, instead of keeping a stale selection.
	let parameters =
		NodeHelpers.getNodeParameters(
			nodeType.properties,
			node.value.parameters,
			false,
			false,
			node.value,
			nodeType,
		) ?? {};
	parameters = deepCopy(parameters);

	setParameterValue(parameters, updateData.name, updateData.value);
	if (updateData.value !== undefined) {
		// `removeMismatchedOptionValues` keys off the changed param's `name` only;
		// its `value` field is unused, so `null` keeps the call type-clean.
		removeMismatchedOptionValues(nodeType, node.value.typeVersion, parameters, {
			name: updateData.name,
			value: null,
		});
	}

	parameters = resetValuesOfChangedShape(nodeType, node.value, parameters, [updateData.name]);

	const newParameters =
		NodeHelpers.getNodeParameters(
			nodeType.properties,
			parameters,
			true,
			false,
			node.value,
			nodeType,
		) ?? parameters;

	node.value = {
		...node.value,
		parameters: newParameters,
	};
}

function handleChangeSettingsValue(updateData: IUpdateInformation) {
	if (!node.value) return;
	if (updateData.name.startsWith('parameters.')) {
		const paramName = updateData.name.slice('parameters.'.length);
		const newParameters = deepCopy(node.value.parameters);
		setParameterValue(newParameters, paramName, updateData.value);
		node.value = {
			...node.value,
			parameters: newParameters,
		};
	} else if (updateData.name.includes('.') || updateData.name.includes('[')) {
		const newNode = deepCopy(node.value);
		setParameterValue(newNode as unknown as INodeParameters, updateData.name, updateData.value);

		if (newNode.customTelemetryTags?.tag?.length === 0) {
			newNode.customTelemetryTags = {};
		}

		node.value = newNode;
	} else {
		node.value = { ...node.value, [updateData.name]: updateData.value };
	}
}

function handleChangeCredential(updateData: INodeUpdatePropertiesInformation) {
	if (node.value) {
		node.value = {
			...node.value,
			...updateData.properties,
		};
	}
}

// CredentialsSelect → ParameterInput writes the document store only; this
// keeps the local draft (isValid / save payload) in sync.
provide(ToolConfigCredentialSelectedKey, handleChangeCredential);

function handleChangeName(name: string) {
	if (node.value) {
		userEditedName.value = true;
		node.value = { ...node.value, name };
	}
}

watch(
	() => [props.initialNode, nodeTypesLoading.value] as const,
	([initialNode, loading]) => {
		if (loading) return;
		if (initialNode) {
			const uniqueName = makeUniqueName(initialNode.name, existingToolNames.value);
			let nodeData =
				uniqueName !== initialNode.name ? { ...initialNode, name: uniqueName } : initialNode;

			// Initialize parameters with defaults if node type is available
			if (nodeTypeDescription.value) {
				const defaultParameters = NodeHelpers.getNodeParameters(
					nodeTypeDescription.value.properties ?? [],
					nodeData.parameters ?? {},
					true, // returnDefaults: include all default values
					false, // returnNoneDisplayed: exclude hidden parameters
					nodeData,
					nodeTypeDescription.value,
				);

				nodeData = {
					...nodeData,
					parameters: defaultParameters ?? {},
				};

				// Determine if the name is still a default (not user-edited).
				// Check both isDefaultNodeName and displayName since tool variants
				// set the initial name from displayName ("Airtable Tool")
				// while defaults.name stays as the base ("Airtable").
				const nameForCheck = nodeData.name.replace(/ \(\d+\)$/, '');
				userEditedName.value = !(
					NodeHelpers.isDefaultNodeName(
						nameForCheck,
						nodeTypeDescription.value,
						nodeData.parameters,
					) || nameForCheck === nodeTypeDescription.value.displayName
				);

				// Generate resource/operation-based automatic name for non-edited names
				if (!userEditedName.value) {
					const newName = NodeHelpers.makeNodeName(
						nodeData.parameters ?? {},
						nodeTypeDescription.value,
					);
					if (newName && newName !== nameForCheck) {
						nodeData = {
							...nodeData,
							name: makeUniqueName(newName, existingToolNames.value),
						};
					}
				}
			}

			node.value = nodeData;
		} else {
			node.value = initialNode;
			userEditedName.value = false;
		}
	},
	{ immediate: true },
);

// Auto-rename when resource/operation changes (if user hasn't manually edited)
watch(
	() => [node.value?.parameters?.resource, node.value?.parameters?.operation],
	() => {
		if (userEditedName.value || !node.value || !nodeTypeDescription.value) return;

		const newName = NodeHelpers.makeNodeName(node.value.parameters, nodeTypeDescription.value);
		if (newName) {
			const uniqueName = makeUniqueName(newName, existingToolNames.value);
			if (uniqueName !== node.value.name) {
				node.value = { ...node.value, name: uniqueName };
			}
		}
	},
);

// Emit validity and name changes
watch(isValid, (val) => {
	emit('update:valid', !!val);
});

watch(
	node,
	(updatedNode) => {
		if (updatedNode) {
			emit('update:node', updatedNode);
		}
	},
	{ immediate: true },
);

watch(
	() => node.value?.name,
	(name) => {
		if (name) {
			emit('update:node-name', name);
		}
	},
);

onMounted(async () => {
	importCurlEventBus.on('setHttpNodeParameters', handleImportCurlParameters);

	// Emit initial values
	emit('update:valid', !!isValid.value);
	if (node.value?.name) {
		emit('update:node-name', node.value.name);
	}

	// Set project context for dynamic parameter loading and credential creation.
	if (props.projectId) {
		await projectsStore.fetchAndSetProject(props.projectId);
	} else {
		// No usable project scope was provided (the agent scope id can resolve to
		// '' before project state loads). Ensure the personal project is loaded so
		// the credential fetch below has a real scope on first open.
		if (!projectsStore.personalProject) {
			await projectsStore.getPersonalProject();
		}
		if (projectsStore.personalProject) {
			projectsStore.setCurrentProject(projectsStore.personalProject);
		}
	}

	// Ensure credentials are loaded for the credentials selector to work.
	// Always refresh for the resolved project context so previously loaded
	// credentials from another project do not bleed into this tool config.
	const projectId = credentialProjectId.value;
	if (projectId) {
		await Promise.all([
			credentialsStore.fetchCredentialTypes(false),
			credentialsStore.fetchUsableCredentials({
				projectId,
				...(props.forAgent ? { forAgent: true } : {}),
			}),
		]);
		agentCredentialsLoaded.value = true;
	}
});

onBeforeUnmount(() => {
	importCurlEventBus.off('setHttpNodeParameters', handleImportCurlParameters);

	// Clear current project to avoid side effects
	projectsStore.setCurrentProject(null);

	// Dispose the scoped document store and the NDV store its descendants
	// materialize — Pinia stores are not freed on unmount. The doc id is a
	// constant and only one tool-config host is mounted at a time.
	const documentStore = workflowDocumentStore.value;
	disposeNDVStore(toolNdvStore);
	disposeWorkflowDocumentStore(documentStore);
});

defineExpose({ node, isValid, nodeTypeDescription, handleChangeName, tabOptions });
</script>

<template>
	<div :class="$style.container">
		<N8nTabs
			v-if="props.activeTab === undefined && tabOptions.length > 1"
			:model-value="localTab"
			:options="tabOptions"
			:class="$style.tabs"
			@update:model-value="localTab = $event"
		/>

		<div v-if="nodeTypesLoading" :class="$style.loading" data-test-id="tool-settings-loading">
			<N8nSpinner type="dots" size="large" />
		</div>
		<div v-else :class="$style.tabContent">
			<!-- Parameters Tab -->
			<div v-show="selectedTab === 'params'">
				<ParameterInputList
					v-if="node"
					:parameters="parametersByTab.params"
					:hide-delete="true"
					:node-values="node.parameters"
					:is-read-only="props.readOnly"
					:node="node"
					:parameter-issues="props.parameterIssues"
					:from-ai-disabled-parameters="props.fromAiDisabledParameters"
					@value-changed="handleChangeParameter"
				>
					<NodeCredentials
						:node="node"
						:readonly="props.readOnly"
						:show-all="true"
						:project-id="credentialProjectId"
						:for-agent="props.forAgent"
						:hide-issues="false"
						:hide-ask-assistant="props.hideAskAssistant"
						:skip-credentials-fetch="true"
						@credential-selected="handleChangeCredential"
						@value-changed="handleChangeParameter"
					/>
					<div v-if="$slots.commonSettings" :class="$style.commonSettings">
						<slot name="commonSettings" />
					</div>
				</ParameterInputList>
				<div v-if="showNoParametersNotice" :class="$style.noParameters">
					<N8nText>
						{{ i18n.baseText('nodeSettings.thisNodeDoesNotHaveAnyParameters') }}
					</N8nText>
				</div>
			</div>

			<!-- Settings Tab -->
			<div v-show="selectedTab === 'settings'">
				<ParameterInputList
					v-if="node && parametersByTab.settings.length > 0"
					:parameters="parametersByTab.settings"
					:node-values="settingsNodeValues"
					:is-read-only="props.readOnly"
					:hide-delete="true"
					path="parameters"
					:node="node"
					@value-changed="handleChangeSettingsValue"
				/>
				<ParameterInputList
					v-if="node"
					:parameters="nodeSettings"
					:hide-delete="true"
					:node-values="settingsNodeValues"
					:is-read-only="props.readOnly"
					path=""
					:node="node"
					@value-changed="handleChangeSettingsValue"
				/>
			</div>
		</div>
	</div>
</template>

<style lang="scss" module>
.container {
	display: flex;
	flex-direction: column;
	overflow: hidden;
	flex: 1;
	min-height: 0;
}

.tabs {
	flex-shrink: 0;
	margin-bottom: var(--spacing--xs);
	padding-right: var(--spacing--lg);
}

.tabContent {
	flex: 1;
	overflow-y: auto;
	min-height: 0;
	padding-right: var(--spacing--lg);
}

.loading {
	display: flex;
	align-items: center;
	justify-content: center;
	padding: var(--spacing--xl);
}

.noParameters {
	margin-top: var(--spacing--xs);
}

.commonSettings {
	margin-top: var(--spacing--xs);
}
</style>

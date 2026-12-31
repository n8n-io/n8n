<script setup lang="ts">
import type {
	CurlToJSONResponse,
	INodeUi,
	INodeUpdatePropertiesInformation,
	IUpdateInformation,
} from '@/Interface';
import type {
	INodeCredentialDescription,
	INodeParameters,
	NodeConnectionType,
	NodeParameterValue,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeHelpers, deepCopy, isCommunityPackageName } from 'n8n-workflow';
import {
	computed,
	inject,
	onBeforeUnmount,
	onMounted,
	provide,
	ref,
	useTemplateRef,
	watch,
} from 'vue';

import { BASE_NODE_SURVEY_URL, NodeVersionNewParameterKey } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';

import NDVSubConnections from '@/features/ndv/panel/components/NDVSubConnections.vue';
import NodeCredentials from '@/features/credentials/components/NodeCredentials.vue';
import NodeSettingsHeader from './NodeSettingsHeader.vue';
import NodeVersionChangeBanner from './NodeVersionChangeBanner.vue';
import NodeVersionPicker from './NodeVersionPicker.vue';
import NodeWebhooks from './NodeWebhooks.vue';
import ParameterInputList from '@/features/ndv/parameters/components/ParameterInputList.vue';
import AgentNdvInlineControls from '@/features/ndv/agents/components/AgentNdvInlineControls.vue';
import AgentNdvReferencedSummary from '@/features/ndv/agents/components/AgentNdvReferencedSummary.vue';
import { NdvAgentConfigKey } from '@/features/ndv/agents/composables/useNdvAgentConfig';
import { isAgentNodeV2 } from '@/features/agents/utils/agentNode';
import get from 'lodash/get';

import ExperimentalEmbeddedNdvHeader from '@/features/workflows/canvas/experimental/components/ExperimentalEmbeddedNdvHeader.vue';
import FreeAiCreditsCallout from '@/app/components/FreeAiCreditsCallout.vue';
import NodeActionsList from '@/app/components/NodeActionsList.vue';
import NodeSettingsInvalidNodeWarning from './NodeSettingsInvalidNodeWarning.vue';
import { useCanvasOperations } from '@/app/composables/useCanvasOperations';
import { useExternalHooks } from '@/app/composables/useExternalHooks';
import { useInstalledCommunityPackage } from '@/features/settings/communityNodes/composables/useInstalledCommunityPackage';
import { useNodeCredentialOptions } from '@/features/credentials/composables/useNodeCredentialOptions';
import { useNodeHelpers } from '@/app/composables/useNodeHelpers';
import {
	RestrictedNodePanel,
	RestrictedSubWorkflowCallout,
} from '@n8n/frontend-module-type-availability-policies';
import { useNodeSettingsParameters } from '@/features/ndv/settings/composables/useNodeSettingsParameters';
import { useNodeVersionPickerFlag } from '@/features/ndv/settings/composables/useNodeVersionPickerFlag';
import {
	getNewParameterPaths,
	isNewParameterPath,
	getLoadedNodeVersionChoices,
	getUnusedDroppedCredentials,
	getVisibleSetAside,
} from '@/features/ndv/settings/nodeVersionPicker.utils';
import { mapLegacyConnectionToCanvasConnection } from '@/features/workflows/canvas/canvas.utils';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mapCurlParametersForNode } from '@/app/utils/curlImport.utils';
import { importCurlEventBus } from '@/app/event-bus';
import { ndvEventBus } from '@/features/ndv/shared/ndv.eventBus';
import NodeStorageLimitCallout from '@/features/core/dataTable/components/NodeStorageLimitCallout.vue';
import { usePolicyViolationLabels } from '@/app/composables/usePolicyViolationLabels';
import { usePastRunNodeTypeRestriction } from '@/app/composables/usePastRunRestrictions';
import { ChangeNodeVersionCommand, RenameNodeCommand, snapshotNode } from '@/app/models/history';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useHistoryStore } from '@/app/stores/history.store';
import { injectNDVStore } from '@/features/ndv/shared/ndv.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import type { NodeSettingsTab } from '@/app/types/nodeSettings';
import {
	collectParametersByTab,
	collectSettings,
	createCommonNodeSettings,
	getNodeSettingsInitialValues,
	nameIsParameter,
} from '../../shared/ndv.utils';
import { useI18n } from '@n8n/i18n';
import type { EventBus } from '@n8n/utils/event-bus';
import { useResizeObserver } from '@vueuse/core';
import CommunityNodeFooter from '@/features/settings/communityNodes/components/nodeCreator/CommunityNodeFooter.vue';
import CommunityNodeUpdateInfo from '@/features/settings/communityNodes/components/nodeCreator/CommunityNodeUpdateInfo.vue';
import QuickConnectBanner from '@/features/credentials/quickConnect/components/QuickConnectBanner.vue';
import { useGatewayCreditsPromotion } from '@/features/credentials/gatewayCreditsPromotion/useGatewayCreditsPromotion';
import GatewayCreditsPromotion from '@/features/credentials/gatewayCreditsPromotion/GatewayCreditsPromotion.vue';
// Experiment cleanup (171_gateway_credits_adoption_nudges)
import ByokModelSuggestion from '@/experiments/byokModelSuggestions/components/ByokModelSuggestion.vue';
// EOF Experiment cleanup
import { useQuickConnect } from '@/features/credentials/quickConnect/composables/useQuickConnect';

import { N8nBlockUi, N8nCallout, N8nIcon, N8nNotice, N8nText } from '@n8n/design-system';
import { useRoute, useRouter } from 'vue-router';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowSaving } from '@/app/composables/useWorkflowSaving';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import { useEditorContext } from '@/app/composables/useEditorContext';

const props = withDefaults(
	defineProps<{
		eventBus?: EventBus;
		dragging: boolean;
		pushRef: string;
		readOnly: boolean;
		foreignCredentials: string[];
		blockUI: boolean;
		executable: boolean;
		inputSize?: number;
		activeNode?: INodeUi;
		isEmbeddedInCanvas?: boolean;
		subTitle?: string;
		extraTabsClassName?: string;
		extraParameterWrapperClassName?: string;
		hideExecute?: boolean;
		hideDocs?: boolean;
		hideSubConnections?: boolean;
	}>(),
	{
		inputSize: 0,
		activeNode: undefined,
		isEmbeddedInCanvas: false,
		subTitle: undefined,
		hideExecute: false,
		hideDocs: true,
		hideSubConnections: false,
	},
);

const emit = defineEmits<{
	stopExecution: [];
	valueChanged: [value: IUpdateInformation];
	switchSelectedNode: [nodeName: string];
	openConnectionNodeCreator: [
		nodeName: string,
		connectionType: NodeConnectionType,
		connectionIndex?: number,
	];
	activate: [];
	execute: [];
	replaceNode: [nodeId: string];
	captureWheelBody: [WheelEvent];
	dblclickHeader: [MouseEvent];
}>();

defineSlots<{ actions?: {} }>();

const nodeValues = ref<INodeParameters>(getNodeSettingsInitialValues());

const nodeTypesStore = useNodeTypesStore();
const ndvStore = injectNDVStore();
const workflowsListStore = useWorkflowsListStore();
const workflowDocumentStore = injectWorkflowDocumentStore();
const credentialsStore = useCredentialsStore();
const historyStore = useHistoryStore();
const { aiAssistant, instanceAi } = useEditorContext();
// Credential setup help has two backends: the legacy assistant (gated by
// `aiAssistant`) and Instance AI (gated by the `instanceAi` editor feature, so a
// host can turn it off per editor). Hide the help entry only when neither is
// available.
const hideCredentialHelp = computed(() => !aiAssistant.value && !instanceAi.value);

const telemetry = useTelemetry();
const nodeHelpers = useNodeHelpers();
const externalHooks = useExternalHooks();
const i18n = useI18n();
const route = useRoute();
const nodeSettingsParameters = useNodeSettingsParameters();
const canvasOperations = useCanvasOperations();
const isVersionPickerEnabled = useNodeVersionPickerFlag();

const nodeParameterWrapper = useTemplateRef('nodeParameterWrapper');
const shouldShowStaticScrollbar = ref(false);

if (props.isEmbeddedInCanvas) {
	useResizeObserver(nodeParameterWrapper, () => {
		shouldShowStaticScrollbar.value =
			(nodeParameterWrapper.value?.scrollHeight ?? 0) >
			(nodeParameterWrapper.value?.offsetHeight ?? 0);
	});
}

const nodeValid = ref(true);

const openPanel = ref<NodeSettingsTab>('params');

// Used to prevent nodeValues from being overwritten by defaults on reopening ndv
const nodeValuesInitialized = ref(false);

const hiddenIssuesInputs = ref<string[]>([]);
const subConnections = ref<InstanceType<typeof NDVSubConnections> | null>(null);

const isDemoRoute = computed(() => route?.name === VIEWS.DEMO);
const settingsStore = useSettingsStore();
const { isPreviewMode } = settingsStore;
const isDemoPreview = computed(() => isDemoRoute.value && isPreviewMode);
const currentWorkflow = computed(() =>
	workflowsListStore.getWorkflowById(workflowDocumentStore.value.workflowId),
);
const hasForeignCredential = computed(() => props.foreignCredentials.length > 0);
const isHomeProjectTeam = computed(
	() => currentWorkflow.value?.homeProject?.type === ProjectTypes.Team,
);
const isDeprecated = computed(() => Boolean(nodeType.value?.deprecated));

const replacementNodeType = computed(() =>
	nodeType.value?.replacedByNodeType
		? nodeTypesStore.getNodeType(nodeType.value.replacedByNodeType)
		: null,
);

const deprecatedNotice = computed(() => {
	// Leaves out the saving state, so the text does not change while a move saves.
	if (
		showVersionPicker.value &&
		!isEditBlocked.value &&
		!isRestrictedByPolicy.value &&
		hasSupportedNewerVersion.value
	) {
		return i18n.baseText('node.deprecatedVersion');
	}
	return replacementNodeType.value
		? i18n.baseText('node.deprecatedWithReplacement', {
				interpolate: { nodeTypeName: replacementNodeType.value.displayName },
			})
		: i18n.baseText('node.deprecated');
});

const isEditBlocked = computed(
	() => props.readOnly || (hasForeignCredential.value && !isHomeProjectTeam.value),
);
const isReadOnly = computed(() => isEditBlocked.value || isDeprecated.value);
const node = computed(() => props.activeNode ?? ndvStore.value.activeNode);

const { labelOf } = usePolicyViolationLabels();
const canCheckSubWorkflowPolicy = computed(
	() => !props.readOnly && workflowDocumentStore.value.scopes.includes('workflow:update'),
);
const { isRestrictedByPolicy, isRestricted, restrictionHint, restriction } =
	usePastRunNodeTypeRestriction(() => node.value?.type);

const nodeType = computed(() =>
	node.value ? nodeTypesStore.getNodeType(node.value.type, node.value.typeVersion) : null,
);

const { areAllCredentialsSet } = useNodeCredentialOptions(node, nodeType, '');

const nodeTypeName = computed(() => node.value?.type);
const { canUpdatePackage, hasUpdateAvailable } = useInstalledCommunityPackage(nodeTypeName);

const isTriggerNode = computed(() => !!node.value && nodeTypesStore.isTriggerNode(node.value.type));

const isToolNode = computed(() => !!node.value && nodeTypesStore.isToolNode(node.value.type));

const isModelNode = computed(() => !!node.value && nodeTypesStore.isModelNode(node.value.type));

const isExecutable = computed(() =>
	nodeHelpers.isNodeExecutable(node.value, props.executable, props.foreignCredentials),
);

const nodeTypeVersions = computed(() => {
	if (!node.value) return [];
	return nodeTypesStore.getNodeVersions(node.value.type);
});

const versionChoices = computed(() => {
	const { type, typeVersion } = node.value ?? {};
	if (type === undefined || typeVersion === undefined) {
		return { latest: undefined, listed: [], deprecated: [] };
	}

	return getLoadedNodeVersionChoices(nodeTypesStore, type, typeVersion);
});

const showVersionPicker = computed(
	() =>
		isVersionPickerEnabled.value &&
		!props.isEmbeddedInCanvas &&
		// The result banner shows only for the node that is open in the node details view.
		!!node.value &&
		ndvStore.value.activeNodeName === node.value.name &&
		versionChoices.value.listed.length > 1,
);

// Reads `latest` and not `hasNewerVersion`, which depends on the picker being enabled.
const hasSupportedNewerVersion = computed(() => {
	const { latest } = versionChoices.value;
	return latest !== undefined && !!node.value && node.value.typeVersion < latest;
});

const isSavingVersion = ref(false);
const isVersionPickerDisabled = computed(
	() =>
		isEditBlocked.value ||
		(isDeprecated.value && !hasSupportedNewerVersion.value) ||
		isRestrictedByPolicy.value ||
		isSavingVersion.value,
);

// The change outlives the panel, so it is shown only while the node is on the version it describes.
const versionChange = computed(() => {
	const change = node.value ? ndvStore.value.nodeVersionChanges[node.value.id] : undefined;
	return change?.toVersion === node.value?.typeVersion ? change : undefined;
});

// Only the newest history entry can go back alone: a newer entry can depend on the update.
const undoableVersionChange = computed(() => {
	const command = historyStore.undoStack.at(-1);
	return command instanceof ChangeNodeVersionCommand &&
		command.nodeId === node.value?.id &&
		command.toVersion === node.value.typeVersion
		? command
		: undefined;
});

const newParameterPaths = computed(() => {
	if (!isVersionPickerEnabled.value || !versionChange.value || !node.value || !nodeType.value) {
		return new Set<string>();
	}
	// Assumes an upgrade: `fromVersion` is always passed as the older description. This holds
	// because NodeVersionPicker disables every version below the current one. If that rule is
	// loosened, order the two versions here, or a downgrade tags the parameters that only the
	// older version has.
	const { fromVersion } = versionChange.value;
	const oldType = nodeTypesStore.getNodeType(node.value.type, fromVersion);
	if (!oldType) return new Set<string>();

	// The prefix is required: the node settings list has no prefix and must never match.
	return new Set(
		getNewParameterPaths(oldType, fromVersion, nodeType.value, node.value.typeVersion).map(
			(path) => `parameters.${path}`,
		),
	);
});

provide(NodeVersionNewParameterKey, (path) => isNewParameterPath(newParameterPaths.value, path));

const hasNewerVersion = computed(() => {
	return (
		showVersionPicker.value && !isVersionPickerDisabled.value && hasSupportedNewerVersion.value
	);
});

const latestVersion = computed(() => Math.max(...nodeTypeVersions.value));

const isLatestNodeVersion = computed(
	() => !node.value?.typeVersion || latestVersion.value === node.value.typeVersion,
);

const executeButtonTooltip = computed(() => {
	if (
		node.value &&
		isLatestNodeVersion.value &&
		props.inputSize > 1 &&
		!nodeHelpers.isSingleExecution(node.value.type, node.value.parameters)
	) {
		return i18n.baseText('nodeSettings.executeButtonTooltip.times', {
			interpolate: { inputSize: props.inputSize },
		});
	}
	return '';
});

const nodeVersionTag = computed(() => {
	if (!nodeType.value || nodeType.value.hidden || nodeType.value.deprecated) {
		return i18n.baseText('nodeSettings.deprecated');
	}

	if (isLatestNodeVersion.value) {
		return i18n.baseText('nodeSettings.latest');
	}

	return i18n.baseText('nodeSettings.latestVersion', {
		interpolate: { version: latestVersion.value.toString() },
	});
});

const parameters = computed(() => {
	if (nodeType.value === null) {
		return [];
	}

	return nodeType.value?.properties ?? [];
});

const parametersByTab = computed(() =>
	collectParametersByTab(parameters.value, props.isEmbeddedInCanvas),
);

const isDisplayingCredentials = computed(
	() =>
		credentialsStore
			.getCredentialTypesNodeDescriptions('', nodeType.value)
			.filter((credentialTypeDescription) => displayCredentials(credentialTypeDescription)).length >
		0,
);

const displayedCredentialTypes = computed(() =>
	credentialsStore
		.getCredentialTypesNodeDescriptions('', nodeType.value)
		.filter((credentialTypeDescription) => displayCredentials(credentialTypeDescription))
		.map((desc) => desc.name),
);

const { getQuickConnectOptionByCredentialTypes } = useQuickConnect();
const quickConnect = computed(() =>
	getQuickConnectOptionByCredentialTypes(displayedCredentialTypes.value),
);

const showQuickConnectBanner = computed(
	() =>
		quickConnect.value &&
		!areAllCredentialsSet.value &&
		!isReadOnly.value &&
		!isDemoPreview.value &&
		!props.isEmbeddedInCanvas,
);

const { promotionText } = useGatewayCreditsPromotion({ nodeType: () => node.value?.type });
const showGatewayCreditsPromotion = computed(
	() =>
		!!promotionText.value && !isReadOnly.value && !isDemoPreview.value && !props.isEmbeddedInCanvas,
);

const showNoParametersNotice = computed(
	() =>
		!isDisplayingCredentials.value &&
		(parametersByTab.value.params ?? []).filter((item) => item.type !== 'notice').length === 0,
);

const outputPanelEditMode = computed(() => ndvStore.value.outputPanelEditMode);

const isCommunityNode = computed(() => !!node.value && isCommunityPackageName(node.value.type));
const packageName = computed(() => node.value?.type.split('.')[0] ?? '');

const usedCredentials = computed(() =>
	Object.values(workflowDocumentStore?.value?.usedCredentials ?? {}).filter((credential) =>
		Object.values(node.value?.credentials || []).find(
			(nodeCredential) => nodeCredential.id === credential.id,
		),
	),
);

const credentialOwnerName = computed(() => {
	const credential = usedCredentials.value
		? Object.values(usedCredentials.value).find(
				(credential) => credential.id === props.foreignCredentials[0],
			)
		: undefined;

	return credentialsStore.getCredentialOwnerName(credential);
});

const featureRequestUrl = computed(() => {
	if (!nodeType.value || settingsStore.isCanvasOnly) {
		return '';
	}
	return `${BASE_NODE_SURVEY_URL}${nodeType.value.name}`;
});

const hasOutputConnection = computed(() => {
	if (!node.value) return false;
	const outgoingConnections =
		workflowDocumentStore?.value?.outgoingConnectionsByNodeName(node.value.name) ?? {};

	// Check if there's at-least one output connection
	return (Object.values(outgoingConnections)?.[0]?.[0] ?? []).length > 0;
});

const valueChanged = (parameterData: IUpdateInformation) => {
	// The event bus and the curl import write here too, so hidden inputs alone do not lock the node.
	if (isRestrictedByPolicy.value || isDeprecated.value) {
		return;
	}

	let newValue: NodeParameterValue;

	if (parameterData.hasOwnProperty('value')) {
		// New value is given
		newValue = parameterData.value as string | number;
	} else {
		// Get new value from nodeData where it is set already
		newValue = get(nodeValues.value, parameterData.name) as NodeParameterValue;
	}
	// Save the node name before we commit the change because
	// we need the old name to rename the node properly
	const nodeNameBefore = parameterData.node || node.value?.name;

	if (!nodeNameBefore) {
		return;
	}

	const _node = workflowDocumentStore?.value?.getNodeByName(nodeNameBefore) ?? null;

	if (_node === null) {
		return;
	}

	if (parameterData.name === 'name') {
		// Name of node changed so we have to set also the new node name as active

		// Update happens in NodeView so emit event
		const sendData = {
			value: newValue,
			oldValue: nodeNameBefore,
			name: parameterData.name,
		};
		emit('valueChanged', sendData);
	} else if (parameterData.name === 'parameters') {
		const _nodeType = nodeTypesStore.getNodeType(_node.type, _node.typeVersion);
		if (!_nodeType) {
			return;
		}

		// Get only the parameters which are different to the defaults
		let nodeParameters = NodeHelpers.getNodeParameters(
			_nodeType.properties,
			_node.parameters,
			false,
			false,
			_node,
			_nodeType,
		);

		const oldNodeParameters = Object.assign({}, nodeParameters);

		// Copy the data because it is the data of vuex so make sure that
		// we do not edit it directly
		nodeParameters = deepCopy(nodeParameters);

		if (parameterData.value && typeof parameterData.value === 'object') {
			for (const [parameterName, parameterValue] of Object.entries(parameterData.value)) {
				newValue = parameterValue;

				const parameterPath = nodeSettingsParameters.updateParameterByPath(
					parameterName,
					newValue,
					nodeParameters,
					_nodeType,
					_node.typeVersion,
				);

				void externalHooks.run('nodeSettings.valueChanged', {
					parameterPath,
					newValue,
					parameters: parameters.value,
					oldNodeParameters,
				});
			}
		}

		// Get the parameters with the now new defaults according to the
		// from the user actually defined parameters
		nodeParameters = NodeHelpers.getNodeParameters(
			_nodeType.properties,
			nodeParameters as INodeParameters,
			true,
			false,
			_node,
			_nodeType,
		);

		for (const key of Object.keys(nodeParameters as object)) {
			if (nodeParameters?.[key] !== null && nodeParameters?.[key] !== undefined) {
				nodeSettingsParameters.setValue(
					nodeValues,
					`parameters.${key}`,
					nodeParameters[key] as string,
				);
			}
		}

		if (nodeParameters) {
			const updateInformation: IUpdateInformation = {
				name: _node.name,
				value: nodeParameters,
			};

			workflowDocumentStore?.value?.setNodeParameters(updateInformation);

			nodeHelpers.updateNodeParameterIssuesByName(_node.name);
			nodeHelpers.updateNodeCredentialIssuesByName(_node.name);
			nodeHelpers.updateNodeInputIssuesByName(_node.name);
		}
	} else if (nameIsParameter(parameterData)) {
		// A node parameter changed
		nodeSettingsParameters.updateNodeParameter(
			nodeValues,
			parameterData,
			newValue,
			_node,
			isToolNode.value,
		);
	} else if (parameterData.name.includes('.') || parameterData.name.includes('[')) {
		// A nested property on the node itself changed (e.g. a fixedCollection setting
		// like `customTelemetryTags.tag`). Update the nested path in `nodeValues`,
		// then persist the whole top-level field back to the node.
		const topLevelKey = parameterData.name.split(/[.[]/)[0];
		const valueForSetter = newValue === undefined ? null : newValue;
		nodeSettingsParameters.setValue(nodeValues, parameterData.name, valueForSetter);

		workflowDocumentStore?.value?.setNodeValue({
			name: _node.name,
			key: topLevelKey,
			// Keep the node separate from values that inputs can mutate before emitting an edit.
			value: deepCopy(nodeValues.value[topLevelKey]) as NodeParameterValue,
		});
	} else {
		// A property on the node itself changed

		// Update data in settings
		nodeValues.value = {
			...nodeValues.value,
			[parameterData.name]: newValue,
		};

		// Update data in vuex
		const updateInformation = {
			name: _node.name,
			key: parameterData.name,
			value: newValue,
		};

		workflowDocumentStore?.value?.setNodeValue(updateInformation);
	}
};

const setHttpNodeParameters = (parameters: CurlToJSONResponse) => {
	try {
		const nextParameters = mapCurlParametersForNode(parameters, node.value);

		valueChanged({
			node: node.value?.name,
			name: 'parameters',
			value: nextParameters as unknown as INodeParameters,
		});
	} catch (error) {
		console.error('Failed to apply cURL parameters to node:', error);
	}
};

const onSwitchSelectedNode = (node: string) => {
	emit('switchSelectedNode', node);
};

const onOpenConnectionNodeCreator = (
	nodeName: string,
	connectionType: NodeConnectionType,
	connectionIndex: number = 0,
) => {
	emit('openConnectionNodeCreator', nodeName, connectionType, connectionIndex);
};

const populateHiddenIssuesSet = () => {
	if (!node.value || !workflowDocumentStore?.value?.isNodePristine(node.value.name)) return;
	hiddenIssuesInputs.value.push('credentials');
	parametersByTab.value.params.forEach((parameter) => {
		hiddenIssuesInputs.value.push(parameter.name);
	});
	workflowDocumentStore?.value?.setNodePristine(node.value.name, false);
};

const nodeSettings = computed(() =>
	createCommonNodeSettings(
		isToolNode.value || isModelNode.value,
		i18n.baseText.bind(i18n),
		settingsStore.isOtelCustomSpanAttributesEnabled,
	),
);

// The AI Agent node renders extra Parameters-tab surfaces (referenced-agent
// summary OR inline-agent controls, by `agentSource` mode) —
// all driven by the NDV container's provided facade. Guarded on the facade
// being provided so NodeSettings still works if ever mounted outside the NDV
// container.
const ndvAgentConfig = inject(NdvAgentConfigKey, null);
// v2-gated to match the canvas card: v1 nodes keep the raw NDV layout.
const isAgentNode = computed(() => isAgentNodeV2(node.value));
const showAgentNdvControls = computed(() => isAgentNode.value && ndvAgentConfig !== null);
const agentNdvMode = computed(() => ndvAgentConfig?.mode?.value ?? 'referenced');
// The inline agent controls read the usable-credentials slice for the agent scope.
// The slice is last-writer-wins, so a workflow-scoped fetch here would leave the
// model picker with no credentials and no models.
const skipNodeCredentialsFetch = computed(
	() => showAgentNdvControls.value && agentNdvMode.value === 'inline',
);

const onParameterBlur = (parameterName: string) => {
	hiddenIssuesInputs.value = hiddenIssuesInputs.value.filter((name) => name !== parameterName);
};

const onWorkflowActivate = () => {
	hiddenIssuesInputs.value = [];
	emit('activate');
};

const onNodeExecute = () => {
	hiddenIssuesInputs.value = [];
	subConnections.value?.showNodeInputsIssues();
	emit('execute');
};

const credentialSelected = (updateInformation: INodeUpdatePropertiesInformation) => {
	// Update the values on the node
	workflowDocumentStore?.value?.updateNodeProperties(updateInformation);

	const node = workflowDocumentStore?.value?.getNodeByName(updateInformation.name) ?? null;

	if (node) {
		// Update the issues
		nodeHelpers.updateNodeCredentialIssues(node);
	}

	void externalHooks.run('nodeSettings.credentialSelected', { updateInformation });
};

const nameChanged = (name: string) => {
	if (node.value) {
		historyStore.pushCommandToUndo(new RenameNodeCommand(node.value.name, name, Date.now()));
	}
	valueChanged({
		value: name,
		name: 'name',
	});
};

const setNodeValues = () => {
	// No node selected
	if (!node.value) {
		nodeValuesInitialized.value = true;
		return;
	}

	if (nodeType.value !== null) {
		nodeValid.value = true;
		nodeValues.value = collectSettings(node.value, nodeSettings.value);
	} else {
		nodeValid.value = false;
	}

	nodeValuesInitialized.value = true;
};

const uiStore = useUIStore();
const workflowSaving = useWorkflowSaving({ router: useRouter() });

/** Returns whether the node changed version. */
const setNodeVersion = (targetVersion: number): boolean => {
	const currentNode = node.value;
	const currentType = nodeType.value;
	if (!currentNode || !currentType) return false;

	const targetType = nodeTypesStore.getNodeType(currentNode.type, targetVersion);
	if (!targetType) return false;

	// The store keeps default values, but the helper reads each value as set by the user.
	const savedParameters = NodeHelpers.getNodeParameters(
		currentType.properties,
		currentNode.parameters,
		false,
		false,
		currentNode,
		currentType,
	);
	const {
		parameters: carriedParameters,
		setAside,
		changedDefaults,
		droppedCredentials,
	} = NodeHelpers.carryOverNodeParameters(
		{ ...currentNode, parameters: savedParameters ?? {} },
		currentType,
		targetType,
		targetVersion,
	);
	// Add the default values of the target version, as each parameter edit does.
	const targetParameters = NodeHelpers.getNodeParameters(
		targetType.properties,
		carriedParameters,
		true,
		false,
		{ ...currentNode, typeVersion: targetVersion },
		targetType,
	);

	const fromVersion = currentNode.typeVersion;
	// The store writes into the node object, so copy it before the write.
	const before = snapshotNode(currentNode);
	const connectionsBefore = canvasOperations.getNodeConnectionsById(currentNode.name);
	const workflow = { expression: workflowDocumentStore.value.getExpressionHandler() };
	// The write changes the node in place, so read the outputs of the current version first.
	const previousOutputs = NodeHelpers.getNodeOutputs(workflow, currentNode, currentType);
	workflowDocumentStore.value.setNodeTypeVersion(
		currentNode.name,
		targetVersion,
		targetParameters ?? carriedParameters,
	);

	// The ports can depend on the parameters of the node, so read them after the write.
	const updatedNode = workflowDocumentStore.value.getNodeByName(currentNode.name) ?? currentNode;
	// A port expression that gives no list did not resolve. Keep every connection then.
	const arePortsKnown = [targetType.inputs, targetType.outputs].every((ports) => {
		if (Array.isArray(ports)) return true;
		try {
			return Array.isArray(
				workflow.expression.getSimpleParameterValue(updatedNode, ports, 'internal', {}),
			);
		} catch {
			return false;
		}
	});
	const unfitConnections = arePortsKnown
		? NodeHelpers.getUnfitNodeConnections(
				currentNode.name,
				workflowDocumentStore.value.connectionsBySourceNode,
				NodeHelpers.getNodeInputs(workflow, updatedNode, targetType),
				NodeHelpers.getNodeOutputs(workflow, updatedNode, targetType),
				(name) => workflowDocumentStore.value.getNodeByName(name)?.type,
				previousOutputs,
			)
		: [];
	const removedConnections: typeof unfitConnections = [];
	for (const connection of unfitConnections) {
		const sourceNode = workflowDocumentStore.value.getNodeByName(connection[0].node);
		const targetNode = workflowDocumentStore.value.getNodeByName(connection[1].node);
		if (!sourceNode || !targetNode) continue;
		canvasOperations.deleteConnection(
			mapLegacyConnectionToCanvasConnection(sourceNode, targetNode, connection),
			{ validateNodeGroups: false },
		);
		removedConnections.push(connection);
	}
	// The server refuses a deprecated version, so the move off one gets no undo step.
	// Older steps can write the parameters of the deprecated version back, so they go too.
	if (currentType.deprecated) {
		historyStore.reset();
	} else {
		historyStore.pushCommandToUndo(
			new ChangeNodeVersionCommand(
				currentNode.id,
				before,
				updatedNode,
				connectionsBefore,
				canvasOperations.getNodeConnectionsById(currentNode.name),
				Date.now(),
			),
		);
	}

	if (ndvStore.value.activeNodeName === currentNode.name) {
		ndvStore.value.setNodeVersionChange(currentNode.id, {
			setAside,
			changedDefaults,
			removedConnections,
			droppedCredentials,
			fromVersion,
			toVersion: currentNode.typeVersion,
		});
	}

	// The node object keeps its identity, so the node watcher does not run.
	setNodeValues();
	hiddenIssuesInputs.value = [];
	nodeHelpers.updateNodeParameterIssuesByName(currentNode.name);
	nodeHelpers.updateNodeCredentialIssuesByName(currentNode.name);
	nodeHelpers.updateNodeInputIssuesByName(currentNode.name);
	openPanel.value = 'params';

	telemetry.track(TELEMETRY_EVENT.WORKFLOW.USER_CHANGED_NODE_VERSION, {
		workflow_id: workflowDocumentStore.value.workflowId,
		push_ref: props.pushRef,
		node_id: currentNode.id,
		node_type: currentNode.type,
		from_version: fromVersion,
		to_version: targetVersion,
		set_aside_count: getVisibleSetAside(setAside).length,
		changed_default_count: changedDefaults.length,
		removed_connection_count: removedConnections.length,
		credential_dropped:
			getUnusedDroppedCredentials(updatedNode, targetType, droppedCredentials).length > 0,
	});
	return true;
};

const applyNodeVersion = async (targetVersion: number) => {
	const nodeId = node.value?.id;
	if (!nodeId || isVersionPickerDisabled.value) return;

	isSavingVersion.value = true;
	try {
		// Save pending edits first, so the version history holds the state from before the change.
		// The server refuses a save that still holds the deprecated version, so that move saves once.
		if (
			uiStore.stateIsDirty &&
			!isDeprecated.value &&
			!(await workflowSaving.saveCurrentWorkflow())
		) {
			return;
		}
		// The user may have opened another node while the save ran.
		if (node.value?.id !== nodeId || !setNodeVersion(targetVersion)) return;
		// Save again, so the version change is its own history entry.
		await workflowSaving.saveCurrentWorkflow();
	} finally {
		isSavingVersion.value = false;
	}
};

const undoNodeVersion = async () => {
	const command = undoableVersionChange.value;
	const currentNode = node.value;
	// `readOnly` covers a click that races the prop.
	if (!command || !currentNode || props.readOnly || isSavingVersion.value) return;
	// The revert takes a new snapshot of the node, so read the version first.
	const toVersion = command.toVersion;

	historyStore.popUndoableToUndo();
	// The banner hides itself once the node is off the version it describes, and comes back on Redo.
	// Redo brings the update back, as it does after Ctrl+Z.
	if (!(await historyStore.revertCommand(command, 'undo'))) return;
	telemetry.track('User hit undo', { commands_length: 1, commands: [command.name] });
	// The store writes into the node object, so `typeVersion` is the restored version here.
	telemetry.track(TELEMETRY_EVENT.WORKFLOW.USER_UNDID_NODE_VERSION_CHANGE, {
		workflow_id: workflowDocumentStore.value.workflowId,
		push_ref: props.pushRef,
		node_id: currentNode.id,
		node_type: currentNode.type,
		from_version: currentNode.typeVersion,
		to_version: toVersion,
	});

	// The node object keeps its identity, so the node watcher does not run.
	setNodeValues();
	hiddenIssuesInputs.value = [];
};

const onStopExecution = () => {
	emit('stopExecution');
};

const openSettings = () => {
	openPanel.value = 'settings';
};

const onTabSelect = (tab: NodeSettingsTab) => {
	openPanel.value = tab;
};

const onFeatureRequestClick = () => {
	window.open(featureRequestUrl.value, '_blank');
	if (node.value) {
		telemetry.track('User clicked ndv link', {
			node_type: node.value.type,
			workflow_id: workflowDocumentStore.value.workflowId,
			push_ref: props.pushRef,
			pane: NodeConnectionTypes.Main,
			type: 'i-wish-this-node-would',
		});
	}
};

watch(node, () => {
	setNodeValues();
});

onMounted(async () => {
	populateHiddenIssuesSet();
	setNodeValues();
	props.eventBus?.on('openSettings', openSettings);
	if (node.value !== null) {
		nodeHelpers.updateNodeParameterIssues(node.value, nodeType.value);
	}
	importCurlEventBus.on('setHttpNodeParameters', setHttpNodeParameters);
	ndvEventBus.on('updateParameterValue', valueChanged);
});

onBeforeUnmount(() => {
	props.eventBus?.off('openSettings', openSettings);
	importCurlEventBus.off('setHttpNodeParameters', setHttpNodeParameters);
	ndvEventBus.off('updateParameterValue', valueChanged);
});

function displayCredentials(credentialTypeDescription: INodeCredentialDescription): boolean {
	if (credentialTypeDescription.displayOptions === undefined) {
		// If it is not defined no need to do a proper check
		return true;
	}

	return (
		!!node.value &&
		nodeHelpers.displayParameter(node.value.parameters, credentialTypeDescription, '', node.value)
	);
}

function handleSelectAction(params: INodeParameters) {
	for (const [key, value] of Object.entries(params)) {
		valueChanged({ name: `parameters.${key}`, value });
	}

	if (isDisplayingCredentials.value && !areAllCredentialsSet.value) {
		onTabSelect('credential');
		return;
	}

	if (parametersByTab.value.params.length > 0) {
		onTabSelect('params');
	}
}
</script>

<template>
	<div
		:class="{
			'node-settings': true,
			dragging: dragging,
			embedded: props.isEmbeddedInCanvas,
		}"
		:data-has-output-connection="hasOutputConnection"
	>
		<ExperimentalEmbeddedNdvHeader
			v-if="isEmbeddedInCanvas && node"
			:node="node"
			:selected-tab="openPanel"
			:read-only="isReadOnly || isRestricted"
			:hide-tabs="isRestricted"
			:node-type="nodeType"
			:push-ref="pushRef"
			:sub-title="subTitle"
			:extra-tabs-class-name="extraTabsClassName"
			:include-action="parametersByTab.action.length > 0"
			:include-credential="isDisplayingCredentials"
			:has-credential-issue="!areAllCredentialsSet"
			@name-changed="nameChanged"
			@tab-changed="onTabSelect"
			@dblclick-title="emit('dblclickHeader', $event)"
		>
			<template #actions>
				<slot name="actions" />
			</template>
		</ExperimentalEmbeddedNdvHeader>
		<NodeSettingsHeader
			v-else-if="node && nodeValid && !isRestricted"
			:selected-tab="openPanel"
			:node-name="node.name"
			:node-type="nodeType"
			:execute-button-tooltip="executeButtonTooltip"
			:hide-execute="
				props.hideExecute || !isExecutable || blockUI || !node || !nodeValid || isDeprecated
			"
			:disable-execute="outputPanelEditMode.enabled && !isTriggerNode"
			:hide-tabs="!nodeValid"
			:hide-docs="props.hideDocs"
			:push-ref="pushRef"
			:has-newer-version="hasNewerVersion"
			@execute="onNodeExecute"
			@stop-execution="onStopExecution"
			@tab-changed="onTabSelect"
		/>

		<NodeSettingsInvalidNodeWarning
			v-if="node && !nodeValid"
			:node="node"
			:preview-mode="isDemoPreview"
		/>

		<RestrictedNodePanel
			v-if="node && nodeValid && isRestricted"
			:node-type-name="nodeType?.displayName ?? node.type"
			:restriction="restriction"
			:show-replace="!isEmbeddedInCanvas && !readOnly"
			@replace-node="emit('replaceNode', node.id)"
		/>

		<div
			v-else-if="node && nodeValid"
			ref="nodeParameterWrapper"
			:class="[
				'node-parameters-wrapper',
				'ph-no-capture',
				shouldShowStaticScrollbar ? 'with-static-scrollbar' : '',
				extraParameterWrapperClassName ?? '',
			]"
			data-test-id="node-parameters"
			@wheel.capture="emit('captureWheelBody', $event)"
		>
			<N8nCallout
				v-if="isDeprecated"
				theme="danger"
				class="mt-xs"
				data-test-id="node-deprecated-notice"
			>
				{{ deprecatedNotice }}
			</N8nCallout>
			<N8nCallout
				v-if="restrictionHint"
				theme="info"
				class="mt-xs"
				data-test-id="node-restriction-hint-notice"
			>
				{{ i18n.baseText('nodeSettings.restrictionHint') }}
			</N8nCallout>
			<N8nNotice
				v-if="hasForeignCredential && !isHomeProjectTeam"
				:content="
					i18n.baseText('nodeSettings.hasForeignCredential', {
						interpolate: { owner: credentialOwnerName },
					})
				"
			/>
			<FreeAiCreditsCallout />
			<NodeStorageLimitCallout />
			<RestrictedSubWorkflowCallout
				v-if="node"
				:parent-workflow-id="workflowDocumentStore.workflowId"
				:node="node"
				:enabled="canCheckSubWorkflowPolicy"
				:label-of="labelOf"
			/>
			<NodeActionsList
				v-if="openPanel === 'action'"
				class="action-tab"
				:node="node"
				@action-selected="handleSelectAction"
			/>
			<NodeCredentials
				v-if="openPanel === 'credential'"
				:node="node"
				:readonly="readOnly || isDeprecated"
				:show-all="true"
				:hide-issues="hiddenIssuesInputs.includes('credentials')"
				:hide-ask-assistant="hideCredentialHelp"
				@credential-selected="credentialSelected"
				@value-changed="valueChanged"
				@blur="onParameterBlur"
			/>
			<div v-show="openPanel === 'params'">
				<NodeVersionChangeBanner
					v-if="isVersionPickerEnabled && node && nodeType && versionChange"
					:node="node"
					:node-type="nodeType"
					:key="`${versionChange.fromVersion}-${node.typeVersion}`"
					:change="versionChange"
					:can-undo="!readOnly && !isSavingVersion && !!undoableVersionChange"
					:class="$style.versionChangeBanner"
					@undo="undoNodeVersion"
				/>
				<NodeWebhooks :node="node" :node-type-description="nodeType" />

				<!-- A version change remounts the list: some inputs keep their own copy of the value. -->
				<ParameterInputList
					v-if="nodeValuesInitialized"
					:key="isVersionPickerEnabled ? node?.typeVersion : undefined"
					:parameters="parametersByTab.params"
					:hide-delete="true"
					:node-values="nodeValues"
					:is-read-only="isReadOnly"
					:hidden-issues-inputs="hiddenIssuesInputs"
					path="parameters"
					:node="props.activeNode"
					@value-changed="valueChanged"
					@activate="onWorkflowActivate"
					@parameter-blur="onParameterBlur"
				>
					<QuickConnectBanner
						v-if="showQuickConnectBanner"
						:text="quickConnect?.text ?? ''"
						:disclaimer="quickConnect?.disclaimer"
						:class="$style.quickConnectBanner"
					/>
					<GatewayCreditsPromotion
						v-if="showGatewayCreditsPromotion"
						:text="promotionText ?? ''"
						:class="$style.gatewayCreditsPromotion"
					/>
					<NodeCredentials
						v-if="!isEmbeddedInCanvas && !isDemoPreview"
						:node="node"
						:readonly="readOnly || isDeprecated"
						:show-all="true"
						:skip-credentials-fetch="skipNodeCredentialsFetch"
						:hide-issues="hiddenIssuesInputs.includes('credentials')"
						:hide-ask-assistant="hideCredentialHelp"
						@credential-selected="credentialSelected"
						@value-changed="valueChanged"
						@blur="onParameterBlur"
					/>
					<!-- Experiment cleanup (171_gateway_credits_adoption_nudges) -->
					<ByokModelSuggestion
						v-if="node && !isEmbeddedInCanvas && !isDemoPreview && !isReadOnly"
						:node="node"
					/>
					<!-- EOF Experiment cleanup -->
				</ParameterInputList>
				<AgentNdvReferencedSummary
					v-if="showAgentNdvControls && agentNdvMode === 'referenced'"
					:is-read-only="isReadOnly"
				/>
				<AgentNdvInlineControls
					v-if="showAgentNdvControls && agentNdvMode === 'inline'"
					:is-read-only="isReadOnly"
				/>
				<div v-if="showNoParametersNotice" class="no-parameters">
					<N8nText>
						{{ i18n.baseText('nodeSettings.thisNodeDoesNotHaveAnyParameters') }}
					</N8nText>
				</div>

				<div
					v-if="nodeHelpers.isCustomApiCallSelected(nodeValues)"
					class="parameter-item parameter-notice"
					data-test-id="node-parameters-http-notice"
				>
					<N8nNotice
						:content="
							i18n.baseText('nodeSettings.useTheHttpRequestNode', {
								interpolate: { nodeTypeDisplayName: nodeType?.displayName ?? '' },
							})
						"
					/>
				</div>
			</div>
			<div v-show="openPanel === 'settings'">
				<CommunityNodeUpdateInfo
					v-if="canUpdatePackage && hasUpdateAvailable"
					data-test-id="update-available"
					:package-name="packageName"
					style="margin-top: var(--spacing--sm)"
					source="node settings"
				/>
				<ParameterInputList
					:parameters="parametersByTab.settings"
					:node-values="nodeValues"
					:is-read-only="isReadOnly"
					:hide-delete="true"
					:hidden-issues-inputs="hiddenIssuesInputs"
					path="parameters"
					@value-changed="valueChanged"
					@parameter-blur="onParameterBlur"
				/>
				<ParameterInputList
					:parameters="nodeSettings"
					:hide-delete="true"
					:node-values="nodeValues"
					:is-read-only="isReadOnly"
					:hidden-issues-inputs="hiddenIssuesInputs"
					path=""
					@value-changed="valueChanged"
					@parameter-blur="onParameterBlur"
				/>
				<NodeVersionPicker
					v-if="showVersionPicker"
					:node-name="nodeType?.displayName ?? ''"
					:current-version="node.typeVersion"
					:latest="versionChoices.latest"
					:versions="versionChoices.listed"
					:deprecated="versionChoices.deprecated"
					:disabled="isVersionPickerDisabled"
					@update="applyNodeVersion"
				/>
				<div v-else class="node-version" data-test-id="node-version">
					{{
						i18n.baseText('nodeSettings.nodeVersion', {
							interpolate: {
								node: nodeType?.displayName as string,
								version: (node.typeVersion ?? latestVersion).toString(),
							},
						})
					}}
					<span>({{ nodeVersionTag }})</span>
				</div>
			</div>
			<div
				v-if="featureRequestUrl && !isEmbeddedInCanvas"
				data-test-id="node-feature-request"
				:class="$style.featureRequest"
			>
				<a target="_blank" @click="onFeatureRequestClick">
					<N8nIcon icon="lightbulb" />
					{{ i18n.baseText('ndv.featureRequest') }}
				</a>
			</div>
		</div>
		<NDVSubConnections
			v-if="node && !hideSubConnections"
			ref="subConnections"
			:root-node="node"
			@switch-selected-node="onSwitchSelectedNode"
			@open-connection-node-creator="onOpenConnectionNodeCreator"
		/>
		<N8nBlockUi :show="blockUI" :class="$style.uiBlocker" />
		<CommunityNodeFooter
			v-if="openPanel === 'settings' && isCommunityNode"
			:package-name="packageName"
			:node-type-name="nodeTypeName"
			:show-manage="useUsersStore().isAdminOrOwner"
		/>
	</div>
</template>

<style lang="scss" module>
.featureRequest {
	margin-top: auto;
	align-self: center;

	a {
		display: inline-flex;
		align-items: center;
		gap: var(--spacing--4xs);
		margin-top: var(--spacing--xl);

		font-size: var(--font-size--2xs);
		font-weight: var(--font-weight--medium);
		color: var(--color--text--tint-1);
	}
}

.quickConnectBanner {
	margin-top: var(--spacing--sm);
}

.gatewayCreditsPromotion {
	margin-top: var(--spacing--sm);
}

.versionChangeBanner {
	margin: var(--spacing--xs) 0 var(--spacing--sm);
}

.uiBlocker {
	border-radius: 0;
}
</style>

<style lang="scss" scoped>
.node-settings {
	display: flex;
	flex-direction: column;
	overflow: hidden;
	background-color: var(--ndv--background--color);
	height: 100%;
	width: 100%;

	.no-parameters {
		margin-top: var(--spacing--xs);
	}

	.node-parameters-wrapper {
		display: flex;
		flex-direction: column;
		overflow-y: auto;
		padding: 0 var(--spacing--sm) var(--spacing--lg) var(--spacing--sm);
		flex-grow: 1;
	}

	&.embedded .node-parameters-wrapper {
		padding: 0 var(--spacing--xs) var(--spacing--xs) var(--spacing--xs);

		&:has(.action-tab) {
			padding: 0 0 var(--spacing--xs) 0;
		}
	}

	&.embedded .node-parameters-wrapper.with-static-scrollbar {
		padding: 0 var(--spacing--4xs) var(--spacing--xs) var(--spacing--xs);

		&:has(.action-tab) {
			padding: 0 0 var(--spacing--xs) 0;
		}

		@supports not (selector(::-webkit-scrollbar)) {
			scrollbar-width: thin;
		}
		@supports selector(::-webkit-scrollbar) {
			&::-webkit-scrollbar {
				width: var(--spacing--2xs);
			}
			&::-webkit-scrollbar-thumb {
				border-radius: var(--spacing--2xs);
				background: var(--color--foreground--shade-1);
				border: var(--spacing--5xs) solid var(--color--background--light-3);
			}
		}
	}

	&.dragging {
		border-color: var(--color--primary);
		box-shadow: 0 6px 16px rgba(255, 74, 51, 0.15);
	}
}

.parameter-content {
	font-size: 0.9em;
	margin-right: -15px;
	margin-left: -15px;
	input {
		width: calc(100% - 35px);
		padding: 5px;
	}
	select {
		width: calc(100% - 20px);
		padding: 5px;
	}

	&:before {
		display: table;
		content: ' ';
		position: relative;
		box-sizing: border-box;
		clear: both;
	}
}

.parameter-wrapper {
	padding: 0 1em;
}

.color-reset-button-wrapper {
	position: relative;
}
.color-reset-button {
	position: absolute;
	right: 7px;
	top: -25px;
}

.node-version {
	border-top: var(--border);
	font-size: var(--font-size--xs);
	font-size: var(--font-size--2xs);
	padding: var(--spacing--xs) 0 var(--spacing--2xs) 0;
	color: var(--color--text--tint-1);
}

.parameter-value {
	input.expression {
		border-style: dashed;
		border-color: #ff9600;
		display: inline-block;
		position: relative;
		width: 100%;
		box-sizing: border-box;
		background-color: #793300;
	}
}
</style>

<style lang="scss">
// Hide notice(.ndv-connection-hint-notice) warning when node has output connection
[data-has-output-connection='true'] .ndv-connection-hint-notice {
	display: none;
}
</style>

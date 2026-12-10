import {
	AGGREGATE_NODE_TYPE,
	AI_CATEGORY_AGENTS,
	AI_CATEGORY_CHAINS,
	AI_CATEGORY_DOCUMENT_LOADERS,
	AI_CATEGORY_EMBEDDING,
	AI_CATEGORY_LANGUAGE_MODELS,
	AI_CATEGORY_MEMORY,
	AI_CATEGORY_OUTPUTPARSER,
	AI_CATEGORY_RETRIEVERS,
	AI_CATEGORY_TEXT_SPLITTERS,
	AI_CATEGORY_TOOLS,
	AI_CATEGORY_VECTOR_STORES,
	AI_CODE_TOOL_LANGCHAIN_NODE_TYPE,
	AI_EVALUATION,
	AI_NODE_CREATOR_VIEW,
	AI_OTHERS_NODE_CREATOR_VIEW,
	AI_SUBCATEGORY,
	AI_UNCATEGORIZED_CATEGORY,
	ADD_EMPTY_GROUP_NODE_CREATOR_ITEM,
	AI_WORKFLOW_TOOL_LANGCHAIN_NODE_TYPE,
	CHAT_TRIGGER_NODE_TYPE,
	CODE_NODE_TYPE,
	COMPRESSION_NODE_TYPE,
	CONVERT_TO_FILE_NODE_TYPE,
	CORE_NODES_CATEGORY,
	CRYPTO_NODE_TYPE,
	DATA_TABLE_NODE_TYPE,
	DATETIME_NODE_TYPE,
	DEFAULT_SUBCATEGORY,
	EDIT_IMAGE_NODE_TYPE,
	EMAIL_IMAP_NODE_TYPE,
	EMAIL_SEND_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	EXTRACT_FROM_FILE_NODE_TYPE,
	FILTER_NODE_TYPE,
	FLOWS_CONTROL_SUBCATEGORY,
	FORM_TRIGGER_NODE_TYPE,
	HELPERS_SUBCATEGORY,
	HITL_SUBCATEGORY,
	HTML_NODE_TYPE,
	HTTP_REQUEST_NODE_TYPE,
	HUMAN_IN_THE_LOOP_CATEGORY,
	IF_NODE_TYPE,
	LIMIT_NODE_TYPE,
	MANUAL_TRIGGER_NODE_TYPE,
	MARKDOWN_NODE_TYPE,
	MERGE_NODE_TYPE,
	MESSAGE_AN_AGENT_NODE_TYPE,
	OTHER_TRIGGER_NODES_SUBCATEGORY,
	REGULAR_NODE_CREATOR_VIEW,
	REMOVE_DUPLICATES_NODE_TYPE,
	RSS_READ_NODE_TYPE,
	SCHEDULE_TRIGGER_NODE_TYPE,
	SET_NODE_TYPE,
	SPLIT_IN_BATCHES_NODE_TYPE,
	SPLIT_OUT_NODE_TYPE,
	SUMMARIZE_NODE_TYPE,
	TEMPLATE_CATEGORY_AI,
	TRANSFORM_DATA_SUBCATEGORY,
	TRIGGER_NODE_CREATOR_VIEW,
	WEBHOOK_NODE_TYPE,
	XML_NODE_TYPE,
} from '@/app/constants';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import type { NodeIconSource } from '@/app/utils/nodeIcon';
import { useEvaluationStore } from '@/features/ai/evaluation.ee/evaluation.store';
import { useTemplatesStore } from '@/features/workflows/templates/templates.store';
import type {
	CommandCreateElement,
	NodeFilterType,
	SectionCreateElement,
	SimplifiedNodeType,
	ViewCreateElement,
} from '@/Interface';
import type { BaseTextKey } from '@n8n/i18n';
import { useI18n } from '@n8n/i18n';
import type { BadgeVariant } from '@n8n/design-system';
import { useTriggerPickerScheduleFirstStore } from '@/experiments/triggerPickerScheduleFirst/stores/triggerPickerScheduleFirst.store'; // Experiment cleanup (P-GROX-1969 trigger picker schedule first)
import camelCase from 'lodash/camelCase';
import type { INodeTypeDescription, NodeConnectionType, Themed } from 'n8n-workflow';
import { EVALUATION_TRIGGER_NODE_TYPE, isHitlToolType, NodeConnectionTypes } from 'n8n-workflow';
import { getAiTemplatesCallout, getSendAndWaitNodes } from '../nodeCreator.utils';

export interface NodeViewItemSection {
	key: string;
	title: string;
	items: string[];
}

export interface NodeViewItem {
	key: string;
	type: string;
	properties: {
		key?: string;
		name?: string;
		title?: string;
		icon?: Themed<string>;
		iconProps?: {
			color?: string;
		};
		info?: string;
		url?: string;
		connectionType?: NodeConnectionType;
		panelClass?: string;
		group?: string[];
		sections?: NodeViewItemSection[];
		description?: string;
		displayName?: string;
		tag?: {
			type?: string;
			text?: string;
			preview?: boolean;
			pill?: boolean;
			variant?: BadgeVariant;
		};
		forceIncludeNodes?: string[];
		iconData?: { type: 'file'; fileBuffer: string } | { type: 'icon'; icon: string };
	};
	category?: string | string[];
}

export type NodeViewElement = NodeViewItem | SectionCreateElement;

export function isNodeViewItem(item: NodeViewElement): item is NodeViewItem {
	return 'properties' in item;
}

export function isNodeViewSection(item: NodeViewElement): item is SectionCreateElement {
	return item.type === 'section' && 'children' in item;
}

export interface NodeView {
	value: NodeFilterType;
	title: string;
	info?: string;
	subtitle?: string;
	items: NodeViewElement[];
	nodeIcon?: NodeIconSource;
}

function getNodeView(node: INodeTypeDescription | SimplifiedNodeType) {
	return {
		key: node.name,
		type: 'node',
		properties: {
			group: [],
			name: node.name,
			displayName: node.displayName,
			title: node.displayName,
			description: node.description,
			// eslint-disable-next-line @typescript-eslint/no-non-null-assertion
			icon: node.icon!,
			iconUrl: node.iconUrl,
		},
	};
}

function getAiNodesBySubcategory(nodes: INodeTypeDescription[], subcategory: string) {
	return nodes
		.filter(
			(node) => !node.hidden && node.codex?.subcategories?.[AI_SUBCATEGORY]?.includes(subcategory),
		)
		.map(getNodeView)
		.sort((a, b) => a.properties.displayName.localeCompare(b.properties.displayName));
}

function getEvaluationNode(
	nodeTypesStore: ReturnType<typeof useNodeTypesStore>,
	isEvaluationVariantEnabled: boolean,
) {
	const evaluationNodeStore = nodeTypesStore.getNodeType('n8n-nodes-base.evaluation');

	if (!isEvaluationVariantEnabled || !evaluationNodeStore) {
		return [];
	}

	const evaluationNode = getNodeView(evaluationNodeStore);

	return [
		{
			...evaluationNode,
			properties: {
				...evaluationNode.properties,
				iconColor: 'neutral',
				defaults: {
					name: 'Evaluation',
				},
			},
		},
	];
}

export function AIView(_nodes: SimplifiedNodeType[]): NodeView {
	const i18n = useI18n();
	const nodeTypesStore = useNodeTypesStore();
	const settingsStore = useSettingsStore();
	const templatesStore = useTemplatesStore();
	const evaluationStore = useEvaluationStore();
	const isEvaluationEnabled = evaluationStore.isEvaluationEnabled;

	const evaluationNode = getEvaluationNode(nodeTypesStore, isEvaluationEnabled);

	const aiNodeTypes = nodeTypesStore.allLatestNodeTypes.filter(
		(node) => !nodeTypesStore.isNodeTypeModuleDisabled(node.name),
	);
	const chainNodes = getAiNodesBySubcategory(aiNodeTypes, AI_CATEGORY_CHAINS);
	// Message an Agent leads the agents list
	const agentNodes = getAiNodesBySubcategory(aiNodeTypes, AI_CATEGORY_AGENTS).sort(
		(a, b) =>
			Number(b.key === MESSAGE_AN_AGENT_NODE_TYPE) - Number(a.key === MESSAGE_AN_AGENT_NODE_TYPE),
	);

	const websiteCategoryURLParams = new URLSearchParams(
		templatesStore.websiteTemplateRepositoryParameters,
	);
	websiteCategoryURLParams.set('utm_user_role', 'AdvancedAI');
	const aiTemplatesURL = templatesStore.constructTemplateRepositoryURL(
		websiteCategoryURLParams,
		TEMPLATE_CATEGORY_AI,
	);

	const callouts: NodeViewItem[] = settingsStore.isCanvasOnly
		? []
		: [getAiTemplatesCallout(aiTemplatesURL)];

	return {
		value: AI_NODE_CREATOR_VIEW,
		title: i18n.baseText('nodeCreator.aiPanel.aiNodes'),
		subtitle: i18n.baseText('nodeCreator.aiPanel.selectAiNode'),
		items: [
			...callouts,
			...agentNodes,
			...chainNodes,
			...evaluationNode,
			{
				key: AI_OTHERS_NODE_CREATOR_VIEW,
				type: 'view',
				properties: {
					title: i18n.baseText('nodeCreator.aiPanel.aiOtherNodes'),
					icon: 'robot',
					description: i18n.baseText('nodeCreator.aiPanel.aiOtherNodesDescription'),
				},
			},
		],
	};
}

export function AINodesView(_nodes: SimplifiedNodeType[]): NodeView {
	const i18n = useI18n();

	function getAISubcategoryProperties(nodeConnectionType: NodeConnectionType) {
		return {
			connectionType: nodeConnectionType,
			iconProps: {
				color: `var(--node-type-${nodeConnectionType}-color)`,
			},
			panelClass: `nodes-list-panel-${nodeConnectionType}`,
		};
	}

	function getSubcategoryInfo(subcategory: string) {
		const localeKey = `nodeCreator.subcategoryInfos.${camelCase(subcategory)}` as BaseTextKey;

		const info = i18n.baseText(localeKey);

		// Return undefined if the locale key is not found
		if (info === localeKey) return undefined;

		return info;
	}

	return {
		value: AI_OTHERS_NODE_CREATOR_VIEW,
		title: i18n.baseText('nodeCreator.aiPanel.aiOtherNodes'),
		subtitle: i18n.baseText('nodeCreator.aiPanel.selectAiNode'),
		items: [
			{
				key: AI_CATEGORY_DOCUMENT_LOADERS,
				type: 'subcategory',
				properties: {
					title: AI_CATEGORY_DOCUMENT_LOADERS,
					info: getSubcategoryInfo(AI_CATEGORY_DOCUMENT_LOADERS),
					icon: 'file-input',
					...getAISubcategoryProperties(NodeConnectionTypes.AiDocument),
				},
			},
			{
				key: AI_CATEGORY_LANGUAGE_MODELS,
				type: 'subcategory',
				properties: {
					title: AI_CATEGORY_LANGUAGE_MODELS,
					info: getSubcategoryInfo(AI_CATEGORY_LANGUAGE_MODELS),
					icon: 'language',
					...getAISubcategoryProperties(NodeConnectionTypes.AiLanguageModel),
				},
			},
			{
				key: AI_CATEGORY_MEMORY,
				type: 'subcategory',
				properties: {
					title: AI_CATEGORY_MEMORY,
					info: getSubcategoryInfo(AI_CATEGORY_MEMORY),
					icon: 'brain',
					...getAISubcategoryProperties(NodeConnectionTypes.AiMemory),
				},
			},
			{
				key: AI_CATEGORY_OUTPUTPARSER,
				type: 'subcategory',
				properties: {
					title: AI_CATEGORY_OUTPUTPARSER,
					info: getSubcategoryInfo(AI_CATEGORY_OUTPUTPARSER),
					icon: 'list',
					...getAISubcategoryProperties(NodeConnectionTypes.AiOutputParser),
				},
			},
			{
				key: AI_CATEGORY_RETRIEVERS,
				type: 'subcategory',
				properties: {
					title: AI_CATEGORY_RETRIEVERS,
					info: getSubcategoryInfo(AI_CATEGORY_RETRIEVERS),
					icon: 'search',
					...getAISubcategoryProperties(NodeConnectionTypes.AiRetriever),
				},
			},
			{
				key: AI_CATEGORY_TEXT_SPLITTERS,
				type: 'subcategory',
				properties: {
					title: AI_CATEGORY_TEXT_SPLITTERS,
					info: getSubcategoryInfo(AI_CATEGORY_TEXT_SPLITTERS),
					icon: 'grip-lines-vertical',
					...getAISubcategoryProperties(NodeConnectionTypes.AiTextSplitter),
				},
			},
			{
				type: 'subcategory',
				key: AI_CATEGORY_TOOLS,
				category: CORE_NODES_CATEGORY,
				properties: {
					title: AI_CATEGORY_TOOLS,
					info: getSubcategoryInfo(AI_CATEGORY_TOOLS),
					icon: 'tools',
					...getAISubcategoryProperties(NodeConnectionTypes.AiTool),
					sections: [
						{
							key: 'popular',
							title: i18n.baseText('nodeCreator.sectionNames.popular'),
							items: [AI_WORKFLOW_TOOL_LANGCHAIN_NODE_TYPE, AI_CODE_TOOL_LANGCHAIN_NODE_TYPE],
						},
					],
				},
			},
			{
				key: AI_CATEGORY_EMBEDDING,
				type: 'subcategory',
				properties: {
					title: AI_CATEGORY_EMBEDDING,
					info: getSubcategoryInfo(AI_CATEGORY_EMBEDDING),
					icon: 'vector-square',
					...getAISubcategoryProperties(NodeConnectionTypes.AiEmbedding),
				},
			},
			{
				key: AI_CATEGORY_VECTOR_STORES,
				type: 'subcategory',
				properties: {
					title: AI_CATEGORY_VECTOR_STORES,
					info: getSubcategoryInfo(AI_CATEGORY_VECTOR_STORES),
					icon: 'waypoints',
					...getAISubcategoryProperties(NodeConnectionTypes.AiVectorStore),
				},
			},
			{
				key: AI_UNCATEGORIZED_CATEGORY,
				type: 'subcategory',
				properties: {
					title: AI_UNCATEGORIZED_CATEGORY,
					icon: 'code',
				},
			},
		],
	};
}

function getAddEmptyGroupCommand(i18n: ReturnType<typeof useI18n>): CommandCreateElement {
	return {
		key: ADD_EMPTY_GROUP_NODE_CREATOR_ITEM,
		type: 'command',
		properties: {
			title: i18n.baseText('nodeCreator.triggerHelperPanel.addGroup'),
			icon: 'group',
			description: i18n.baseText('nodeCreator.triggerHelperPanel.addGroupDescription'),
		},
	};
}

export function TriggerView(_nodes: SimplifiedNodeType[] = []) {
	const i18n = useI18n();
	const evaluationStore = useEvaluationStore();
	const isEvaluationEnabled = evaluationStore.isEvaluationEnabled;

	const evaluationTriggerNode = isEvaluationEnabled
		? {
				key: EVALUATION_TRIGGER_NODE_TYPE,
				type: 'node',
				category: [CORE_NODES_CATEGORY],
				properties: {
					group: [],
					name: EVALUATION_TRIGGER_NODE_TYPE,
					displayName: 'When running evaluation',
					description: 'Run a dataset through your workflow to test performance',
					icon: 'fa:check-double',
					iconColor: 'neutral',
					defaults: {
						name: 'Evaluation',
					},
				},
			}
		: null;

	const manualTrigger: NodeViewItem = {
		key: MANUAL_TRIGGER_NODE_TYPE,
		type: 'node',
		category: [CORE_NODES_CATEGORY],
		properties: {
			group: [],
			name: MANUAL_TRIGGER_NODE_TYPE,
			displayName: i18n.baseText('nodeCreator.triggerHelperPanel.manualTriggerDisplayName'),
			description: i18n.baseText('nodeCreator.triggerHelperPanel.manualTriggerDescription'),
			icon: 'fa:mouse-pointer',
		},
	};
	const appTriggers: NodeViewItem = {
		key: DEFAULT_SUBCATEGORY,
		type: 'subcategory',
		properties: {
			forceIncludeNodes: [WEBHOOK_NODE_TYPE, EMAIL_IMAP_NODE_TYPE],
			title: 'App Trigger Nodes',
			icon: 'satellite-dish',
		},
	};
	const scheduleTrigger: NodeViewItem = {
		key: SCHEDULE_TRIGGER_NODE_TYPE,
		type: 'node',
		category: [CORE_NODES_CATEGORY],
		properties: {
			group: [],
			name: SCHEDULE_TRIGGER_NODE_TYPE,
			displayName: i18n.baseText('nodeCreator.triggerHelperPanel.scheduleTriggerDisplayName'),
			description: i18n.baseText('nodeCreator.triggerHelperPanel.scheduleTriggerDescription'),
			icon: 'fa:clock',
		},
	};
	const webhookTrigger: NodeViewItem = {
		key: WEBHOOK_NODE_TYPE,
		type: 'node',
		category: [CORE_NODES_CATEGORY],
		properties: {
			group: [],
			name: WEBHOOK_NODE_TYPE,
			displayName: i18n.baseText('nodeCreator.triggerHelperPanel.webhookTriggerDisplayName'),
			description: i18n.baseText('nodeCreator.triggerHelperPanel.webhookTriggerDescription'),
			icon: 'node:webhook',
		},
	};
	const formTrigger: NodeViewItem = {
		key: FORM_TRIGGER_NODE_TYPE,
		type: 'node',
		category: [CORE_NODES_CATEGORY],
		properties: {
			group: [],
			name: FORM_TRIGGER_NODE_TYPE,
			displayName: i18n.baseText('nodeCreator.triggerHelperPanel.formTriggerDisplayName'),
			description: i18n.baseText('nodeCreator.triggerHelperPanel.formTriggerDescription'),
			icon: 'node:form-trigger',
		},
	};
	const workflowTrigger: NodeViewItem = {
		key: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
		type: 'node',
		category: [CORE_NODES_CATEGORY],
		properties: {
			group: [],
			name: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
			displayName: i18n.baseText('nodeCreator.triggerHelperPanel.workflowTriggerDisplayName'),
			description: i18n.baseText('nodeCreator.triggerHelperPanel.workflowTriggerDescription'),
			icon: 'fa:sign-out-alt',
		},
	};
	const chatTrigger: NodeViewItem = {
		key: CHAT_TRIGGER_NODE_TYPE,
		type: 'node',
		category: [CORE_NODES_CATEGORY],
		properties: {
			group: [],
			name: CHAT_TRIGGER_NODE_TYPE,
			displayName: i18n.baseText('nodeCreator.triggerHelperPanel.chatTriggerDisplayName'),
			description: i18n.baseText('nodeCreator.triggerHelperPanel.chatTriggerDescription'),
			icon: 'fa:comments',
		},
	};
	const otherTriggers: NodeViewItem = {
		type: 'subcategory',
		key: OTHER_TRIGGER_NODES_SUBCATEGORY,
		category: CORE_NODES_CATEGORY,
		properties: {
			title: OTHER_TRIGGER_NODES_SUBCATEGORY,
			icon: 'folder-open',
		},
	};

	const defaultOrder: NodeViewItem[] = [
		manualTrigger,
		appTriggers,
		scheduleTrigger,
		webhookTrigger,
		formTrigger,
		workflowTrigger,
		chatTrigger,
		...(evaluationTriggerNode ? [evaluationTriggerNode] : []),
		otherTriggers,
	];

	// Experiment cleanup (P-GROX-1969 trigger picker schedule first)
	// Treatment: the schedule comes first as the suggestion, and the manual trigger comes second as
	// the option for one-time runs. The other triggers keep their order. Removal: keep
	// `defaultOrder` and drop this block.
	const scheduleFirstOrder: NodeViewItem[] | null =
		useTriggerPickerScheduleFirstStore().shouldPutScheduleFirst()
			? [
					{
						...scheduleTrigger,
						properties: {
							...scheduleTrigger.properties,
							tag: {
								text: i18n.baseText('experiments.triggerPickerScheduleFirst.suggested'),
								pill: true,
								variant: 'primary',
							},
						},
					},
					{
						...manualTrigger,
						properties: {
							...manualTrigger.properties,
							description: i18n.baseText(
								'experiments.triggerPickerScheduleFirst.manualDescription',
							),
							tag: {
								text: i18n.baseText('experiments.triggerPickerScheduleFirst.oneTime'),
								pill: true,
								variant: 'filled',
							},
						},
					},
					...defaultOrder.filter((item) => item !== scheduleTrigger && item !== manualTrigger),
				]
			: null;
	// EOF Experiment cleanup

	const view: NodeView = {
		value: TRIGGER_NODE_CREATOR_VIEW,
		title: i18n.baseText('nodeCreator.triggerHelperPanel.selectATrigger'),
		subtitle: i18n.baseText('nodeCreator.triggerHelperPanel.selectATriggerDescription'),
		items: [...(scheduleFirstOrder ?? defaultOrder), getAddEmptyGroupCommand(i18n)],
	};

	return view;
}

export function RegularView(nodes: SimplifiedNodeType[]) {
	const i18n = useI18n();

	const popularItemsSubcategory = [
		SET_NODE_TYPE,
		CODE_NODE_TYPE,
		DATA_TABLE_NODE_TYPE,
		DATETIME_NODE_TYPE,
	];

	const view: NodeView = {
		value: REGULAR_NODE_CREATOR_VIEW,
		title: i18n.baseText('nodeCreator.triggerHelperPanel.whatHappensNext'),
		items: [
			{
				key: DEFAULT_SUBCATEGORY,
				type: 'subcategory',
				properties: {
					title: 'App Regular Nodes',
					icon: 'globe',
					forceIncludeNodes: [RSS_READ_NODE_TYPE, EMAIL_SEND_NODE_TYPE],
				},
			},
			{
				type: 'subcategory',
				key: TRANSFORM_DATA_SUBCATEGORY,
				category: CORE_NODES_CATEGORY,
				properties: {
					title: TRANSFORM_DATA_SUBCATEGORY,
					icon: 'pencil',
					sections: [
						{
							key: 'popular',
							title: i18n.baseText('nodeCreator.sectionNames.popular'),
							items: popularItemsSubcategory,
						},
						{
							key: 'addOrRemove',
							title: i18n.baseText('nodeCreator.sectionNames.transform.addOrRemove'),
							items: [
								FILTER_NODE_TYPE,
								REMOVE_DUPLICATES_NODE_TYPE,
								SPLIT_OUT_NODE_TYPE,
								LIMIT_NODE_TYPE,
							],
						},
						{
							key: 'combine',
							title: i18n.baseText('nodeCreator.sectionNames.transform.combine'),
							items: [SUMMARIZE_NODE_TYPE, AGGREGATE_NODE_TYPE, MERGE_NODE_TYPE],
						},
						{
							key: 'convert',
							title: i18n.baseText('nodeCreator.sectionNames.transform.convert'),
							items: [
								HTML_NODE_TYPE,
								MARKDOWN_NODE_TYPE,
								XML_NODE_TYPE,
								CRYPTO_NODE_TYPE,
								EXTRACT_FROM_FILE_NODE_TYPE,
								CONVERT_TO_FILE_NODE_TYPE,
								COMPRESSION_NODE_TYPE,
								EDIT_IMAGE_NODE_TYPE,
							],
						},
					],
				},
			},
			{
				type: 'subcategory',
				key: FLOWS_CONTROL_SUBCATEGORY,
				category: CORE_NODES_CATEGORY,
				properties: {
					title: FLOWS_CONTROL_SUBCATEGORY,
					icon: 'flow',
					sections: [
						{
							key: 'popular',
							title: i18n.baseText('nodeCreator.sectionNames.popular'),
							items: [FILTER_NODE_TYPE, IF_NODE_TYPE, SPLIT_IN_BATCHES_NODE_TYPE, MERGE_NODE_TYPE],
						},
					],
				},
			},
			{
				type: 'subcategory',
				key: HELPERS_SUBCATEGORY,
				category: CORE_NODES_CATEGORY,
				properties: {
					title: HELPERS_SUBCATEGORY,
					icon: 'briefcase',
					sections: [
						{
							key: 'popular',
							title: i18n.baseText('nodeCreator.sectionNames.popular'),
							items: [
								HTTP_REQUEST_NODE_TYPE,
								WEBHOOK_NODE_TYPE,
								CODE_NODE_TYPE,
								DATA_TABLE_NODE_TYPE,
							],
						},
					],
				},
			},
			// To add node to this subcategory:
			// - add "HITL" to the "categories" property of the node's codex
			// - add "HITL": ["Human in the Loop"] to the "subcategories" property of the node's codex
			// node has to have the "sendAndWait" operation, if a new operation needs to be included here:
			// - update getHumanInTheLoopActions in packages/frontend/editor-ui/src/components/Node/NodeCreator/Modes/NodesMode.vue
			{
				type: 'subcategory',
				key: HITL_SUBCATEGORY,
				category: HUMAN_IN_THE_LOOP_CATEGORY,
				properties: {
					title: HITL_SUBCATEGORY,
					icon: 'user',
					sections: [
						{
							key: 'sendAndWait',
							title: i18n.baseText('nodeCreator.sectionNames.sendAndWait'),
							items: getSendAndWaitNodes(nodes),
						},
					],
				},
			},
		],
	};

	view.items.unshift({
		key: AI_NODE_CREATOR_VIEW,
		type: 'view',
		properties: {
			title: i18n.baseText('nodeCreator.aiPanel.langchainAiNodes'),
			icon: 'robot',
			description: i18n.baseText('nodeCreator.aiPanel.nodesForAi'),
			borderless: true,
		},
	} as NodeViewItem);

	view.items.push({
		type: 'section',
		key: 'additional-workflow-elements',
		title: '',
		children: [
			{
				uuid: 'additional-workflow-elements-trigger',
				key: TRIGGER_NODE_CREATOR_VIEW,
				type: 'view',
				properties: {
					title: i18n.baseText('nodeCreator.triggerHelperPanel.addAnotherTrigger'),
					icon: 'zap',
					description: i18n.baseText('nodeCreator.triggerHelperPanel.addAnotherTriggerDescription'),
				},
			} satisfies ViewCreateElement,
		],
		hideHeader: true,
	});

	view.items.push(getAddEmptyGroupCommand(i18n));

	return view;
}

export function HitlToolView(nodes: SimplifiedNodeType[]): NodeView {
	const i18n = useI18n();

	// Filter nodes whose name ends with 'HitlTool'
	const hitlToolNodes = nodes
		.filter((node) => isHitlToolType(node.name))
		.map(getNodeView)
		.sort((a, b) => a.properties.displayName.localeCompare(b.properties.displayName));

	return {
		value: HUMAN_IN_THE_LOOP_CATEGORY,
		title: i18n.baseText('nodeCreator.subcategoryNames.humanInTheLoop'),
		items: hitlToolNodes,
		nodeIcon: {
			type: 'icon',
			name: 'badge-check',
		},
	};
}

export const NODE_CREATOR_VIEWS: Record<NodeFilterType, (nodes: SimplifiedNodeType[]) => NodeView> =
	{
		[TRIGGER_NODE_CREATOR_VIEW]: TriggerView,
		[REGULAR_NODE_CREATOR_VIEW]: RegularView,
		[AI_NODE_CREATOR_VIEW]: AIView,
		[AI_OTHERS_NODE_CREATOR_VIEW]: AINodesView,
		[AI_UNCATEGORIZED_CATEGORY]: AINodesView,
		[AI_EVALUATION]: AINodesView,
		[HUMAN_IN_THE_LOOP_CATEGORY]: HitlToolView,
	};

export function isNodeCreatorView(key: string): key is NodeFilterType {
	return Object.hasOwn(NODE_CREATOR_VIEWS, key);
}

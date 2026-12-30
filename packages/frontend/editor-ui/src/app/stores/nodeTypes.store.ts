import type {
	ActionResultRequestDto,
	CommunityNodeType,
	OptionsRequestDto,
	ResourceLocatorRequestDto,
	ResourceMapperFieldsRequestDto,
} from '@n8n/api-types';
import * as nodeTypesApi from '@n8n/rest-api-client/api/nodeTypes';
import { HTTP_REQUEST_NODE_TYPE, CREDENTIAL_ONLY_HTTP_NODE_VERSION } from '@/app/constants';
import { getNodeGatingModule, AGENT_APPROVAL_MODULE, isHumanReviewNodeType } from '@n8n/constants';
import { AGENTS_MODULE_NAME } from '@/features/agents/constants';
import { STORES } from '@n8n/stores';
import type { NodeTypesByTypeNameAndVersion } from '@/Interface';
import { addHeaders, addNodeTranslation } from '@n8n/i18n';
import { getTypeFilesLocale } from '@/app/utils/typeFilesLocale';
import { omit } from '@/app/utils/typesUtils';
import type {
	INode,
	INodeInputConfiguration,
	INodeListSearchResult,
	INodeOutputConfiguration,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	INodeTypeNameVersion,
	INodeTypes,
	NodeConnectionType,
	ResourceMapperFields,
} from 'n8n-workflow';
import { ERROR_TRIGGER_NODE_TYPE, NodeConnectionTypes, NodeHelpers } from 'n8n-workflow';
import { defineStore } from 'pinia';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import * as utils from '@/app/utils/credentialOnlyNodes';
import { groupNodeTypesByNameAndType } from '@/app/utils/nodeTypes/nodeTypeTransforms';
import { computed, shallowRef } from 'vue';
import { useActionsGenerator } from '@/features/shared/nodeCreator/composables/useActionsGeneration';
import { removePreviewToken } from '@/features/shared/nodeCreator/nodeCreator.utils';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { isDataWorkerEnabled } from '@/app/workers/isDataWorkerEnabled';
import type * as DataWorker from '@/app/workers';
import { UnexpectedError } from '@n8n/errors';
import type { WorkflowObjectAccessors } from '../types';

export type NodeTypesStore = ReturnType<typeof useNodeTypesStore>;

/** Answers the node setting lists (dropdowns, resource locators, resource mappers). */
export interface NodeParameterListSource {
	getOptions: (sendData: OptionsRequestDto) => Promise<INodePropertyOptions[]>;
	getResourceLocatorResults: (
		sendData: ResourceLocatorRequestDto,
	) => Promise<INodeListSearchResult>;
	getResourceMapperFields: (
		sendData: ResourceMapperFieldsRequestDto,
	) => Promise<ResourceMapperFields>;
}

export const useNodeTypesStore = defineStore(STORES.NODE_TYPES, () => {
	// The catalog is immutable and only ever wholesale-replaced, so skip deep
	// reactivity to avoid proxying thousands of nested schema objects.
	const nodeTypes = shallowRef<NodeTypesByTypeNameAndVersion>({});

	const vettedCommunityNodeTypes = shallowRef<Map<string, CommunityNodeType>>(new Map());

	const rootStore = useRootStore();

	const actionsGenerator = useActionsGenerator();

	const settingsStore = useSettingsStore();

	// Read once, so the store never mixes two sources. A change of the flag takes effect after a reload.
	let dataWorkerEnabled: boolean | undefined;
	const usesDataWorker = () => (dataWorkerEnabled ??= isDataWorkerEnabled());

	// ---------------------------------------------------------------------------
	// #region Computed
	// ---------------------------------------------------------------------------

	const communityNodeType = computed(() => {
		return (nodeTypeName: string) => {
			// First try direct lookup by map key (package name without preview token)
			const direct = vettedCommunityNodeTypes.value.get(nodeTypeName);
			if (direct) return direct;

			// Fallback: search by nodeDescription.name (handles preview token mismatch)
			const cleanedName = removePreviewToken(nodeTypeName);
			for (const communityNode of vettedCommunityNodeTypes.value.values()) {
				const descName = communityNode.nodeDescription?.name;
				if (descName === nodeTypeName || removePreviewToken(descName ?? '') === cleanedName) {
					return communityNode;
				}
			}

			return undefined;
		};
	});

	const officialCommunityNodeTypes = computed(() =>
		Array.from(vettedCommunityNodeTypes.value.values())
			.filter(({ isOfficialNode, isInstalled }) => isOfficialNode && !isInstalled)
			.map(({ nodeDescription }) => nodeDescription),
	);

	const unofficialCommunityNodeTypes = computed(() =>
		Array.from(vettedCommunityNodeTypes.value.values())
			.filter(({ isOfficialNode, isInstalled }) => !isOfficialNode && !isInstalled)
			.map(({ nodeDescription }) => nodeDescription),
	);

	const communityNodesAndActions = computed(() => {
		return actionsGenerator.generateMergedNodesAndActions(unofficialCommunityNodeTypes.value, []);
	});

	const hasNodeTypes = computed(() => Object.keys(nodeTypes.value).length > 0);

	const allNodeTypes = computed(() => {
		return Object.values(nodeTypes.value).flatMap((nodeType) =>
			Object.keys(nodeType).map((version) => nodeType[Number(version)]),
		);
	});

	const allLatestNodeTypes = computed(() => {
		return Object.values(nodeTypes.value)
			.map((nodeVersions) => {
				const versionNumbers = Object.keys(nodeVersions).map(Number);
				return nodeVersions[Math.max(...versionNumbers)];
			})
			.filter(Boolean);
	});

	// True for a module-gated node type whose module is off. Admins can also turn agents off in settings.
	function isNodeTypeModuleDisabled(nodeTypeName: string): boolean {
		if (isHumanReviewNodeType(nodeTypeName))
			return !settingsStore.isAgentModuleActive(AGENT_APPROVAL_MODULE);
		const moduleName = getNodeGatingModule(nodeTypeName);
		if (!moduleName) return false;
		if (moduleName === AGENTS_MODULE_NAME) return !settingsStore.isAgentsEnabled;
		return !settingsStore.isModuleActive(moduleName);
	}

	const getNodeType = computed(() => {
		return (nodeTypeName: string, version?: number): INodeTypeDescription | null => {
			if (utils.isCredentialOnlyNodeType(nodeTypeName)) {
				return getCredentialOnlyNodeType.value(nodeTypeName, version);
			}

			const nodeVersions = nodeTypes.value[nodeTypeName];

			if (!nodeVersions) return null;

			const versionNumbers = Object.keys(nodeVersions).map(Number);
			const nodeType = nodeVersions[version ?? Math.max(...versionNumbers)];
			return nodeType ?? null;
		};
	});

	const isNodeDeprecated = computed(() => {
		return (node: { type: string; typeVersion: number }): boolean =>
			getNodeType.value(node.type, node.typeVersion)?.deprecated === true;
	});

	const getNodeVersions = computed(() => {
		return (nodeTypeName: string): number[] => {
			return Object.keys(nodeTypes.value[nodeTypeName] ?? {}).map(Number);
		};
	});

	const getCredentialOnlyNodeType = computed(() => {
		return (nodeTypeName: string, version?: number): INodeTypeDescription | null => {
			const credentialName = utils.getCredentialOnlyNodeCredentialType(nodeTypeName);
			const httpNode = getNodeType.value(
				HTTP_REQUEST_NODE_TYPE,
				version ?? CREDENTIAL_ONLY_HTTP_NODE_VERSION,
			);
			const credential = useCredentialsStore().getCredentialTypeByName(credentialName);
			return utils.getCredentialOnlyNodeType(httpNode, credential) ?? null;
		};
	});

	const isConfigNode = computed(() => {
		return (workflow: WorkflowObjectAccessors, node: INode, nodeTypeName: string): boolean => {
			if (!workflow.getNode(node.name)) {
				return false;
			}
			const nodeType =
				getNodeType.value(nodeTypeName) ?? communityNodeType.value(nodeTypeName)?.nodeDescription;
			if (!nodeType) {
				return false;
			}
			const outputs = NodeHelpers.getNodeOutputs(workflow, node, nodeType);
			const outputTypes = NodeHelpers.getConnectionTypes(outputs);
			return outputTypes
				? outputTypes.filter((output) => output !== NodeConnectionTypes.Main).length > 0
				: false;
		};
	});

	const isTriggerNode = computed(() => {
		return (nodeTypeName: string) => {
			const nodeType = getNodeType.value(nodeTypeName);
			return !!(nodeType && nodeType.group.includes('trigger'));
		};
	});

	const isToolNode = computed(() => {
		return (nodeTypeName: string) => {
			const nodeType = getNodeType.value(nodeTypeName);
			if (nodeType?.outputs && Array.isArray(nodeType.outputs)) {
				const outputTypes = nodeType.outputs.map(
					(output: NodeConnectionType | INodeOutputConfiguration) =>
						typeof output === 'string' ? output : output.type,
				);

				return outputTypes.includes(NodeConnectionTypes.AiTool);
			} else {
				return nodeType?.outputs.includes(NodeConnectionTypes.AiTool) ?? false;
			}
		};
	});

	const isModelNode = computed(() => {
		return (nodeTypeName: string) => {
			const nodeType = getNodeType.value(nodeTypeName);
			if (nodeType?.outputs && Array.isArray(nodeType.outputs)) {
				const outputTypes = nodeType.outputs.map(
					(output: NodeConnectionType | INodeOutputConfiguration) =>
						typeof output === 'string' ? output : output.type,
				);

				return outputTypes.includes(NodeConnectionTypes.AiLanguageModel);
			} else {
				return nodeType?.outputs.includes(NodeConnectionTypes.AiLanguageModel) ?? false;
			}
		};
	});

	const isCoreNodeType = computed(() => {
		return (nodeType: INodeTypeDescription) => {
			return nodeType.codex?.categories?.includes('Core Nodes');
		};
	});

	const visibleNodeTypes = computed(() => {
		return allLatestNodeTypes.value
			.concat(officialCommunityNodeTypes.value)
			.filter(
				(nodeType) =>
					!nodeType.hidden && !nodeType.deprecated && !isNodeTypeModuleDisabled(nodeType.name),
			);
	});

	const nativelyNumberSuffixedDefaults = computed(() => {
		return allNodeTypes.value.reduce<string[]>((acc, cur) => {
			if (/\d$/.test(cur.defaults.name as string)) acc.push(cur.defaults.name as string);
			return acc;
		}, []);
	});

	const visibleNodeTypesByOutputConnectionTypeNames = computed(() => {
		const nodesByOutputType = visibleNodeTypes.value.reduce(
			(acc, node) => {
				const outputTypes = node.outputs;
				if (Array.isArray(outputTypes)) {
					outputTypes.forEach((value: NodeConnectionType | INodeOutputConfiguration) => {
						const outputType = typeof value === 'string' ? value : value.type;
						if (!acc[outputType]) {
							acc[outputType] = [];
						}
						acc[outputType].push(node.name);
					});
				} else {
					// If outputs is not an array, it must be a string expression
					// in which case we'll try to match all possible non-main output types that are supported
					const connectorTypes: NodeConnectionType[] = [
						NodeConnectionTypes.AiVectorStore,
						NodeConnectionTypes.AiChain,
						NodeConnectionTypes.AiDocument,
						NodeConnectionTypes.AiEmbedding,
						NodeConnectionTypes.AiLanguageModel,
						NodeConnectionTypes.AiMemory,
						NodeConnectionTypes.AiOutputParser,
						NodeConnectionTypes.AiTextSplitter,
						NodeConnectionTypes.AiTool,
					];
					connectorTypes.forEach((outputType: NodeConnectionType) => {
						if (outputTypes.includes(outputType)) {
							acc[outputType] = acc[outputType] || [];
							acc[outputType].push(node.name);
						}
					});
				}

				return acc;
			},
			{} as { [key: string]: string[] },
		);

		return nodesByOutputType;
	});

	const visibleNodeTypesByInputConnectionTypeNames = computed(() => {
		const nodesByOutputType = visibleNodeTypes.value.reduce(
			(acc, node) => {
				const inputTypes = node.inputs;
				if (Array.isArray(inputTypes)) {
					inputTypes.forEach(
						(value: NodeConnectionType | INodeOutputConfiguration | INodeInputConfiguration) => {
							const outputType = typeof value === 'string' ? value : value.type;
							if (!acc[outputType]) {
								acc[outputType] = [];
							}
							acc[outputType].push(node.name);
						},
					);
				}

				return acc;
			},
			{} as { [key: string]: string[] },
		);

		return nodesByOutputType;
	});

	const isConfigurableNode = computed(() => {
		return (
			workflow: WorkflowObjectAccessors,
			node: INode,
			nodeTypeName: string,
			nodeTypeVersion?: number,
		): boolean => {
			const nodeType = getNodeType.value(nodeTypeName, nodeTypeVersion);
			if (nodeType === null) {
				return false;
			}
			const inputs = NodeHelpers.getNodeInputs(workflow, node, nodeType);
			const inputTypes = NodeHelpers.getConnectionTypes(inputs);

			return inputTypes
				? inputTypes.filter((input) => input !== NodeConnectionTypes.Main).length > 0
				: false;
		};
	});

	// #endregion

	// ---------------------------------------------------------------------------
	// #region Methods
	// ---------------------------------------------------------------------------

	const mergeNodeTypes = (newNodeTypes: INodeTypeDescription[]) => {
		const groupedNodeTypes = groupNodeTypesByNameAndType(newNodeTypes);
		nodeTypes.value = {
			...nodeTypes.value,
			...groupedNodeTypes,
		};
	};

	const setNodeTypes = (newNodeTypes: INodeTypeDescription[] = []) => {
		if (usesDataWorker()) {
			throw new UnexpectedError('Node types can only come from the data worker');
		}
		mergeNodeTypes(newNodeTypes);
	};

	// With the data worker, the cache holds only what the worker returned, and its `ETag`.
	let cachedEtag: string | null = null;
	let lastRead = 0;
	let lastAppliedRead = 0;

	// Replaces the cache, so removed types leave it. A read that ends after a newer one is dropped.
	const readNodeTypesFromDataWorker = async (worker: typeof DataWorker) => {
		const read = ++lastRead;
		const snapshot = await worker.getAllNodeTypes();
		if (snapshot.nodeTypes.length === 0) {
			throw new UnexpectedError('The data worker holds no node types');
		}
		if (read < lastAppliedRead) return;

		lastAppliedRead = read;
		cachedEtag = snapshot.etag;
		nodeTypes.value = groupNodeTypesByNameAndType(snapshot.nodeTypes);
	};

	// App initialization connects the data worker, and calls this when another tab changed the node types.
	const onDataWorkerNodeTypesChanged = (etag: string | null) => {
		// Without an ETag, as behind a proxy that strips it, every notice is read.
		if (etag !== null && etag === cachedEtag) return;
		import('@/app/workers').then(readNodeTypesFromDataWorker).catch((error: unknown) => {
			console.error('Failed to read the changed node types from the data worker', error);
		});
	};

	// The worker syncs with the server first, then the cache is replaced from the worker.
	const syncNodeTypesFromDataWorker = async () => {
		const worker = await import('@/app/workers');
		await worker.syncNodeTypes();
		await readNodeTypesFromDataWorker(worker);
	};

	const removeNodeTypes = async (nodeTypesToRemove: INodeTypeDescription[]) => {
		// The server rewrites types/nodes.json before it sends the removal, so a sync removes the type.
		if (usesDataWorker()) {
			await syncNodeTypesFromDataWorker();
			return;
		}
		nodeTypes.value = nodeTypesToRemove.reduce(
			(oldNodes, newNodeType) => omit(newNodeType.name, oldNodes),
			nodeTypes.value,
		);
	};

	const getNodesInformation = async (
		nodeInfos: INodeTypeNameVersion[],
		replace = true,
	): Promise<INodeTypeDescription[]> => {
		const nodesInformation = usesDataWorker()
			? await (await import('@/app/workers')).getNodesInformation(nodeInfos)
			: await nodeTypesApi.getNodesInformation(rootStore.restApiContext, nodeInfos);

		nodesInformation.forEach((nodeInformation) => {
			if (nodeInformation.translation) {
				const nodeType = nodeInformation.name.replace('n8n-nodes-base.', '');

				addNodeTranslation({ [nodeType]: nodeInformation.translation }, rootStore.defaultLocale);
			}
		});
		if (replace) mergeNodeTypes(nodesInformation);

		return nodesInformation;
	};

	const getFullNodesProperties = async (
		nodesToBeFetched: INodeTypeNameVersion[],
		replaceNodeTypes = true,
	) => {
		const credentialsStore = useCredentialsStore();
		await credentialsStore.fetchCredentialTypes(true);
		if (replaceNodeTypes) {
			await getNodesInformation(nodesToBeFetched);
		}
	};

	const getNodeTypes = async () => {
		// No REST fallback: a broken data worker shows the types-load error.
		if (usesDataWorker()) {
			await syncNodeTypesFromDataWorker();
			return;
		}

		const locale = getTypeFilesLocale();
		const nodeTypes = await nodeTypesApi.getNodeTypes(rootStore.baseUrl, locale);

		if (nodeTypes.length) {
			setNodeTypes(nodeTypes);
			nodeTypesLocale = locale;
		}
	};

	// The language of the loaded node types. A user of a different language can sign in without
	// a page reload, so the editor loads the node types again for that user.
	let nodeTypesLocale: string | undefined;

	// Callers that start while a load runs share that load, so the editor sends one request.
	// The promise is cleared when the load ends, so a failed load can retry on the next call.
	let nodeTypesLoad: Promise<void> | undefined;

	const loadNodeTypesIfNotLoaded = async () => {
		const isCurrentLocale = usesDataWorker() || nodeTypesLocale === getTypeFilesLocale();
		if (hasNodeTypes.value && isCurrentLocale) {
			return;
		}

		nodeTypesLoad ??= getNodeTypes().finally(() => {
			nodeTypesLoad = undefined;
		});
		await nodeTypesLoad;
	};

	const getNodeTranslationHeaders = async () => {
		const headers = await nodeTypesApi.getNodeTranslationHeaders(rootStore.restApiContext);

		if (headers) {
			addHeaders(headers, rootStore.defaultLocale);
		}
	};

	const parameterListSource = shallowRef<NodeParameterListSource | null>(null);

	/**
	 * True while a source answers the node setting lists. These lists do not come from the real
	 * service, so the editor must not reset saved values or the saved schema against them.
	 */
	const isParameterListSourceActive = computed(() => parameterListSource.value !== null);

	/**
	 * Lets the source answer the node setting lists until the returned function runs. An agent
	 * test chat uses it, so its lists come from the test world.
	 */
	const setParameterListSource = (source: NodeParameterListSource) => {
		parameterListSource.value = source;
		return () => {
			if (parameterListSource.value === source) parameterListSource.value = null;
		};
	};

	const getNodeParameterOptions = async (sendData: OptionsRequestDto) => {
		const source = parameterListSource.value;
		if (source) return await source.getOptions(sendData);
		return await nodeTypesApi.getNodeParameterOptions(rootStore.restApiContext, sendData);
	};

	const getResourceLocatorResults = async (sendData: ResourceLocatorRequestDto) => {
		const source = parameterListSource.value;
		if (source) return await source.getResourceLocatorResults(sendData);
		return await nodeTypesApi.getResourceLocatorResults(rootStore.restApiContext, sendData);
	};

	const getResourceMapperFields = async (sendData: ResourceMapperFieldsRequestDto) => {
		try {
			const source = parameterListSource.value;
			if (source) return await source.getResourceMapperFields(sendData);
			return await nodeTypesApi.getResourceMapperFields(rootStore.restApiContext, sendData);
		} catch (error) {
			return null;
		}
	};

	const getLocalResourceMapperFields = async (sendData: ResourceMapperFieldsRequestDto) => {
		try {
			return await nodeTypesApi.getLocalResourceMapperFields(rootStore.restApiContext, sendData);
		} catch (error) {
			return null;
		}
	};

	const getNodeParameterActionResult = async (sendData: ActionResultRequestDto) => {
		return await nodeTypesApi.getNodeParameterActionResult(rootStore.restApiContext, sendData);
	};

	const fetchCommunityNodePreviews = async () => {
		if (!settingsStore.isCommunityNodesFeatureEnabled) {
			return;
		}
		areCommunityNodePreviewsOutdated = false;
		try {
			const communityNodeTypes = await nodeTypesApi.fetchCommunityNodeTypes(
				rootStore.restApiContext,
			);

			vettedCommunityNodeTypes.value = new Map(
				communityNodeTypes.map((nodeType) => [nodeType.name, nodeType]),
			);
		} catch (error) {
			vettedCommunityNodeTypes.value = new Map();
		}
	};

	let communityNodePreviewsLoad: Promise<void> | undefined;
	let areCommunityNodePreviewsOutdated = false;

	/** Another tab or user changed a package, so the previews have an old installation state. */
	const invalidateCommunityNodePreviews = () => {
		areCommunityNodePreviewsOutdated = true;
	};

	/**
	 * The list has several megabytes, so it loads again only after a package changed.
	 */
	const loadCommunityNodePreviewsIfNotLoaded = async () => {
		if (vettedCommunityNodeTypes.value.size > 0 && !areCommunityNodePreviewsOutdated) return;
		communityNodePreviewsLoad ??= fetchCommunityNodePreviews().finally(() => {
			communityNodePreviewsLoad = undefined;
		});
		await communityNodePreviewsLoad;
	};

	const getCommunityNodeAttributes = async (nodeName: string) => {
		if (!settingsStore.isCommunityNodesFeatureEnabled) {
			return null;
		}

		try {
			return await nodeTypesApi.fetchCommunityNodeAttributes(
				rootStore.restApiContext,
				removePreviewToken(nodeName),
			);
		} catch (error) {
			return null;
		}
	};

	// True for types the instance does not load (NODES_EXCLUDE, NODES_INCLUDE). Vetted community
	// types stay available: the node creator offers them for installation. Before the types load,
	// nothing counts as unavailable, so callers do not hide or skip every node.
	function isNodeTypeUnavailable(nodeTypeName: string): boolean {
		if (Object.keys(nodeTypes.value).length === 0) return false;
		return (
			!getNodeType.value(removePreviewToken(nodeTypeName)) && !communityNodeType.value(nodeTypeName)
		);
	}

	const getIsNodeInstalled = computed(() => {
		return (nodeTypeName: string) => {
			const cleanedNodeTypeName = removePreviewToken(nodeTypeName);
			return (
				!!getNodeType.value(cleanedNodeTypeName) ||
				!!communityNodeType.value(cleanedNodeTypeName)?.isInstalled
			);
		};
	});

	function getAllNodeTypes(): INodeTypes {
		const nodeTypes: INodeTypes = {
			nodeTypes: {},
			init: async (): Promise<void> => {},
			getByNameAndVersion: (nodeType: string, version?: number): INodeType | undefined => {
				const nodeTypeDescription =
					getNodeType.value(nodeType, version) ??
					communityNodeType.value(nodeType)?.nodeDescription ??
					null;
				if (nodeTypeDescription === null) {
					return undefined;
				}

				return {
					description: nodeTypeDescription,
					// As we do not have the trigger/poll functions available in the frontend
					// we use the information available to figure out what are trigger nodes
					// @ts-expect-error frontend flags triggers with a boolean
					trigger:
						(![ERROR_TRIGGER_NODE_TYPE].includes(nodeType) &&
							nodeTypeDescription.inputs.length === 0 &&
							!nodeTypeDescription.webhooks) ||
						undefined,
				};
			},
		} as unknown as INodeTypes;

		return nodeTypes;
	}

	// #endregion

	return {
		nodeTypes,
		hasNodeTypes,
		allNodeTypes,
		allLatestNodeTypes,
		getNodeType,
		isNodeDeprecated,
		getNodeVersions,
		getCredentialOnlyNodeType,
		isConfigNode,
		isTriggerNode,
		isToolNode,
		isModelNode,
		isCoreNodeType,
		visibleNodeTypes,
		nativelyNumberSuffixedDefaults,
		visibleNodeTypesByOutputConnectionTypeNames,
		visibleNodeTypesByInputConnectionTypeNames,
		isConfigurableNode,
		communityNodesAndActions,
		vettedCommunityNodeTypes,
		communityNodeType,
		officialCommunityNodeTypes,
		unofficialCommunityNodeTypes,
		fetchCommunityNodePreviews,
		loadCommunityNodePreviewsIfNotLoaded,
		invalidateCommunityNodePreviews,
		getResourceMapperFields,
		getLocalResourceMapperFields,
		getNodeParameterActionResult,
		getResourceLocatorResults,
		getNodeParameterOptions,
		setParameterListSource,
		isParameterListSourceActive,
		getNodesInformation,
		getFullNodesProperties,
		getNodeTypes,
		getAllNodeTypes,
		loadNodeTypesIfNotLoaded,
		getNodeTranslationHeaders,
		setNodeTypes,
		removeNodeTypes,
		onDataWorkerNodeTypesChanged,
		getCommunityNodeAttributes,
		getIsNodeInstalled,
		isNodeTypeUnavailable,
		isNodeTypeModuleDisabled,
	};
});

import type { InstanceAiWorkflowSetupNode } from '@n8n/api-types';
import { computed, type ComputedRef, type Ref } from 'vue';
import { isExpression } from '@/app/utils/expressions';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { isHttpRequestNodeType } from '@/features/setupPanel/setupPanel.utils';
import { isResourceLocatorValue, NodeHelpers, type INodeParameters } from 'n8n-workflow';
import type { WorkflowSetupSection } from '../workflowSetup.types';
import { buildSectionId } from '../workflowSetup.helpers';
import { AI_GATEWAY_MANAGED_TAG } from '../../constants';

export function useWorkflowSetupSections(
	setupRequests: Ref<InstanceAiWorkflowSetupNode[]> | ComputedRef<InstanceAiWorkflowSetupNode[]>,
): { sections: ComputedRef<WorkflowSetupSection[]> } {
	const nodeTypesStore = useNodeTypesStore();

	const sections = computed<WorkflowSetupSection[]>(() => {
		const result: WorkflowSetupSection[] = [];
		const primaryByMergeKey = new Map<string, WorkflowSetupSection>();

		for (const req of setupRequests.value) {
			const parameterNames = (req.editableParameters ?? []).map((parameter) => parameter.name);
			if (!req.credentialType && parameterNames.length === 0) continue;

			const credentialType = req.credentialType;
			const hasParams = parameterNames.length > 0;
			const mergeKey = buildCredentialMergeKey(req, credentialType);
			const boundCredentialKey = getSettledCredentialKey(req);
			// A node bound to its own working credential joins only a section with that same
			// credential, so a choice for another node never replaces it.
			const lookupKey =
				mergeKey && boundCredentialKey ? `${mergeKey}|bound|${boundCredentialKey}` : mergeKey;
			const existingPrimary = lookupKey ? primaryByMergeKey.get(lookupKey) : undefined;

			if (existingPrimary && !hasParams) {
				existingPrimary.credentialTargetNodes.push({
					id: req.node.id,
					name: req.node.name,
					type: req.node.type,
				});
				continue;
			}

			const node = {
				...req.node,
				parameters: dropStaleResourceLocatorCache(
					resolveParameterDefaults(req.node),
					parameterNames,
				),
			};
			const existingCred = credentialType ? req.node.credentials?.[credentialType] : undefined;
			// A preferNewCredential request opens the card unselected, so don't seed the
			// node's existing credential, or the step reads as complete and Apply
			// resubmits the one being replaced.
			const currentCredentialId =
				credentialType === undefined || req.preferNewCredential === true
					? null
					: existingCred !== undefined && '__aiGatewayManaged' in existingCred
						? AI_GATEWAY_MANAGED_TAG
						: (existingCred?.id ?? null);

			const section: WorkflowSetupSection = {
				id: buildSectionId(req.node.name, credentialType),
				...(credentialType ? { credentialType } : {}),
				targetNodeName: req.node.name,
				node,
				currentCredentialId,
				parameterNames,
				credentialTargetNodes: [{ id: req.node.id, name: req.node.name, type: req.node.type }],
				...(req.setupHint ? { setupHint: req.setupHint } : {}),
				...(req.preferNewCredential ? { preferNewCredential: true } : {}),
				...(req.existingCredentials ? { existingCredentials: req.existingCredentials } : {}),
			};

			result.push(section);
			if (lookupKey && !existingPrimary) primaryByMergeKey.set(lookupKey, section);
			// Nodes without a working credential join the first section of their type.
			if (mergeKey && !primaryByMergeKey.has(mergeKey)) primaryByMergeKey.set(mergeKey, section);
		}

		return result;
	});

	function resolveParameterDefaults(node: InstanceAiWorkflowSetupNode['node']): INodeParameters {
		const nodeType = nodeTypesStore.getNodeType(node.type, node.typeVersion);
		if (!nodeType) return node.parameters as INodeParameters;

		return (NodeHelpers.getNodeParameters(
			nodeType.properties,
			node.parameters as INodeParameters,
			true,
			true,
			node,
			nodeType,
		) ?? node.parameters) as INodeParameters;
	}

	return { sections };
}

/**
 * A resource locator with a cached display name but no value renders as if a
 * resource were selected, while its "required" issue keeps the section
 * incomplete — the user can't tell why they can't continue. Drop the stale
 * cache so the field honestly shows as unset.
 */
function dropStaleResourceLocatorCache(
	parameters: INodeParameters,
	parameterNames: string[],
): INodeParameters {
	let result = parameters;
	for (const name of parameterNames) {
		const parameter = result[name];
		if (!isResourceLocatorValue(parameter)) continue;
		const isEmpty =
			parameter.value === '' || parameter.value === null || parameter.value === undefined;
		if (!isEmpty) continue;
		if (parameter.cachedResultName === undefined && parameter.cachedResultUrl === undefined) {
			continue;
		}
		const { cachedResultName, cachedResultUrl, ...rest } = parameter;
		result = { ...result, [name]: rest };
	}
	return result;
}

/**
 * Identify the working credential that is bound to the node, or return null when the
 * slot still needs a credential. The server sets `credentialNeedsAction` when the bound
 * id does not resolve, and a `preferNewCredential` request replaces the bound credential.
 */
function getSettledCredentialKey(req: InstanceAiWorkflowSetupNode): string | null {
	if (!req.credentialType || req.credentialNeedsAction || req.preferNewCredential) return null;
	const bound = req.node.credentials?.[req.credentialType];
	if (!bound) return null;
	if ('__aiGatewayManaged' in bound) return AI_GATEWAY_MANAGED_TAG;
	return bound.id || null;
}

/**
 * Build a merge key for credential-only sections so a shared credential is
 * configured once. HTTP Request nodes only merge when they target the same
 * URL, since different hosts usually need different credentials.
 */
function buildCredentialMergeKey(
	req: InstanceAiWorkflowSetupNode,
	credentialType: string | undefined,
): string | null {
	if (!credentialType) return null;

	if (!isHttpRequestNodeType(req.node.type)) return credentialType;

	const url = req.node.parameters?.baseUrl ?? req.node.parameters?.url;
	if (typeof url !== 'string') return `${credentialType}|http|none`;
	if (isExpression(url)) return `${credentialType}|http|expr|${req.node.name}`;
	return `${credentialType}|http|${url}`;
}

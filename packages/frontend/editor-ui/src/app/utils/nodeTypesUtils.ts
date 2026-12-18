import type {
	AppliedThemeOption,
	INodeUi,
	INodeUpdatePropertiesInformation,
	NodeAuthenticationOption,
} from '@/Interface';
import type { ITemplatesNode } from '@n8n/rest-api-client/api/templates';
import {
	CORE_NODES_CATEGORY,
	MAIN_AUTH_FIELD_NAME,
	MAPPING_PARAMS,
	NON_ACTIVATABLE_TRIGGER_NODE_TYPES,
	PLACEHOLDER_FILLED_AT_EXECUTION_TIME,
	TEMPLATES_NODES_FILTER,
} from '@/app/constants';
import type { WorkflowObjectAccessors } from '@/app/types/workflow';
import { i18n as locale } from '@n8n/i18n';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { isJsonKeyObject } from '@/app/utils/typesUtils';
import {
	getActiveCredentialTypes,
	isMcpAiGatewayAuthentication,
	isResourceLocatorValue,
	type IDataObject,
	type INode,
	type INodeCredentialDescription,
	type INodeExecutionData,
	type INodeProperties,
	type INodePropertyOptions,
	type INodeTypeDescription,
	type NodeParameterValueType,
	type ResourceMapperField,
	type Themed,
} from 'n8n-workflow';
/*
	Constants and utility functions mainly used to get information about
	or manipulate node types and nodes.
*/

const CRED_KEYWORDS_TO_FILTER = ['API', 'OAuth1', 'OAuth2', 'MCP'];
const NODE_KEYWORDS_TO_FILTER = ['Trigger'];
const RESOURCE_MAPPER_FIELD_NAME_REGEX = /value\["(.+?)"\]/s;

export function getAppNameFromCredType(name: string) {
	return name
		.split(' ')
		.filter((word) => !CRED_KEYWORDS_TO_FILTER.includes(word))
		.join(' ');
}

/**
 * True when the node uses the HTTP-request proxy-auth pattern
 * (parameter key `nodeCredentialType` is present).
 */
export function hasProxyAuth(node: INodeUi): boolean {
	return Object.keys(node.parameters).includes('nodeCredentialType');
}

export function getAppNameFromNodeName(name: string) {
	return name
		.split(' ')
		.filter((word) => !NODE_KEYWORDS_TO_FILTER.includes(word))
		.join(' ');
}

export function getTriggerNodeServiceName(nodeType: INodeTypeDescription): string {
	return nodeType.displayName.replace(/ trigger/i, '');
}

/**
 * Derives the subtitle displayed under a node's name on the canvas.
 *
 * Pure function: reads only its parameters — it must not access stores or
 * `inject()`, because `useWorkflowDocumentRenderData` calls it from detached
 * effect scopes outside component setup (watch callbacks in
 * `WorkflowCanvas.vue` / `useWorkflowDiff.ts`).
 */
export function getNodeSubtitle(
	data: INode,
	nodeType: INodeTypeDescription,
	workflow: WorkflowObjectAccessors,
): string | undefined {
	if (!data) {
		return undefined;
	}

	if (data.notesInFlow) {
		return data.notes;
	}

	if (nodeType?.subtitle !== undefined) {
		try {
			return workflow.expression.getSimpleParameterValue(
				data,
				nodeType.subtitle,
				'internal',
				{},
				undefined,
				PLACEHOLDER_FILLED_AT_EXECUTION_TIME,
			) as string | undefined;
		} catch (e) {
			return undefined;
		}
	}

	if (data.parameters.operation !== undefined) {
		const operation = data.parameters.operation as string;
		if (nodeType === null) {
			return operation;
		}

		const operationData = nodeType.properties.find((property: INodeProperties) => {
			return property.name === 'operation';
		});
		if (operationData === undefined) {
			return operation;
		}

		if (operationData.options === undefined) {
			return operation;
		}

		const optionData = operationData.options.find((option) => {
			return (option as INodePropertyOptions).value === data.parameters.operation;
		});
		if (optionData === undefined) {
			return operation;
		}

		return optionData.name;
	}
	return undefined;
}

export function getActivatableTriggerNodes(nodes: INodeUi[]) {
	return nodes.filter(
		(node: INodeUi) => !node.disabled && !NON_ACTIVATABLE_TRIGGER_NODE_TYPES.includes(node.type),
	);
}

export function filterTemplateNodes(nodes: ITemplatesNode[]) {
	const notCoreNodes = nodes.filter((node: ITemplatesNode) => {
		return !(node.categories || []).some((category) => category.name === CORE_NODES_CATEGORY);
	});

	const results = notCoreNodes.length > 0 ? notCoreNodes : nodes;
	return results.filter((elem) => !TEMPLATES_NODES_FILTER.includes(elem.name));
}

export function hasExpressionMapping(value: unknown) {
	return typeof value === 'string' && !!MAPPING_PARAMS.find((param) => value.includes(param));
}

export function isValueExpression(
	parameter: INodeProperties,
	paramValue: NodeParameterValueType,
): boolean {
	if (parameter.noDataExpression === true) {
		return false;
	}
	if (typeof paramValue === 'string' && paramValue.charAt(0) === '=') {
		return true;
	}
	if (
		isResourceLocatorValue(paramValue) &&
		paramValue.value &&
		paramValue.value.toString().charAt(0) === '='
	) {
		return true;
	}
	return false;
}

export const executionDataToJson = (inputData: INodeExecutionData[]): IDataObject[] =>
	inputData.reduce<IDataObject[]>((acc, item) => {
		if (isJsonKeyObject(item)) {
			acc.push(item.json);
		}

		return acc;
	}, []);

export const hasOnlyListMode = (parameter: INodeProperties): boolean => {
	return (
		parameter.modes !== undefined &&
		parameter.modes.length === 1 &&
		parameter.modes[0].name === 'list'
	);
};

/**
 * A credential type is considered required if it has no dependencies
 * or if it's only dependency is the main authentication fields
 */
export const isRequiredCredential = (
	nodeType: INodeTypeDescription | null,
	credential: INodeCredentialDescription,
): boolean => {
	if (!credential.displayOptions?.show) {
		return true;
	}

	const mainAuthField = getMainAuthField(nodeType);
	if (mainAuthField) {
		return mainAuthField.name in credential.displayOptions.show;
	}

	return false;
};

/**
 * Find the main authentication field for the node type.
 * It's the field that node's required credential depend on
 */
export const getMainAuthField = (nodeType: INodeTypeDescription | null): INodeProperties | null => {
	if (!nodeType) {
		return null;
	}

	const credentialDependencies = getNodeAuthFields(nodeType);
	const authenticationField =
		credentialDependencies.find(
			(prop) =>
				prop.name === MAIN_AUTH_FIELD_NAME &&
				!prop.options?.find((option) => 'value' in option && option.value === 'none'),
		) ?? null;

	// If there is a field name `authentication`, use it
	// Otherwise, try to find alternative main auth field
	const mainAuthFiled =
		authenticationField ?? findAlternativeAuthField(nodeType, credentialDependencies);
	// Main authentication field has to be required
	const isFieldRequired = mainAuthFiled ? isNodeParameterRequired(nodeType, mainAuthFiled) : false;
	return mainAuthFiled && isFieldRequired ? mainAuthFiled : null;
};

/**
 * A field is considered main auth filed if:
 * 1. It is a credential dependency
 * 2. If all of it's possible values are used in credential's display options
 */
const findAlternativeAuthField = (
	nodeType: INodeTypeDescription,
	fields: INodeProperties[],
): INodeProperties | null => {
	const dependentAuthFieldValues: { [fieldName: string]: string[] } = {};
	nodeType.credentials?.forEach((cred) => {
		if (cred.displayOptions?.show) {
			for (const fieldName in cred.displayOptions.show) {
				dependentAuthFieldValues[fieldName] = (dependentAuthFieldValues[fieldName] || []).concat(
					(cred.displayOptions.show[fieldName] ?? []).map((val) => (val ? val.toString() : '')),
				);
			}
		}
	});
	const alternativeAuthField = fields.find((field) => {
		// A field can only act as an authentication selector if it offers a fixed
		// set of options whose values map to credentials. Fields without options
		// (e.g. boolean toggles) are never authentication fields — otherwise an
		// unrelated toggle that happens to gate an optional credential would be
		// mistaken for the node's main auth field.
		if (!field.options?.length) {
			return false;
		}
		let required = true;
		field.options.forEach((option) => {
			if (
				'value' in option &&
				typeof option.value === 'string' &&
				!dependentAuthFieldValues[field.name].includes(option.value)
			) {
				required = false;
			}
		});
		return required;
	});
	return alternativeAuthField || null;
};

/**
 * Gets all authentication types that a given node type supports
 */
export const getNodeAuthOptions = (
	nodeType: INodeTypeDescription | null,
	nodeVersion?: number,
): NodeAuthenticationOption[] => {
	if (!nodeType) {
		return [];
	}
	const recommendedSuffix = locale.baseText(
		'credentialEdit.credentialConfig.recommendedAuthTypeSuffix',
	);
	let options: NodeAuthenticationOption[] = [];
	const authProp = getMainAuthField(nodeType);
	// Some nodes have multiple auth fields with same name but different display options so need
	// take them all into account
	const authProps = getNodeAuthFields(nodeType, nodeVersion).filter(
		(prop) => prop.name === authProp?.name,
	);

	authProps.forEach((field) => {
		if (field.options) {
			options = options.concat(
				field.options.map((option) => {
					const optionValue = 'value' in option ? `${option.value}` : '';

					// Check if credential type associated with this auth option has overwritten properties
					let hasOverrides = false;
					const cred = getNodeCredentialForSelectedAuthType(nodeType, optionValue);
					if (cred) {
						hasOverrides =
							useCredentialsStore().getCredentialTypeByName(cred.name)?.__overwrittenProperties !==
							undefined;
					}

					return {
						name:
							// Add recommended suffix if credentials have overrides and option is not already recommended
							hasOverrides && !option.name.endsWith(recommendedSuffix)
								? `${option.name} ${recommendedSuffix}`
								: option.name,
						value: optionValue,
						// Also add in the display options so we can hide/show the option if necessary
						displayOptions: field.displayOptions,
					};
				}) || [],
			);
		}
	});
	// Gateway credits are a managed option, not a credential type that the user creates.
	options = options.filter(
		(option) =>
			!isMcpAiGatewayAuthentication(
				getNodeCredentialForSelectedAuthType(nodeType, option.value)?.name ?? '',
			),
	);
	// recommended options first; stable, so descriptor-relative order is kept within each group
	const recommended = options.filter((option) => option.name.includes(recommendedSuffix));
	const notRecommended = options.filter((option) => !option.name.includes(recommendedSuffix));
	return [...recommended, ...notRecommended];
};

export const getAllNodeCredentialForAuthType = (
	nodeType: INodeTypeDescription | null,
	authType: string,
): INodeCredentialDescription[] => {
	if (nodeType) {
		return (
			nodeType.credentials?.filter(
				(cred) => cred.displayOptions?.show && authType in (cred.displayOptions.show || {}),
			) ?? []
		);
	}

	return [];
};

export const getNodeCredentialForSelectedAuthType = (
	nodeType: INodeTypeDescription,
	authType: string,
): INodeCredentialDescription | null => {
	const authField = getMainAuthField(nodeType);
	const authFieldName = authField ? authField.name : '';
	return (
		nodeType.credentials?.find((cred) =>
			cred.displayOptions?.show?.[authFieldName]?.includes(authType),
		) || null
	);
};

export const getAuthTypeForNodeCredential = (
	nodeType: INodeTypeDescription | null | undefined,
	credentialType: INodeCredentialDescription | null | undefined,
): NodeAuthenticationOption | null => {
	if (nodeType && credentialType) {
		const authField = getMainAuthField(nodeType);
		const authFieldName = authField ? authField.name : '';
		const nodeAuthOptions = getNodeAuthOptions(nodeType);
		return (
			nodeAuthOptions.find((option) =>
				credentialType.displayOptions?.show?.[authFieldName]?.includes(option.value),
			) || null
		);
	}
	return null;
};

export const isAuthRelatedParameter = (
	authFields: INodeProperties[],
	parameter: INodeProperties,
): boolean => {
	let isRelated = false;
	authFields.forEach((prop) => {
		if (prop.displayOptions?.show && parameter.name in prop.displayOptions.show) {
			isRelated = true;
			return;
		}
	});
	return isRelated;
};

/**
 * Get all node type properties needed for determining whether to show authentication fields
 */
export const getNodeAuthFields = (
	nodeType: INodeTypeDescription | null,
	nodeVersion?: number,
): INodeProperties[] => {
	const authFields: INodeProperties[] = [];
	if (nodeType?.credentials && nodeType.credentials.length > 0) {
		nodeType.credentials.forEach((cred) => {
			if (cred.displayOptions?.show) {
				Object.keys(cred.displayOptions.show).forEach((option) => {
					const nodeFieldsForName = nodeType.properties.filter((prop) => prop.name === option);
					if (nodeFieldsForName) {
						nodeFieldsForName.forEach((nodeField) => {
							if (
								!authFields.includes(nodeField) &&
								isNodeFieldMatchingNodeVersion(nodeField, nodeVersion)
							) {
								authFields.push(nodeField);
							}
						});
					}
				});
			}
		});
	}
	return authFields;
};

export const isNodeFieldMatchingNodeVersion = (
	nodeField: INodeProperties,
	nodeVersion: number | undefined,
) => {
	if (nodeVersion && nodeField.displayOptions?.show?.['@version']) {
		return nodeField.displayOptions.show['@version']?.includes(nodeVersion);
	}
	return true;
};

export const getCredentialsRelatedFields = (
	nodeType: INodeTypeDescription | null,
	credentialType: INodeCredentialDescription | null,
): INodeProperties[] => {
	let fields: INodeProperties[] = [];
	if (nodeType && credentialType?.displayOptions?.show) {
		Object.keys(credentialType.displayOptions.show).forEach((option) => {
			fields = fields.concat(nodeType.properties.filter((prop) => prop.name === option));
		});
	}
	return fields;
};

export const updateNodeAuthType = (
	updateNodeProperties: (info: INodeUpdatePropertiesInformation) => void,
	node: INodeUi | null,
	type: string,
) => {
	if (!node) {
		return;
	}
	const nodeType = useNodeTypesStore().getNodeType(node.type, node.typeVersion);
	if (nodeType) {
		const nodeAuthField = getMainAuthField(nodeType);
		if (nodeAuthField) {
			const updateInformation: INodeUpdatePropertiesInformation = {
				name: node.name,
				properties: {
					parameters: {
						...node.parameters,
						[nodeAuthField.name]: type,
					},
				},
			};
			updateNodeProperties(updateInformation);
		}
	}
};

export const isNodeParameterRequired = (
	nodeType: INodeTypeDescription,
	parameter: INodeProperties,
): boolean => {
	if (!parameter.displayOptions?.show) {
		return true;
	}
	// If parameter itself contains 'none'?
	// Walk through dependencies and check if all their values are used in displayOptions
	Object.keys(parameter.displayOptions.show).forEach((name) => {
		const relatedField = nodeType.properties.find((prop) => {
			prop.name === name;
		});
		if (relatedField && !isNodeParameterRequired(nodeType, relatedField)) {
			return false;
		} else {
			return true;
		}
	});
	return true;
};

export const parseResourceMapperFieldName = (fullName: string) => {
	const match = fullName.match(RESOURCE_MAPPER_FIELD_NAME_REGEX);
	const fieldName = match ? match.pop() : fullName;

	return fieldName;
};

export const fieldCannotBeDeleted = (
	field: INodeProperties | ResourceMapperField,
	showMatchingColumnsSelector: boolean,
	resourceMapperMode = '',
	matchingFields: string[] = [],
): boolean => {
	const fieldIdentifier = 'id' in field ? field.id : field.name;
	return (
		(resourceMapperMode === 'add' && field.required === true) ||
		isMatchingField(fieldIdentifier, matchingFields, showMatchingColumnsSelector)
	);
};

export const isResourceMapperFieldListStale = (
	oldFields: ResourceMapperField[],
	newFields: ResourceMapperField[],
): boolean => {
	if (oldFields.length !== newFields.length) {
		return true;
	}

	// Create map for O(1) lookup
	const newFieldsMap = new Map(newFields.map((field) => [field.id, field]));

	// Check if any fields were removed or modified
	for (const oldField of oldFields) {
		const newField = newFieldsMap.get(oldField.id);

		// Field was removed
		if (!newField) {
			return true;
		}

		// Check if any properties changed
		if (
			oldField.displayName !== newField.displayName ||
			oldField.required !== newField.required ||
			oldField.defaultMatch !== newField.defaultMatch ||
			oldField.display !== newField.display ||
			oldField.canBeUsedToMatch !== newField.canBeUsedToMatch ||
			oldField.type !== newField.type
		) {
			return true;
		}
	}

	return false;
};

/**
 * Detects a resource mapper schema that was authored (e.g. by an AI builder, or
 * hand-edited) rather than loaded from its source. Loaders always populate
 * `readOnly` and `removed`; an authored schema omits them. Such schemas render
 * with broken/outdated inputs, so callers can use this to decide whether to
 * reconcile against the live source on open instead of just flagging it stale.
 */
export const isResourceMapperSchemaIncomplete = (fields: ResourceMapperField[]): boolean => {
	return fields.some((field) => field.readOnly === undefined || field.removed === undefined);
};

export const isMatchingField = (
	field: string,
	matchingFields: string[],
	showMatchingColumnsSelector: boolean,
): boolean => {
	const fieldName = parseResourceMapperFieldName(field);
	if (fieldName) {
		return showMatchingColumnsSelector && (matchingFields || []).includes(fieldName);
	}
	return false;
};

/**
 * True when the node picks its credential type through parameters rather than
 * through the node type's declared credentials (HTTP Request and friends).
 */
export function usesParameterSelectedCredentials(node: INodeUi): boolean {
	return hasProxyAuth(node) || Object.keys(node.parameters ?? {}).includes('genericAuthType');
}

/**
 * Credential types the node type declares whose visibility does not depend on the
 * auth-mode parameter (`authentication`). These sit alongside the auth-mode
 * credential rather than being alternatives to it — HTTP Request's `httpSslAuth`
 * is gated on the `provideSslCertificates` node setting — so switching auth types
 * must not remove them. Types gated on `authentication` (e.g. HTTP Request v2's
 * v1-era `httpBasicAuth`, which its current `authentication` values can never
 * show) stay removable.
 */
function getAuthModeIndependentCredentials(nodeType: INodeTypeDescription | null): Set<string> {
	const types = new Set<string>();

	for (const credential of nodeType?.credentials ?? []) {
		const { show, hide } = credential.displayOptions ?? {};
		const dependsOnAuthMode = [show, hide].some(
			(rules) =>
				rules !== undefined &&
				(MAIN_AUTH_FIELD_NAME in rules || `/${MAIN_AUTH_FIELD_NAME}` in rules),
		);

		if (!dependsOnAuthMode) {
			types.add(credential.name);
		}
	}

	return types;
}

/**
 * Returns the credential type names in `node.credentials` that are safe to remove
 * because the node's current configuration doesn't use them (see
 * `getActiveCredentialTypes` in n8n-workflow).
 *
 * Returns an empty array when the active set cannot be determined statically
 * (e.g. unknown node type or an expression in a credential-type parameter), since
 * removing a credential that may be in use is worse than keeping a stale one.
 */
export function getInactiveCredentials(
	node: INodeUi,
	nodeType: INodeTypeDescription | null,
): string[] {
	if (!node.credentials) {
		return [];
	}

	const activeTypes = getActiveCredentialTypes(node, nodeType);
	if (!activeTypes) {
		return [];
	}

	// Parameter-selected credentials are the ones that accumulate on an auth switch,
	// and they used to be kept wholesale on save. Only remove what the auth mode
	// itself governs there, so an unrelated declared credential isn't collateral
	// damage. Nodes on the declared path keep matching the save-time display filter.
	const keepRegardlessOfAuthMode = usesParameterSelectedCredentials(node)
		? getAuthModeIndependentCredentials(nodeType)
		: new Set<string>();

	return Object.keys(node.credentials).filter(
		(type) => !activeTypes.has(type) && !keepRegardlessOfAuthMode.has(type),
	);
}

export const getThemedValue = <T extends string>(
	value: Themed<T> | T | undefined,
	theme: AppliedThemeOption = 'light',
): T | null => {
	if (!value) {
		return null;
	}

	if (typeof value === 'string') {
		return value;
	}

	return value[theme];
};

/**
 * A parameter with the English copy of its label. The backend sets `englishDisplayName` on a
 * parameter whose label it translates, only when the instance runs with `N8N_CANVAS_ONLY=true`
 * and with translation files in the folder of `N8N_LOCALES_DIR`.
 *
 * Why this type is here, and the field is not on `INodeProperties` of `n8n-workflow`:
 * - `INodeProperties` is the contract for node authors. A field there shows to each author, and
 *   a node could set it. No node sets this field. Only the backend writes it, into the
 *   translated copy of a description.
 * - The field has one reader, `getEnglishDisplayName`.
 * - The field is a workaround. A field on a public type is difficult to remove.
 *
 * The ticket API-782 removes the field.
 */
export type ParameterWithEnglishDisplayName = INodeProperties & { englishDisplayName?: string };

/**
 * Returns the English label of a parameter. `displayName` can hold a translation.
 *
 * This function is temporary and has one caller: the node creator, which finds the events
 * parameter of a trigger node by its English label. Do not add a caller. Make a decision on the
 * name of a parameter, an option value, a node type or a node group, and not on a label.
 *
 * The comment on `englishDisplayName` in `packages/cli/src/services/locales/node-translations.ts`
 * gives the reason for the field and the steps to remove it.
 */
export function getEnglishDisplayName(parameter: ParameterWithEnglishDisplayName): string {
	return parameter.englishDisplayName ?? parameter.displayName;
}

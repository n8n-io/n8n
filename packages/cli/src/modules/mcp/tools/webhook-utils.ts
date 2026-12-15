import type { CredentialsFinderService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import {
	WEBHOOK_NODE_TYPE,
	SCHEDULE_TRIGGER_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	CHAT_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	NodeHelpers,
	type ICredentialDataDecryptedObject,
	type INode,
	type INodeType,
	type INodeTypes,
} from 'n8n-workflow';

import type { CredentialsService } from '@/credentials/credentials.service';
import {
	isPassthroughTrigger,
	listWorkflowInputFields,
} from '@/workflows/callable/callable-workflow-input';

import {
	hasHttpHeaderAuthDecryptedData,
	hasJwtPemKeyDecryptedData,
	hasJwtSecretDecryptedData,
} from '../mcp.typeguards';
import type { MCPTriggersMap } from '../mcp.types';
import { getExecuteWorkflowCallExample } from './workflow-inputs';

export type WebhookEndpoints = {
	webhook: string;
	webhookTest: string;
};

type WebhookCredentialRequirement =
	| { type: 'none' }
	| { type: 'basic' }
	// headerName and variant are unset when the credential cannot be read.
	| { type: 'header'; headerName?: string }
	| { type: 'jwt'; variant?: 'secret' | 'pem-key' };

type WebhookNodeDetails = {
	nodeName: string;
	productionUrl: string;
	testUrl: string;
	httpMethod: string;
	responseModeDescription: string;
	credentials: WebhookCredentialRequirement;
};

/**
 * `isFullPath` lives on the node type's webhook description, not on the node's
 * parameters. When it resolves to false, getNodeWebhookUrl prefixes the node's
 * webhookId, producing a URL that does not match the registered webhook.
 */
const resolveIsFullPath = (nodeTypes: INodeTypes, node: INode): boolean => {
	let nodeType: INodeType | undefined;
	try {
		nodeType = nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
	} catch {
		return false;
	}
	const webhookDescription = nodeType?.description.webhooks?.find(
		(webhook) => webhook.restartWebhook !== true,
	);
	// The value can be an expression, but the Webhook node (the only type routed
	// here) defines it as a static boolean; treat anything else as false.
	return webhookDescription?.isFullPath === true;
};

// Normalizes endpoint segment (strips leading/trailing slashes) and joins with the node path.
const buildEndpointBaseUrl = (baseUrl: string, endpoint: string) => {
	const trimmedBase = baseUrl.replace(/\/+$/, '');
	const trimmedEndpoint = endpoint.replace(/^\/+|\/+$/g, '');
	return trimmedEndpoint ? `${trimmedBase}/${trimmedEndpoint}` : trimmedBase;
};

const NO_PRODUCTION_TRIGGERS_NOTICE =
	'This workflow has no production triggers (Schedule, Webhook, Form, Chat, or "When Executed by Another Workflow"). It can only be executed in manual mode.';

export const getTriggerDetails = async (
	user: User,
	supportedTriggers: INode[],
	unsupportedTriggers: INode[],
	baseUrl: string,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
	nodeTypes: INodeTypes,
	endpoints: WebhookEndpoints,
	workflowId: string,
	testBaseUrl: string = baseUrl,
): Promise<string> => {
	if (supportedTriggers.length === 0) {
		if (unsupportedTriggers.length > 0) {
			const names = unsupportedTriggers.map((trigger) => trigger.name).join(', ');
			return `This workflow's trigger(s) are not supported for direct execution through MCP: ${names}. Only Schedule, Webhook, Form, Chat, and "When Executed by Another Workflow" triggers can be executed directly through MCP, so this workflow cannot be executed through MCP. Its trigger(s) still run normally when the workflow is active.`;
		}
		return NO_PRODUCTION_TRIGGERS_NOTICE;
	}

	// Organize triggers by their node type
	const triggersByType: MCPTriggersMap = {
		[SCHEDULE_TRIGGER_NODE_TYPE]: [],
		[WEBHOOK_NODE_TYPE]: [],
		[FORM_TRIGGER_NODE_TYPE]: [],
		[CHAT_TRIGGER_NODE_TYPE]: [],
		[EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE]: [],
	};

	// Group triggers by type
	for (const trigger of supportedTriggers) {
		if (trigger.type in triggersByType) {
			triggersByType[trigger.type as keyof MCPTriggersMap].push(trigger);
		}
	}

	// Build response based on trigger types present
	const sections: string[] = [];

	// Handle webhook triggers
	if (triggersByType[WEBHOOK_NODE_TYPE].length > 0) {
		const webhookDetails = await getWebhookDetails(
			user,
			triggersByType[WEBHOOK_NODE_TYPE],
			baseUrl,
			credentialsService,
			credentialsFinderService,
			nodeTypes,
			endpoints,
			workflowId,
			testBaseUrl,
		);
		sections.push(webhookDetails);
	}

	// Handle chat triggers
	if (triggersByType[CHAT_TRIGGER_NODE_TYPE].length > 0) {
		sections.push(getChatTriggerDetails(triggersByType[CHAT_TRIGGER_NODE_TYPE]));
	}

	// Handle schedule triggers
	if (triggersByType[SCHEDULE_TRIGGER_NODE_TYPE].length > 0) {
		sections.push(getScheduleTriggerDetails(triggersByType[SCHEDULE_TRIGGER_NODE_TYPE]));
	}

	// Handle form triggers
	if (triggersByType[FORM_TRIGGER_NODE_TYPE].length > 0) {
		sections.push(getFormTriggerDetails(triggersByType[FORM_TRIGGER_NODE_TYPE]));
	}

	if (triggersByType[EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE].length > 0) {
		sections.push(getSubWorkflowTriggerDetails(triggersByType[EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE]));
	}

	return sections.length > 0 ? sections.join('\n\n') : NO_PRODUCTION_TRIGGERS_NOTICE;
};

const formatTriggerSection = (
	header: string,
	triggers: Array<[string, ...string[]]>,
	footer: string,
): string => {
	const items = triggers.map(([first, ...rest], index) => {
		const firstLine = triggers.length > 1 ? `${index + 1}. ${first}` : `- ${first}`;
		return [firstLine, ...rest.map((line) => `- ${line}`)].join('\n');
	});
	return [header, ...items, footer].join('\n');
};

const getScheduleTriggerDetails = (scheduleTriggers: INode[]): string =>
	formatTriggerSection(
		'Schedule trigger(s):',
		scheduleTriggers.map((node) => [`Node name: ${node.name}`]),
		`Scheduled workflows do not take inputs. To execute a specific schedule trigger, pass triggerNodeName only: ${getExecuteWorkflowCallExample(SCHEDULE_TRIGGER_NODE_TYPE)}.`,
	);

const getFormTriggerDetails = (formTriggers: INode[]): string =>
	formatTriggerSection(
		'Form trigger(s):',
		formTriggers.map((node) => [
			`Node name: ${node.name}`,
			`Form fields: ${JSON.stringify(node.parameters?.formFields ?? 'N/A')}`,
		]),
		`To execute a form trigger, pass triggerNodeName and inputs: ${getExecuteWorkflowCallExample(FORM_TRIGGER_NODE_TYPE)}.`,
	);

const describeWorkflowInputFields = (node: INode): string => {
	if (isPassthroughTrigger(node)) return 'any fields (passthrough)';
	const fields = listWorkflowInputFields(node);
	if (fields.length === 0) return 'none declared';
	return fields.map((field) => `${field.name} (${field.type ?? 'string'})`).join(', ');
};

const getSubWorkflowTriggerDetails = (subWorkflowTriggers: INode[]): string =>
	formatTriggerSection(
		'"When Executed by Another Workflow" trigger(s):',
		subWorkflowTriggers.map((node) => [
			`Node name: ${node.name}`,
			`Input fields: ${describeWorkflowInputFields(node)}`,
		]),
		`To execute this trigger, pass triggerNodeName and inputs: ${getExecuteWorkflowCallExample(EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE)}. Pass { workflowInputs: {} } when no fields are declared. A declared field you omit is null.`,
	);

const getChatTriggerDetails = (chatTriggers: INode[]): string =>
	formatTriggerSection(
		'Chat trigger(s):',
		chatTriggers.map((node) => [`Node name: ${node.name}`]),
		`To execute a chat trigger, pass triggerNodeName and inputs: ${getExecuteWorkflowCallExample(CHAT_TRIGGER_NODE_TYPE)}.`,
	);

/**
 * Creates a detailed textual description of the webhook triggers in a workflow, including URLs, methods, authentication, and response modes.
 * This helps MCP clients understand how craft a request to trigger the workflow.
 * @returns A detailed string description of the webhook triggers in the workflow.
 */
export const getWebhookDetails = async (
	user: User,
	webhookNodes: INode[],
	baseUrl: string,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
	nodeTypes: INodeTypes,
	endpoints: WebhookEndpoints,
	workflowId: string,
	testBaseUrl: string = baseUrl,
): Promise<string> => {
	const nodeDetails = await Promise.all(
		webhookNodes.map(
			async (node) =>
				await collectWebhookNodeDetails(
					user,
					node,
					baseUrl,
					credentialsService,
					credentialsFinderService,
					nodeTypes,
					endpoints,
					workflowId,
					testBaseUrl,
				),
		),
	);

	return formatWebhookDetails(nodeDetails);
};

const collectWebhookNodeDetails = async (
	user: User,
	node: INode,
	baseUrl: string,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
	nodeTypes: INodeTypes,
	endpoints: WebhookEndpoints,
	workflowId: string,
	testBaseUrl: string = baseUrl,
): Promise<WebhookNodeDetails> => {
	// Drafts can be persisted with nodes that have no `parameters` key at all
	// (the REST write paths accept them), so every access must be guarded even
	// though INode types the field as required.
	const pathParam = typeof node.parameters?.path === 'string' ? node.parameters.path : '';
	const isFullPath = resolveIsFullPath(nodeTypes, node);
	const httpMethod =
		typeof node.parameters?.httpMethod === 'string' ? node.parameters.httpMethod : 'GET';

	return {
		nodeName: node.name,
		productionUrl: NodeHelpers.getNodeWebhookUrl(
			buildEndpointBaseUrl(baseUrl, endpoints.webhook),
			workflowId,
			node,
			pathParam,
			isFullPath,
		),
		testUrl: NodeHelpers.getNodeWebhookUrl(
			buildEndpointBaseUrl(testBaseUrl, endpoints.webhookTest),
			workflowId,
			node,
			pathParam,
			isFullPath,
		),
		httpMethod,
		responseModeDescription: getResponseModeDescription(node),
		credentials: await resolveCredentialRequirement(
			user,
			node,
			credentialsService,
			credentialsFinderService,
		),
	};
};

const formatWebhookDetails = (details: WebhookNodeDetails[]): string =>
	formatTriggerSection(
		'Webhook trigger(s):',
		details.map((detail) => [
			`Node name: ${detail.nodeName}`,
			`Production URL: ${detail.productionUrl}`,
			`Test URL: ${detail.testUrl}`,
			`HTTP Method: ${detail.httpMethod}`,
			`Response Mode: ${detail.responseModeDescription}`,
			formatCredentialRequirement(detail.credentials),
		]),
		`To execute a webhook trigger, pass triggerNodeName and inputs: ${getExecuteWorkflowCallExample(WEBHOOK_NODE_TYPE)}.`,
	);

const formatCredentialRequirement = (requirement: WebhookCredentialRequirement): string => {
	switch (requirement.type) {
		case 'basic':
			return 'Credentials: This webhook requires basic authentication with a username and password that should be provided by the user.';
		case 'header':
			if (!requirement.headerName) {
				return 'Credentials: This webhook requires header authentication. The header name and value should be provided by the user.';
			}
			return `Credentials: This webhook requires a header with name "${requirement.headerName}" and a value that should be provided by the user.`;
		case 'jwt':
			if (!requirement.variant) {
				return 'Credentials: This webhook requires JWT authentication. The JWT credentials should be provided by the user.';
			}
			if (requirement.variant === 'secret') {
				return 'Credentials: This webhook requires a JWT secret that should be provided by the user.';
			}
			return 'Credentials: This webhook requires JWT private and public keys that should be provided by the user.';
		default:
			return 'No credentials required for this webhook.';
	}
};

const resolveCredentialRequirement = async (
	user: User,
	node: INode,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
): Promise<WebhookCredentialRequirement> => {
	const authType =
		typeof node.parameters?.authentication === 'string'
			? node.parameters.authentication
			: undefined;

	switch (authType) {
		case 'basicAuth':
			return { type: 'basic' };
		// Keep the auth requirement when the credential cannot be read, so the
		// webhook is not reported as open.
		case 'headerAuth': {
			const headerName = await getHeaderAuthName(
				user,
				node,
				credentialsService,
				credentialsFinderService,
			);
			return headerName ? { type: 'header', headerName } : { type: 'header' };
		}
		case 'jwtAuth': {
			const variant = await getJWTAuthVariant(
				user,
				node,
				credentialsService,
				credentialsFinderService,
			);
			return variant ? { type: 'jwt', variant } : { type: 'jwt' };
		}
	}

	return { type: 'none' };
};

const readCredentialDataForEditor = async (
	user: User,
	credentialId: string | null | undefined,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
): Promise<{ data: ICredentialDataDecryptedObject } | null> => {
	if (!credentialId) return null;

	try {
		const credential = await credentialsFinderService.findCredentialForUser(credentialId, user, [
			'credential:read',
			'credential:update',
		]);
		if (!credential) return null;
		return { data: await credentialsService.decrypt(credential) };
	} catch {
		return null;
	}
};

const getHeaderAuthName = async (
	user: User,
	node: INode,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
): Promise<string | null> => {
	const credential = await readCredentialDataForEditor(
		user,
		node.credentials?.httpHeaderAuth?.id,
		credentialsService,
		credentialsFinderService,
	);
	return hasHttpHeaderAuthDecryptedData(credential) ? credential.data.name : null;
};

const getJWTAuthVariant = async (
	user: User,
	node: INode,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
): Promise<'secret' | 'pem-key' | null> => {
	const credential = await readCredentialDataForEditor(
		user,
		node.credentials?.jwtAuth?.id,
		credentialsService,
		credentialsFinderService,
	);
	if (hasJwtSecretDecryptedData(credential)) return 'secret';
	if (hasJwtPemKeyDecryptedData(credential)) return 'pem-key';
	return null;
};

const getResponseModeDescription = (node: INode): string => {
	const responseMode =
		typeof node.parameters?.responseMode === 'string' ? node.parameters.responseMode : undefined;

	if (responseMode === 'responseNode') {
		return 'Webhook is configured to respond using "Respond to Webhook" node.';
	}

	if (responseMode === 'lastNode') {
		const responseData =
			typeof node.parameters?.responseData === 'string' ? node.parameters.responseData : undefined;
		const base = 'Webhook is configured to respond when the last node is executed. ';
		switch (responseData) {
			case 'allEntries':
				return base + 'Returns all the entries of the last node. Always returns an array.';
			case 'firstEntryBinary':
				return (
					base +
					'Returns the binary data of the first entry of the last node. Always returns a binary file.'
				);
			case 'noData':
				return base + 'Returns without a body.';
			default:
				return (
					base +
					'Returns the JSON data of the first entry of the last node. Always returns a JSON object.'
				);
		}
	}

	return 'Webhook is configured to respond immediately with the message "Workflow got started."';
};

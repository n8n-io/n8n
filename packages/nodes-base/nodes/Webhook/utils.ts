import { formatPemBlock } from '@n8n/utils/format-pem-block';
import basicAuth from 'basic-auth';
import { rm } from 'fs/promises';
import jwt from 'jsonwebtoken';
import {
	recordConsumedAuth,
	redactedHeaders,
	WAIT_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	WorkflowConfigurationError,
} from 'n8n-workflow';
import type {
	IWebhookFunctions,
	INodeExecutionData,
	IDataObject,
	ICredentialDataDecryptedObject,
	MultiPartFormData,
	INode,
	NodeTypeAndVersion,
} from 'n8n-workflow';
import * as a from 'node:assert';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { BlockList, isIPv6 } from 'node:net';

import { WebhookAuthorizationError } from './error';

export type WebhookParameters = {
	httpMethod: string | string[];
	responseMode: string;
	responseData: string;
	responseCode?: number; //typeVersion <= 1.1
	options?: {
		responseData?: string;
		responseCode?: {
			values?: {
				responseCode: number;
				customCode?: number;
			};
		};
		noResponseBody?: boolean;
	};
};

/** First Webhook version that hides the headers used by its built-in authentication. */
export const HIDE_CONSUMED_AUTH_HEADERS_VERSION = 2.3;

/** First Wait version that hides the headers used by its built-in authentication on resume. */
export const WAIT_HIDE_CONSUMED_AUTH_HEADERS_VERSION = 1.3;

const hideConsumedAuthHeadersFromVersion: Record<string, number> = {
	[WEBHOOK_NODE_TYPE]: HIDE_CONSUMED_AUTH_HEADERS_VERSION,
	[WAIT_NODE_TYPE]: WAIT_HIDE_CONSUMED_AUTH_HEADERS_VERSION,
};

/**
 * Request headers for the node output. From Webhook version 2.3 and Wait version 1.3, the
 * node shows the headers that its built-in authentication used as hidden, so their values
 * are not stored. Earlier versions keep the raw headers.
 */
export function getOutputHeaders(context: IWebhookFunctions) {
	const req = context.getRequestObject();
	const { type, typeVersion } = context.getNode();
	const firstVersion = hideConsumedAuthHeadersFromVersion[type];

	if (firstVersion !== undefined && typeVersion >= firstVersion) {
		return redactedHeaders(req);
	}

	return req.headers;
}

export const getResponseCode = (parameters: WebhookParameters) => {
	if (parameters.responseCode) {
		return parameters.responseCode;
	}
	const responseCodeOptions = parameters.options;
	if (responseCodeOptions?.responseCode?.values) {
		const { responseCode, customCode } = responseCodeOptions.responseCode.values;

		if (customCode) {
			return customCode;
		}

		return responseCode;
	}
	return 200;
};

export const getResponseData = (parameters: WebhookParameters) => {
	const { responseData, responseMode, options } = parameters;
	if (responseData) return responseData;

	if (responseMode === 'onReceived') {
		const data = options?.responseData;
		if (data) return data;
	}

	if (options?.noResponseBody) return 'noData';

	return undefined;
};

export const configuredOutputs = (parameters: WebhookParameters) => {
	const httpMethod = parameters.httpMethod;

	if (!Array.isArray(httpMethod))
		return [
			{
				type: 'main',
				displayName: httpMethod,
			},
		];

	const outputs = httpMethod.map((method) => {
		return {
			type: 'main',
			displayName: method,
		};
	});

	return outputs;
};

export const setupOutputConnection = (
	ctx: IWebhookFunctions,
	method: string,
	additionalData: {
		jwtPayload?: IDataObject;
	},
) => {
	const httpMethod = ctx.getNodeParameter('httpMethod', []) as string[] | string;
	let webhookUrl = ctx.getNodeWebhookUrl('default') as string;
	const executionMode = ctx.getMode() === 'manual' ? 'test' : 'production';

	if (executionMode === 'test') {
		webhookUrl = webhookUrl.replace('/webhook/', '/webhook-test/');
	}

	// multi methods could be set in settings of node, so we need to check if it's an array
	if (!Array.isArray(httpMethod)) {
		return (outputData: INodeExecutionData): INodeExecutionData[][] => {
			outputData.json.webhookUrl = webhookUrl;
			outputData.json.executionMode = executionMode;
			if (additionalData?.jwtPayload) {
				outputData.json.jwtPayload = additionalData.jwtPayload;
			}
			return [[outputData]];
		};
	}

	const outputIndex = httpMethod.indexOf(method.toUpperCase());
	const outputs: INodeExecutionData[][] = httpMethod.map(() => []);

	return (outputData: INodeExecutionData): INodeExecutionData[][] => {
		outputData.json.webhookUrl = webhookUrl;
		outputData.json.executionMode = executionMode;
		if (additionalData?.jwtPayload) {
			outputData.json.jwtPayload = additionalData.jwtPayload;
		}
		outputs[outputIndex] = [outputData];
		return outputs;
	};
};

export const isIpAllowed = (
	allowlist: string | string[] | undefined,
	ips: string[],
	ip?: string,
) => {
	if (allowlist === undefined || allowlist === '') {
		return true;
	}

	if (!Array.isArray(allowlist)) {
		allowlist = allowlist.split(',').map((entry) => entry.trim());
	}

	const allowList = getAllowList(allowlist);

	// Check the primary IP address with proper family detection
	if (ip) {
		const ipFamily = isIPv6(ip) ? 'ipv6' : 'ipv4';
		if (allowList.check(ip, ipFamily)) {
			return true;
		}
	}

	// Check proxy IPs with proper family detection
	if (
		ips.some((ipEntry) => {
			const ipFamily = isIPv6(ipEntry) ? 'ipv6' : 'ipv4';
			return allowList.check(ipEntry, ipFamily);
		})
	) {
		return true;
	}

	return false;
};

const getAllowList = (allowlist: string[]) => {
	const allowList = new BlockList();

	for (const entry of allowlist) {
		try {
			// Check if entry is in CIDR notation (contains /)
			if (entry.includes('/')) {
				const [network, prefixStr] = entry.split('/');
				const prefix = parseInt(prefixStr, 10);

				// Validate prefix is a number
				if (isNaN(prefix)) {
					continue;
				}

				// Detect IP type (IPv4 vs IPv6)
				const type = network.includes(':') ? 'ipv6' : 'ipv4';

				// Validate prefix range
				const maxPrefix = type === 'ipv4' ? 32 : 128;
				if (prefix < 0 || prefix > maxPrefix) {
					continue;
				}

				allowList.addSubnet(network, prefix, type);
			} else {
				// Single IP address
				const type = entry.includes(':') ? 'ipv6' : 'ipv4';
				allowList.addAddress(entry, type);
			}
		} catch {
			// Ignore invalid entries
		}
	}

	return allowList;
};

export const checkResponseModeConfiguration = (context: IWebhookFunctions) => {
	const responseMode = context.getNodeParameter('responseMode', 'onReceived') as string;
	const connectedNodes = context.getChildNodes(context.getNode().name);

	const respondToWebhookNodes = connectedNodes.filter(
		(node) => node.type === 'n8n-nodes-base.respondToWebhook',
	);

	if (respondToWebhookNodes.length === 0 && responseMode === 'responseNode') {
		throw new WorkflowConfigurationError(
			context.getNode(),
			new Error('No Respond to Webhook node found in the workflow'),
			{
				description:
					'Insert a Respond to Webhook node to your workflow to respond to the webhook or choose another option for the “Respond” parameter',
			},
		);
	}

	if (respondToWebhookNodes.length > 0 && !['responseNode', 'streaming'].includes(responseMode)) {
		// A Respond to Webhook node downstream of a Wait node resuming on
		// webhook/form and responding via Respond to Webhook node belongs to
		// that Wait node, not to this webhook.
		const descendantNames = new Set(connectedNodes.map((node) => node.name));
		const isOwnedByDownstreamWait = (respondNode: NodeTypeAndVersion) =>
			context
				.getParentNodes(respondNode.name, { includeNodeParameters: true })
				.some(
					(node) =>
						descendantNames.has(node.name) &&
						node.type === 'n8n-nodes-base.wait' &&
						!node.disabled &&
						['webhook', 'form'].includes((node.parameters?.resume as string) ?? '') &&
						node.parameters?.responseMode === 'responseNode',
				);

		const hasUnusedRespondNode = respondToWebhookNodes.some(
			(node) => !isOwnedByDownstreamWait(node),
		);

		if (hasUnusedRespondNode) {
			throw new WorkflowConfigurationError(
				context.getNode(),
				new Error('Unused Respond to Webhook node found in the workflow'),
				{
					description:
						'Set the “Respond” parameter to “Using Respond to Webhook Node” or remove the Respond to Webhook node',
				},
			);
		}
	}
};

function safeCompareStrings(provided: string, expected: string): boolean {
	const providedHash = createHash('sha256').update(provided).digest();
	const expectedHash = createHash('sha256').update(expected).digest();
	return timingSafeEqual(providedHash, expectedHash);
}

export async function validateWebhookAuthentication(
	ctx: IWebhookFunctions,
	authPropertyName: string,
): Promise<IDataObject | undefined> {
	const authentication = ctx.getNodeParameter(authPropertyName, 'none') as string;
	if (authentication === 'none') return;

	const req = ctx.getRequestObject();
	const headers = ctx.getHeaderData();

	if (authentication === 'basicAuth') {
		// Basic authentication is needed to call webhook
		let expectedAuth: ICredentialDataDecryptedObject | undefined;
		try {
			expectedAuth = await ctx.getCredentials<ICredentialDataDecryptedObject>('httpBasicAuth');
		} catch {}

		if (expectedAuth === undefined || !expectedAuth.user || !expectedAuth.password) {
			// Data is not defined on node so can not authenticate
			throw new WebhookAuthorizationError(500, 'No authentication data defined on node!');
		}

		const providedAuth = basicAuth(req);
		// Authorization data is missing
		if (!providedAuth) {
			const authToken = headers['x-auth-token'];
			if (!authToken) {
				throw new WebhookAuthorizationError(401);
			}

			const expectedAuthToken = generateBasicAuthToken(ctx.getNode(), expectedAuth);
			if (
				!expectedAuthToken ||
				typeof authToken !== 'string' ||
				!safeCompareStrings(authToken, expectedAuthToken)
			) {
				throw new WebhookAuthorizationError(403);
			}

			recordConsumedAuth(req, ['x-auth-token']);
		} else {
			const isUserValid = safeCompareStrings(providedAuth.name, String(expectedAuth.user));
			const isPasswordValid = safeCompareStrings(providedAuth.pass, String(expectedAuth.password));
			if (!isUserValid || !isPasswordValid) {
				// Provided authentication data is wrong
				throw new WebhookAuthorizationError(401, 'Authentication data is wrong!');
			}
			recordConsumedAuth(req, ['authorization']);
		}
	} else if (authentication === 'bearerAuth') {
		let expectedAuth: ICredentialDataDecryptedObject | undefined;
		try {
			expectedAuth = await ctx.getCredentials<ICredentialDataDecryptedObject>('httpBearerAuth');
		} catch {}

		const expectedToken = expectedAuth?.token as string;
		if (!expectedToken) {
			throw new WebhookAuthorizationError(500, 'No authentication data defined on node!');
		}

		if (
			typeof headers.authorization !== 'string' ||
			!safeCompareStrings(headers.authorization, `Bearer ${expectedToken}`)
		) {
			throw new WebhookAuthorizationError(403);
		}

		recordConsumedAuth(req, ['authorization']);
	} else if (authentication === 'headerAuth') {
		// Special header with value is needed to call webhook
		let expectedAuth: ICredentialDataDecryptedObject | undefined;
		try {
			expectedAuth = await ctx.getCredentials<ICredentialDataDecryptedObject>('httpHeaderAuth');
		} catch {}

		if (expectedAuth === undefined || !expectedAuth.name || !expectedAuth.value) {
			// Data is not defined on node so can not authenticate
			throw new WebhookAuthorizationError(500, 'No authentication data defined on node!');
		}
		const headerName = (expectedAuth.name as string).toLowerCase();
		const expectedValue = expectedAuth.value as string;
		const headerValue = (headers as IDataObject)[headerName];

		if (
			!headers.hasOwnProperty(headerName) ||
			typeof headerValue !== 'string' ||
			!safeCompareStrings(headerValue, expectedValue)
		) {
			// Provided authentication data is wrong
			throw new WebhookAuthorizationError(403);
		}

		recordConsumedAuth(req, [headerName]);
	} else if (authentication === 'jwtAuth') {
		let expectedAuth;

		try {
			expectedAuth = await ctx.getCredentials<{
				keyType: 'passphrase' | 'pemKey';
				publicKey: string;
				secret: string;
				algorithm: jwt.Algorithm;
			}>('jwtAuth');
		} catch {}

		if (expectedAuth === undefined) {
			// Data is not defined on node so can not authenticate
			throw new WebhookAuthorizationError(500, 'No authentication data defined on node!');
		}

		const authHeader = req.headers.authorization;
		const token = authHeader?.split(' ')[1];

		if (!token) {
			throw new WebhookAuthorizationError(401, 'No token provided');
		}

		let secretOrPublicKey;

		if (expectedAuth.keyType === 'passphrase') {
			secretOrPublicKey = expectedAuth.secret;
		} else {
			secretOrPublicKey = formatPemBlock(expectedAuth.publicKey, true);
		}

		try {
			const payload = jwt.verify(token, secretOrPublicKey, {
				algorithms: [expectedAuth.algorithm],
			}) as IDataObject;

			recordConsumedAuth(req, ['authorization']);

			return payload;
		} catch (error) {
			throw new WebhookAuthorizationError(403, error.message);
		}
	} else {
		throw new WebhookAuthorizationError(500, 'Unsupported authentication method!');
	}
}

export async function handleFormData(
	context: IWebhookFunctions,
	prepareOutput: (data: INodeExecutionData) => INodeExecutionData[][],
) {
	const req = context.getRequestObject() as MultiPartFormData.Request;
	a.ok(req.contentType === 'multipart/form-data', 'Expected multipart/form-data');
	const options = context.getNodeParameter('options', {}) as IDataObject;
	const { data, files } = req.body;

	const returnItem: INodeExecutionData = {
		json: {
			headers: getOutputHeaders(context),
			params: req.params,
			query: req.query,
			body: data,
		},
	};

	if (files && Object.keys(files).length) {
		returnItem.binary = {};
	}

	let count = 0;

	for (const key of Object.keys(files)) {
		const processFiles: MultiPartFormData.File[] = [];
		let multiFile = false;
		if (Array.isArray(files[key])) {
			processFiles.push.apply(processFiles, files[key]);
			multiFile = true;
		} else {
			processFiles.push(files[key]);
		}

		let fileCount = 0;
		for (const file of processFiles) {
			let binaryPropertyName = key;
			if (binaryPropertyName.endsWith('[]')) {
				binaryPropertyName = binaryPropertyName.slice(0, -2);
			}
			if (!binaryPropertyName.trim().length) {
				binaryPropertyName = `data${count}`;
			} else if (multiFile) {
				binaryPropertyName += fileCount++;
			}
			if (options.binaryPropertyName) {
				binaryPropertyName = `${options.binaryPropertyName}${count}`;
			}

			returnItem.binary![binaryPropertyName] = await context.nodeHelpers.copyBinaryFile(
				file.filepath,
				file.originalFilename ?? file.newFilename,
				file.mimetype,
			);

			// Delete original file to prevent tmp directory from growing too large
			await rm(file.filepath, { force: true });

			count += 1;
		}
	}

	return { workflowData: prepareOutput(returnItem) };
}

export async function generateFormPostBasicAuthToken(
	context: IWebhookFunctions,
	authPropertyName: string,
) {
	const node = context.getNode();

	const authentication = context.getNodeParameter(authPropertyName, 'none');
	if (authentication === 'none') return;

	let credentials: ICredentialDataDecryptedObject | undefined;

	try {
		credentials = await context.getCredentials<ICredentialDataDecryptedObject>('httpBasicAuth');
	} catch {}

	return generateBasicAuthToken(node, credentials);
}

export function generateBasicAuthToken(
	node: INode,
	credentials: ICredentialDataDecryptedObject | undefined,
) {
	if (!credentials || !credentials.user || !credentials.password) {
		return;
	}

	const token = createHmac('sha256', `${credentials.user}:${credentials.password}`)
		.update(`${node.id}-${node.webhookId}`)
		.digest('hex');

	return token;
}

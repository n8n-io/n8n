import type {
	ICredentialType,
	INodeProperties,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
} from './interfaces';
import { cronNodeOptions, isSubNodeType } from './node-helpers';

export const commonPollingParameters: INodeProperties[] = [
	{
		displayName: 'Poll Times',
		name: 'pollTimes',
		type: 'fixedCollection',
		typeOptions: {
			multipleValues: true,
			multipleValueButtonText: 'Add Poll Time',
		},
		default: { item: [{ mode: 'everyMinute' }] },
		description: 'Time at which polling should occur',
		placeholder: 'Add Poll Time',
		options: cronNodeOptions,
	},
];

export const commonCORSParameters: INodeProperties[] = [
	{
		displayName: 'Allowed Origins (CORS)',
		name: 'allowedOrigins',
		type: 'string',
		default: '*',
		description:
			'Comma-separated list of URLs allowed for cross-origin non-preflight requests. Use * (default) to allow all origins.',
	},
];

export const commonDeclarativeNodeOptionParameters: INodeProperties = {
	displayName: 'Request Options',
	name: 'requestOptions',
	type: 'collection',
	isNodeSetting: true,
	placeholder: 'Add Option',
	default: {},
	options: [
		{
			displayName: 'Batching',
			name: 'batching',
			placeholder: 'Add Batching',
			type: 'fixedCollection',
			typeOptions: {
				multipleValues: false,
			},
			default: {
				batch: {},
			},
			options: [
				{
					displayName: 'Batching',
					name: 'batch',
					values: [
						{
							displayName: 'Items per Batch',
							name: 'batchSize',
							type: 'number',
							typeOptions: {
								minValue: -1,
							},
							default: 50,
							description:
								'Input will be split in batches to throttle requests. -1 for disabled. 0 will be treated as 1.',
						},
						{
							displayName: 'Batch Interval (ms)',
							name: 'batchInterval',
							type: 'number',
							typeOptions: {
								minValue: 0,
							},
							default: 1000,
							description: 'Time (in milliseconds) between each batch of requests. 0 for disabled.',
						},
					],
				},
			],
		},
		{
			displayName: 'Ignore SSL Issues (Insecure)',
			name: 'allowUnauthorizedCerts',
			type: 'boolean',
			noDataExpression: true,
			default: false,
			description:
				'Whether to accept the response even if SSL certificate validation is not possible',
		},
		{
			displayName: 'Proxy',
			name: 'proxy',
			type: 'string',
			default: '',
			placeholder: 'e.g. http://myproxy:3128',
			description:
				'HTTP proxy to use. If authentication is required it can be defined as follow: http://username:password@myproxy:3128',
		},
		{
			displayName: 'Timeout',
			name: 'timeout',
			type: 'number',
			typeOptions: {
				minValue: 1,
			},
			default: 10000,
			description:
				'Time in ms to wait for the server to send response headers (and start the response body) before aborting the request',
		},
	],
};

/**
 * Adds the parameters that n8n gives a node when it loads the node: the poll times of a polling
 * node, the allowed origins of a webhook node with CORS support, and the request options of a
 * declarative node. The node packages do not declare these parameters.
 */
export function applySpecialNodeParameters(nodeType: INodeType): void {
	const { properties, polling, supportsCORS } = nodeType.description;
	if (polling) {
		properties.unshift(...commonPollingParameters);
	}
	if (nodeType.webhook && supportsCORS) {
		const optionsProperty = properties.find(({ name }) => name === 'options');
		if (optionsProperty)
			optionsProperty.options = [
				...commonCORSParameters,
				...(optionsProperty.options as INodePropertyOptions[]),
			];
		else properties.push(...commonCORSParameters);
	}

	applyDeclarativeNodeOptionParameters(nodeType);
}

/** Augments additional `Request Options` property on declarative node-type */
export function applyDeclarativeNodeOptionParameters(nodeType: INodeType): void {
	if (
		!!nodeType.execute ||
		!!nodeType.trigger ||
		!!nodeType.webhook ||
		!!nodeType.description.polling ||
		isSubNodeType(nodeType.description)
	) {
		return;
	}

	const parameters = nodeType.description.properties;
	if (!parameters) {
		return;
	}

	// Was originally under "options" instead of "requestOptions" so the chance
	// that that existed was quite high. With this name the chance is actually
	// very low that it already exists but lets leave it in anyway to be sure.
	const existingRequestOptionsIndex = parameters.findIndex(
		(parameter) => parameter.name === 'requestOptions',
	);
	if (existingRequestOptionsIndex !== -1) {
		parameters[existingRequestOptionsIndex] = {
			...commonDeclarativeNodeOptionParameters,
			options: [
				...(commonDeclarativeNodeOptionParameters.options ?? []),
				...(parameters[existingRequestOptionsIndex]?.options ?? []),
			],
		};

		const options = parameters[existingRequestOptionsIndex]?.options;

		if (options) {
			options.sort((a, b) => {
				if ('displayName' in a && 'displayName' in b) {
					if (a.displayName < b.displayName) {
						return -1;
					}
					if (a.displayName > b.displayName) {
						return 1;
					}
				}

				return 0;
			});
		}
	} else {
		parameters.push(commonDeclarativeNodeOptionParameters);
	}

	return;
}

export const CUSTOM_API_CALL_NAME = 'Custom API Call';
export const CUSTOM_API_CALL_KEY = '__CUSTOM_API_CALL__';

const PROXY_AUTH_BASE_TYPES = ['oAuth2Api', 'googleOAuth2Api', 'oAuth1Api'];

/**
 * Adds a `Custom API Call` option to the `resource` and `operation` parameters of the newest
 * version of each node that supports proxy auth: a node with a credential type that has
 * `authenticate`, or that extends an OAuth base type.
 *
 * @param onUnknownCredential Called for a credential type of a node that `credentials` does not have.
 */
export function injectCustomApiCallOptions(
	nodes: INodeTypeDescription[],
	credentials: ICredentialType[],
	onUnknownCredential?: (node: INodeTypeDescription, credentialName: string) => void,
): void {
	const findCredential = (name: string) => credentials.find((type) => type.name === name);

	/** Walks the `extends` chain transitively, since a credential can extend a vendor intermediate type. */
	const extendsProxyAuthBaseType = (
		credential: ICredentialType,
		seen = new Set<string>(),
	): boolean => {
		if (!Array.isArray(credential.extends)) return false;

		return credential.extends.some((parentName) => {
			if (PROXY_AUTH_BASE_TYPES.includes(parentName)) return true;
			if (seen.has(parentName)) return false;
			seen.add(parentName);

			const parent = findCredential(parentName);
			return parent !== undefined && extendsProxyAuthBaseType(parent, seen);
		});
	};

	const supportsProxyAuth = (node: INodeTypeDescription) =>
		(node.credentials ?? []).some(({ name }) => {
			const credential = findCredential(name);
			if (!credential) {
				onUnknownCredential?.(node, name);
				return false;
			}
			if (credential.authenticate !== undefined) return true;

			return extendsProxyAuthBaseType(credential);
		});

	for (const node of nodes) {
		const isLatestVersion =
			node.defaultVersion === undefined || node.defaultVersion === node.version;
		if (!isLatestVersion || !supportsProxyAuth(node)) continue;

		for (const property of node.properties) {
			if (
				['resource', 'operation'].includes(property.name) &&
				Array.isArray(property.options) &&
				property.options[property.options.length - 1].name !== CUSTOM_API_CALL_NAME
			) {
				property.options.push({ name: CUSTOM_API_CALL_NAME, value: CUSTOM_API_CALL_KEY });
			}
		}
	}
}

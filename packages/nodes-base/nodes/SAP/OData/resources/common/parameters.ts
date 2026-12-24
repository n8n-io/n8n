import type { INodeProperties } from 'n8n-workflow';
import { ETAG_428_HINT } from '../entity/parameters';

export const authenticationParameter: INodeProperties = {
	displayName: 'Authentication',
	name: 'authentication',
	type: 'options',
	options: [
		{
			name: 'Basic Auth / API Key',
			value: 'sapODataApi',
			description:
				'Use the SAP OData API credential. Basic Auth or API key is chosen inside the credential.',
		},
		{
			name: 'OAuth2',
			value: 'sapODataOAuth2Api',
			description: 'Use OAuth2 authentication (SAP Cloud, SAP BTP)',
		},
	],
	default: 'sapODataApi',
	description: 'Authentication method to use for connecting to SAP',
};

export const resourceParameter: INodeProperties = {
	displayName: 'Resource',
	name: 'resource',
	type: 'options',
	noDataExpression: true,
	options: [
		{
			name: 'Entity',
			value: 'entity',
			description: 'Work with OData entities (CRUD operations)',
		},
		{
			name: 'Function Import',
			value: 'functionImport',
			description: 'Execute OData function imports',
		},
		{
			name: 'Metadata',
			value: 'metadata',
			description:
				'Read what a service offers: service document, $metadata, entity sets, entity types, actions and functions',
		},
	],
	default: 'entity',
	description: 'The SAP OData resource type',
};

export const servicePathParameter: INodeProperties = {
	displayName: 'Service',
	name: 'servicePath',
	type: 'resourceLocator',
	default: { mode: 'list', value: '' },
	required: true,
	modes: [
		{
			displayName: 'From List',
			name: 'list',
			type: 'list',
			typeOptions: {
				searchListMethod: 'servicePathSearch',
				searchable: true,
			},
		},
		{
			displayName: 'By Path',
			name: 'path',
			type: 'string',
			placeholder: '/sap/opu/odata/sap/API_BUSINESS_PARTNER/',
			validation: [
				{
					type: 'regex',
					properties: {
						regex: '^/[^?&#\\s]*/$',
						errorMessage:
							'Service path must start and end with / and contain no ?, &, # or whitespace',
					},
				},
			],
		},
	],
	description:
		'The SAP OData service to connect to. Select from list or enter the path manually (e.g. /sap/opu/odata/sap/API_BUSINESS_PARTNER/).',
};

export const advancedOptionsParameter: INodeProperties = {
	displayName: 'Options',
	name: 'advancedOptions',
	type: 'collection',
	placeholder: 'Add Option',
	default: {},
	description: 'Connection, data conversion, caching and monitoring options for SAP OData requests',
	options: [
		// Connection options: per workflow, so one credential serves every workflow of a system
		{
			displayName: 'Connection: OData Version',
			name: 'odataVersion',
			type: 'options',
			options: [
				{
					name: 'Auto-Detect',
					value: 'auto',
					description: 'Detect the OData version from the service $metadata',
				},
				{
					name: 'OData V2',
					value: 'v2',
					description: 'Use OData V2 (most SAP Gateway services)',
				},
				{
					name: 'OData V4',
					value: 'v4',
					description: 'Use OData V4 (newer SAP and CAP services)',
				},
			],
			default: 'auto',
			description:
				'The OData protocol version of the service. Auto-Detect reads it from $metadata once per service.',
		},
		{
			displayName: 'Connection: SAP Language',
			name: 'sapLanguage',
			type: 'string',
			default: '',
			placeholder: 'EN',
			description:
				'SAP logon language, sent as the sap-language header. Common codes: EN, DE, FR, ES. Empty sends no header.',
		},
		{
			displayName: 'Connection: Custom Headers',
			name: 'customHeaders',
			type: 'json',
			default: '{}',
			placeholder: '{"Prefer": "odata.maxpagesize=100"}',
			description:
				'Additional HTTP headers for every request as a JSON object, for non-authentication headers such as Prefer or X-Requested-With. Authorization, cookie, CSRF, Host, forwarding and method override headers are ignored.',
		},

		// Data Type Conversion
		{
			displayName: 'Data: Convert SAP Data Types',
			name: 'convertDataTypes',
			type: 'boolean',
			default: true,
			description:
				'Whether to convert SAP-specific data types in responses by their type in $metadata: SAP dates (/Date(...)/), SAP times (PT14H30M00S) and numeric strings (Decimal, Int64, ...). Edm.String values such as keys, codes and texts stay as delivered. Without readable $metadata dates and times convert by their shape and numeric strings stay strings.',
		},
		{
			displayName: 'Data: Remove Metadata',
			name: 'removeMetadata',
			type: 'boolean',
			default: true,
			description:
				'Whether to remove V2 __metadata and __deferred fields and V4 @odata.* fields from returned entities, including expanded navigation objects. The ETag of each returned entity stays (__metadata.etag or @odata.etag), so a following Update, Delete or action can use it.',
		},

		// Cache Options
		{
			displayName: 'Cache: Clear Before Execution',
			name: 'clearCache',
			type: 'boolean',
			default: false,
			description:
				'Whether to forget the SAP session (cookies, CSRF token), detected version and metadata of the connections this run addresses before execution. Use after an SAP-side session reset or when service metadata has changed. Metadata is also dropped on a 404 for an entity set, callable or service.',
		},

		// ETag, for the operations that send If-Match
		{
			displayName: 'ETag',
			name: 'etag',
			type: 'string',
			default: '',
			description:
				'Sent as If-Match. Empty uses the ETag of the input item when present, otherwise no header. "*" overrides any version; choose it explicitly.',
			hint: ETAG_428_HINT,
			placeholder: 'W/"datetime\'2024-01-15T10:30:00\'"',
			displayOptions: {
				show: {
					'/resource': ['entity'],
					'/operation': ['update', 'delete'],
				},
			},
		},
		{
			displayName: 'ETag',
			name: 'etag',
			type: 'string',
			default: '',
			description:
				'Sent as If-Match with an action. Empty uses the ETag of the input item when present, otherwise no header. "*" overrides any version; choose it explicitly. Not used for functions.',
			hint: ETAG_428_HINT,
			placeholder: 'W/"20240115103000"',
			displayOptions: {
				show: {
					'/resource': ['entity'],
					'/operation': ['callEntityOperation'],
				},
			},
		},
		{
			displayName: 'ETag',
			name: 'etag',
			type: 'string',
			default: '',
			description: 'Sent as If-Match with a POST. Empty sends no header. Ignored for GET.',
			hint: ETAG_428_HINT,
			placeholder: 'W/"\'20240115103000\'"',
			displayOptions: {
				show: {
					'/resource': ['functionImport'],
				},
			},
		},
	],
};

import type { INodeProperties } from 'n8n-workflow';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, MIN_PAGE_SIZE } from '../../constants';
import { ENTITY_SET_FIELD } from '../entitySetField';

/** Shown under each ETag option: what to do when SAP requires one */
export const ETAG_428_HINT =
	'If SAP answers 428 Precondition Required, enter the ETag of the entity: V2 __metadata.etag, V4 @odata.etag';

export const entityParameters: INodeProperties[] = [
	ENTITY_SET_FIELD,
	{
		displayName: 'Entity',
		name: 'entityKey',
		type: 'resourceLocator',
		default: { mode: 'id', value: '' },
		required: true,
		displayOptions: {
			show: {
				resource: ['entity'],
				operation: ['get', 'update', 'delete', 'callEntityOperation'],
			},
		},
		modes: [
			{
				displayName: 'By ID',
				name: 'id',
				type: 'string',
				placeholder: "'0500000001'",
				validation: [
					{
						type: 'regex',
						properties: {
							// Supports: 'string', 123, typed literals (guid'...', datetime'...'), Key1='A',Key2=123,
							// unquoted alphanumeric with dashes, and a time (10:15:00) or timestamp (2026-12-31T10:00:00+01:00)
							// as single key; the node checks these forms strictly at run time
							regex:
								"^('.+'|\\d+|[a-zA-Z]+'[^']*'|[a-zA-Z0-9_-]+|\\w+=.+|\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?|\\d{4}-\\d{2}-\\d{2}T[0-9:.]+(Z|[+-]\\d{2}:\\d{2}|%2[Bb]\\d{2}:\\d{2}))$",
							errorMessage:
								"Invalid entity key format. Use: 'ABC' for strings (single quotes, double quotes are not an OData literal), 123 for numbers, guid'...' for GUIDs, datetime'...' for dates, or Key1='A',Key2=2026-12-31 for composite keys",
						},
					},
				],
			},
			{
				displayName: 'By URL',
				name: 'url',
				type: 'string',
				placeholder: "https://sap-system.com/sap/opu/odata/sap/SERVICE/EntitySet('KEY')",
				// The node extracts the key from the last path segment at run time
				validation: [
					{
						type: 'regex',
						properties: {
							regex: 'https?://.+/.*\\(.+\\)',
							errorMessage: 'Please provide a valid OData entity URL',
						},
					},
				],
			},
		],
		description:
			"The entity to operate on. String keys: 'ABC' | Numeric keys: 123 | Composite: ProductID=123,Year=2024.",
	},
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		displayOptions: {
			show: {
				resource: ['entity'],
				operation: ['getAll'],
			},
		},
		default: false,
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		displayOptions: {
			show: {
				resource: ['entity'],
				operation: ['getAll'],
				returnAll: [false],
			},
		},
		typeOptions: {
			minValue: 1,
			maxValue: MAX_PAGE_SIZE,
		},
		default: 50,
		description: 'Max number of results to return',
	},
	{
		displayName: 'Data',
		name: 'data',
		type: 'json',
		required: true,
		displayOptions: {
			show: {
				resource: ['entity'],
				operation: ['create', 'update'],
			},
		},
		default: '{}',
		description:
			'Entity data as JSON object. Field names must match the OData entity properties. For deep insert, include navigation properties with nested arrays to create related entities in a single request.',
		placeholder:
			'{"CustomerName": "ACME Corp", "to_Addresses": [{"City": "Berlin", "Country": "DE"}]}',
	},
	{
		displayName: 'Query Parameters',
		name: 'options',
		type: 'collection',
		placeholder: 'Add Option',
		default: {},
		description:
			'OData query options to filter, sort, expand, and shape the response data. Use $filter to search, $select to limit fields, $expand for related entities.',
		displayOptions: {
			show: {
				resource: ['entity'],
				operation: ['get', 'getAll'],
			},
		},
		options: [
			{
				displayName: 'Apply',
				name: '$apply',
				displayOptions: { show: { '/operation': ['getAll'] } },
				type: 'string',
				default: '',
				description:
					'Apply data aggregation (OData $apply, V4 only - may not work with all SAP systems)',
				placeholder: 'groupby((City),aggregate($count as Total))',
			},
			{
				displayName: 'Count',
				name: '$count',
				type: 'boolean',
				default: false,
				description:
					'Whether to request the total number of matching entities (OData $inlinecount / $count). Get Many adds it to each item as _count; it is null if the server reports no count. Without matching entities there is no item and no count. Ignored by Get.',
			},
			{
				displayName: 'Expand',
				name: '$expand',
				type: 'string',
				default: '',
				description:
					'Expand navigation properties to include related entities (OData $expand). Multiple expansions: ToItems,ToPartner | Nested: ToItems($select=Material).',
				placeholder: 'ToSalesOrderItem,ToPartner',
			},
			{
				displayName: 'Filter',
				name: '$filter',
				displayOptions: { show: { '/operation': ['getAll'] } },
				type: 'string',
				default: '',
				description:
					"Filter results using OData query syntax (OData $filter). Examples: City eq 'Berlin' | Price gt 100 | startswith(Name,'A') | CreatedAt ge datetime'2024-01-01T00:00:00'.",
				placeholder: "City eq 'Berlin' and Status eq 'Active'",
			},
			{
				displayName: 'Sort',
				name: '$orderby',
				displayOptions: { show: { '/operation': ['getAll'] } },
				type: 'string',
				default: '',
				description: 'Order results by specific properties (OData $orderby)',
				placeholder: 'Name asc, CreatedAt desc',
			},
			{
				displayName: 'Search',
				name: '$search',
				displayOptions: { show: { '/operation': ['getAll'] } },
				type: 'string',
				default: '',
				description:
					'Search for text across all properties (OData $search, V4 only - may not work with all SAP systems)',
				placeholder: 'Berlin',
			},
			{
				displayName: 'Fields',
				name: '$select',
				type: 'string',
				default: '',
				description:
					'Select specific properties to return, comma-separated (OData $select). Reduces response size and improves performance.',
				placeholder: 'CustomerID,CustomerName,City,PostalCode',
			},
			{
				displayName: 'Batch Size',
				name: 'batchSize',
				displayOptions: { show: { '/operation': ['getAll'], '/returnAll': [true] } },
				type: 'number',
				default: DEFAULT_PAGE_SIZE,
				description:
					'Number of items per page ($top). With Return All the node requests the following pages by $skip until the server returns an empty page; a next link sent by the server takes precedence. Add $orderby on a unique key so pages do not shift.',
				typeOptions: {
					minValue: MIN_PAGE_SIZE,
					maxValue: MAX_PAGE_SIZE,
				},
			},
		],
	},
	{
		displayName: 'Action or Function',
		name: 'boundOperation',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		displayOptions: {
			show: {
				resource: ['entity'],
				operation: ['callEntityOperation', 'callCollectionOperation'],
			},
		},
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				typeOptions: {
					searchListMethod: 'boundOperationSearch',
					searchable: true,
				},
			},
			{
				displayName: 'By Name',
				name: 'name',
				type: 'string',
				placeholder: 'Release',
			},
		],
		description:
			'A V4 action or function bound to the selected entity set: to one entity or to the whole set. By Name takes the name or the qualified name (Namespace.Name).',
	},
	{
		displayName: 'Parameters',
		name: 'operationParameters',
		type: 'json',
		default: '{}',
		displayOptions: {
			show: {
				resource: ['entity'],
				operation: ['callEntityOperation', 'callCollectionOperation'],
			},
		},
		description:
			'Parameters as JSON object, without the binding parameter. Names must match $metadata; function parameters are written as literals of their declared type.',
		placeholder: '{"Reason": "01", "Quantity": 2}',
	},
];

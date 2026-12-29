import type { INodeProperties } from 'n8n-workflow';

import { filterProperties } from './parameters';

const ALL_OPERATIONS = ['listDetections', 'listHosts', 'listScans'];

const resourceProperty: INodeProperties = {
	displayName: 'Resource',
	name: 'resource',
	type: 'options',
	noDataExpression: true,
	options: [
		{
			name: 'VMDR',
			value: 'vmdr',
			description: 'Vulnerability Management, Detection and Response: detections, hosts and scans',
		},
	],
	default: 'vmdr',
};

const operationProperty: INodeProperties = {
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	noDataExpression: true,
	options: [
		{
			name: 'List Detections',
			value: 'listDetections',
			description: 'Per-host detections with Qualys Detection Scores',
			action: 'List vulnerability detections',
		},
		{
			name: 'List Hosts',
			value: 'listHosts',
			description: 'Scanned hosts with TruRisk scores',
			action: 'List scanned hosts',
		},
		{
			name: 'List Scans',
			value: 'listScans',
			description: 'Scan history and status',
			action: 'List scans',
		},
	],
	default: 'listDetections',
	displayOptions: { show: { resource: ['vmdr'] } },
};

const pagingProperties: INodeProperties[] = [
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		default: false,
		description: 'Whether to return all results or only up to a given limit',
		displayOptions: { show: { resource: ['vmdr'], operation: ALL_OPERATIONS } },
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		default: 50,
		typeOptions: { minValue: 1 },
		description: 'Max number of results to return',
		displayOptions: { show: { resource: ['vmdr'], operation: ALL_OPERATIONS, returnAll: [false] } },
	},
];

const outputProperties: INodeProperties[] = [
	{
		displayName: 'Item Granularity',
		name: 'itemGranularity',
		type: 'options',
		default: 'detection',
		options: [
			{
				name: 'Detection',
				value: 'detection',
				description: 'One item per detection, flattened with its host context',
			},
			{ name: 'Host', value: 'host', description: 'One item per host, with detections nested' },
		],
		description: 'How detections are split into items',
		displayOptions: { show: { resource: ['vmdr'], operation: ['listDetections'] } },
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		default: {},
		displayOptions: { show: { resource: ['vmdr'], operation: ALL_OPERATIONS } },
		options: [
			{
				displayName: 'Add Response Metadata',
				name: 'includeMetadata',
				type: 'boolean',
				default: false,
				description:
					'Whether to attach a _qualys object with endpoint, paging and rate limit details. Ignored when Output Mode is Raw Response.',
			},
			{
				displayName: 'Output Mode',
				name: 'outputMode',
				type: 'options',
				options: [
					{ name: 'Items', value: 'items', description: 'One item per record' },
					{
						name: 'Raw Response',
						value: 'raw',
						description:
							'A single item holding every page verbatim. Limit stops paging, but the last page is kept whole.',
					},
				],
				default: 'items',
				description: 'How the response is emitted',
			},
		],
	},
];

/** Every parameter the node shows, in panel order. */
export const properties: INodeProperties[] = [
	resourceProperty,
	operationProperty,
	...pagingProperties,
	...filterProperties,
	...outputProperties,
];

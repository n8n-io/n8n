import {
	NodeHelpers,
	VersionedNodeType,
	type INodeProperties,
	type INodeType,
	type INodeTypeDescription,
	type INodeTypes,
	type IVersionedNodeType,
} from 'n8n-workflow';

export const KAFKA_TYPE = 'n8n-nodes-base.kafka';

export const describeNodeType = (
	version: number | number[],
	properties: INodeProperties[],
): INodeTypeDescription => ({
	displayName: 'Test',
	name: 'test',
	group: [],
	version,
	description: '',
	defaults: {},
	inputs: ['main'],
	outputs: ['main'],
	properties,
});

const kafkaProperties = (compression: INodeProperties): INodeProperties[] => [
	{ displayName: 'Topic', name: 'topic', type: 'string', default: '' },
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		default: {},
		options: [
			{ displayName: 'Acks', name: 'acks', type: 'boolean', default: false },
			compression,
			{ displayName: 'Timeout', name: 'timeout', type: 'number', default: 30000 },
		],
	},
];

// Reduced copy of 4 parameters of packages/nodes-base/nodes/Kafka/v1/KafkaV1.node.ts.
export const kafkaV1 = describeNodeType(
	1,
	kafkaProperties({
		displayName: 'Compression',
		name: 'compression',
		type: 'boolean',
		default: false,
	}),
);

// Reduced copy of 4 parameters of packages/nodes-base/nodes/Kafka/v2/KafkaV2.node.ts.
// The compression list is a subset: 3 of the 5 options.
export const kafkaV2 = describeNodeType(
	2,
	kafkaProperties({
		displayName: 'Compression',
		name: 'compression',
		type: 'options',
		default: 'none',
		options: [
			{ name: 'GZIP', value: 'gzip' },
			{ name: 'Snappy', value: 'snappy' },
			{ name: 'None', value: 'none' },
		],
	}),
);

/** A node type with one description for each version, so a version that is not installed throws. */
export const versionedNodeType = (...descriptions: INodeTypeDescription[]): IVersionedNodeType =>
	new VersionedNodeType(
		Object.fromEntries(
			descriptions.map((description): [number, INodeType] => [
				Number(description.version),
				{ description },
			]),
		),
		{ displayName: 'Test', name: 'test', group: [], description: '' },
	);

export function createNodeTypes(types: Record<string, INodeType | IVersionedNodeType>): INodeTypes {
	const getByName = (type: string) => {
		const nodeType = types[type];
		if (!nodeType) throw new Error(`Unknown node type ${type}`);
		return nodeType;
	};
	return {
		getByName,
		getByNameAndVersion: (type, version) =>
			NodeHelpers.getVersionedNodeType(getByName(type), version),
		getKnownTypes: () => ({}),
	};
}

export const kafkaNodeTypes = createNodeTypes({
	[KAFKA_TYPE]: versionedNodeType(kafkaV1, kafkaV2),
});

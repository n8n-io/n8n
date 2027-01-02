import type { INode, INodeProperties, INodeParameters } from '../src/interfaces';
import { getNodeParameters } from '../src/node-helpers';
import { Workflow } from '../src/workflow';
import { NodeTypes } from './node-types';

function build(properties: INodeProperties[], inputs: INodeParameters[]) {
	const nodeTypes = new NodeTypes();
	const type = nodeTypes.getByNameAndVersion('test.set');
	nodeTypes.nodeTypes['test.action'] = {
		sourcePath: '',
		type: { ...type, description: { ...type.description, name: 'test.action', properties } },
	};
	const nodes = inputs.map(
		(parameters, i): INode => ({
			name: String(i),
			id: String(i),
			type: 'test.action',
			typeVersion: 1,
			parameters,
			position: [0, 0],
		}),
	);
	return new Workflow({ nodes, nodeTypes, connections: {}, active: false });
}

describe('Workflow parameter defaults', () => {
	const labels: INodeProperties[] = [
		{
			displayName: 'Label',
			name: 'label',
			type: 'string',
			default: 'New',
			displayOptions: { show: { mode: ['add'] } },
		},
		{
			displayName: 'Label',
			name: 'label',
			type: 'string',
			default: 'Change',
			displayOptions: { show: { mode: ['edit'] } },
		},
	];

	it('uses each node and each collection item to select the visible defaults', () => {
		const properties: INodeProperties[] = [
			{ displayName: 'Mode', name: 'mode', type: 'string', default: 'add' },
			...labels,
			{
				displayName: 'Options',
				name: 'options',
				type: 'fixedCollection',
				default: {},
				typeOptions: { multipleValues: true },
				options: [
					{
						displayName: 'Row',
						name: 'rows',
						values: [
							{ displayName: 'Enabled', name: 'enabled', type: 'boolean', default: true },
							{
								displayName: 'Text',
								name: 'text',
								type: 'string',
								default: 'OK',
								displayOptions: { show: { enabled: [true], '/mode': ['edit'] } },
							},
						],
					},
				],
			},
		];

		const workflow = build(properties, [
			{ options: { rows: [{}] } },
			{ mode: 'edit', options: { rows: [{ enabled: false }, {}] } },
		]);

		expect(workflow.nodes['0'].parameters).toEqual({
			mode: 'add',
			label: 'New',
			options: { rows: [{ enabled: true }] },
		});
		expect(workflow.nodes['1'].parameters).toEqual({
			mode: 'edit',
			label: 'Change',
			options: { rows: [{ enabled: false }, { enabled: true, text: 'OK' }] },
		});
	});

	it('uses the dependencies for each call when the controlling property comes last', () => {
		const properties: INodeProperties[] = [
			...labels,
			{ displayName: 'Mode', name: 'mode', type: 'string', default: 'add' },
			{
				displayName: 'Text',
				name: 'text',
				type: 'string',
				default: 'OK',
				displayOptions: { show: { label: ['New'] } },
			},
		];

		const explicit = getNodeParameters(properties, {}, true, false, null, null, {
			parameterDependencies: { label: [], mode: [], text: [] },
		});
		const inferred = getNodeParameters(properties, {}, true, false, null, null);

		expect(explicit).toEqual({ mode: 'add', label: 'New' });
		expect(inferred).toEqual({ mode: 'add', label: 'New', text: 'OK' });
	});

	it('reads the current properties when a provider reuses an array across versions', () => {
		const nodeTypes = new NodeTypes();
		const base = nodeTypes.getByNameAndVersion('test.set');
		const properties: INodeProperties[] = [];
		const type = { ...base, description: { ...base.description, properties } };
		nodeTypes.getByNameAndVersion = (_, version) => {
			properties.length = 0;
			if (version === 2) {
				properties.push({ displayName: 'Extra', name: 'extra', type: 'boolean', default: false });
			}
			return type;
		};
		const nodes = [1, 2, 1].map(
			(typeVersion, i): INode => ({
				name: String(i),
				id: String(i),
				type: 'test.action',
				typeVersion,
				parameters: {},
				position: [0, 0],
			}),
		);

		const workflow = new Workflow({ nodes, nodeTypes, connections: {}, active: false });

		expect(workflow.nodes['0'].parameters).toEqual({});
		expect(workflow.nodes['1'].parameters).toEqual({ extra: false });
		expect(workflow.nodes['2'].parameters).toEqual({});
	});
});

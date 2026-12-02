import type { INodeProperties, INodeTypeDescription } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';

import { getNodeActions } from './nodeActions';

const node = (properties: INodeProperties[], version: number | number[] = 1) =>
	({
		name: 'n8n-nodes-base.test',
		displayName: 'Test',
		version,
		properties,
	}) as never as INodeTypeDescription;

const property = (value: Partial<INodeProperties>) =>
	({ displayName: 'x', type: 'options', default: '', ...value }) as INodeProperties;

describe('getNodeActions', () => {
	it('groups the operations by resource', () => {
		const groups = getNodeActions(
			node([
				property({
					name: 'resource',
					options: [
						{ name: 'Attendance', value: 'attendance' },
						{ name: 'Event', value: 'event' },
					],
				}),
				property({
					name: 'operation',
					displayOptions: { show: { resource: ['attendance'] } },
					options: [
						{ name: 'Create', value: 'create', action: 'Create an attendance' },
						{ name: 'Get', value: 'get' },
					],
				}),
				property({
					name: 'operation',
					displayOptions: { show: { resource: ['event'] } },
					options: [
						{ name: 'Create', value: 'create', action: 'Create an event' },
						{ name: 'Custom API Call', value: '__CUSTOM_API_CALL__' },
					],
				}),
			]),
		);

		expect(groups).toEqual([
			{
				heading: 'Attendance',
				actions: [
					{ key: 'attendance:create', label: 'Create an attendance' },
					{ key: 'attendance:get', label: 'Attendance Get' },
				],
			},
			{ heading: 'Event', actions: [{ key: 'event:create', label: 'Create an event' }] },
		]);
	});

	it('skips the custom API call resource and resources without operations', () => {
		const groups = getNodeActions(
			node([
				property({
					name: 'resource',
					options: [
						{ name: 'Custom API Call', value: '__CUSTOM_API_CALL__' },
						{ name: 'Empty', value: 'empty' },
					],
				}),
			]),
		);

		expect(groups).toEqual([]);
	});

	it('lists a flat operation property without a heading', () => {
		const groups = getNodeActions(
			node([
				property({
					name: 'operation',
					options: [
						{ name: 'Send', value: 'send' },
						{ name: '*', value: 'all' },
					],
				}),
			]),
		);

		expect(groups).toEqual([{ heading: undefined, actions: [{ key: 'send', label: 'Send' }] }]);
	});

	it('uses the operation of the latest version', () => {
		const groups = getNodeActions(
			node(
				[
					property({
						name: 'operation',
						displayOptions: { show: { '@version': [1] } },
						options: [{ name: 'Old', value: 'old' }],
					}),
					property({
						name: 'operation',
						displayOptions: { show: { '@version': [2] } },
						options: [{ name: 'New', value: 'new' }],
					}),
				],
				[1, 2],
			),
		);

		expect(groups[0].actions.map((action) => action.label)).toEqual(['New']);
	});

	it('returns no actions for a node without an operation property', () => {
		expect(getNodeActions(node([]))).toEqual([]);
	});
});

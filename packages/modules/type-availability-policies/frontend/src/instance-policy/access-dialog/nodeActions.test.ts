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

	it('skips a resource that no operation property belongs to', () => {
		const groups = getNodeActions(
			node([
				property({
					name: 'resource',
					options: [
						{ name: 'Page', value: 'page' },
						{ name: 'Block', value: 'block' },
					],
				}),
				property({
					name: 'operation',
					displayOptions: { show: { resource: ['page'] } },
					options: [{ name: 'Get', value: 'get', action: 'Get a page' }],
				}),
			]),
		);

		expect(groups).toEqual([
			{ heading: 'Page', actions: [{ key: 'page:get', label: 'Get a page' }] },
		]);
	});

	it('uses the operation of the only resource when it does not name a resource', () => {
		const groups = getNodeActions(
			node([
				property({ name: 'resource', options: [{ name: 'Page', value: 'page' }] }),
				property({ name: 'operation', options: [{ name: 'Get', value: 'get' }] }),
			]),
		);

		expect(groups).toEqual([
			{ heading: 'Page', actions: [{ key: 'page:get', label: 'Page Get' }] },
		]);
	});

	it('does not give an operation without a resource to several resources', () => {
		const groups = getNodeActions(
			node([
				property({
					name: 'resource',
					options: [
						{ name: 'Page', value: 'page' },
						{ name: 'Block', value: 'block' },
					],
				}),
				property({ name: 'operation', options: [{ name: 'Get', value: 'get' }] }),
			]),
		);

		expect(groups).toEqual([]);
	});

	it('uses the default version instead of the highest one', () => {
		const groups = getNodeActions({
			...node(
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
			defaultVersion: 1,
		});

		expect(groups[0].actions.map((action) => action.label)).toEqual(['Old']);
	});

	it('skips placeholder and custom API call operations of a flat node', () => {
		const groups = getNodeActions(
			node([
				property({
					name: 'operation',
					options: [
						{ name: 'Send', value: 'send' },
						{ name: ' ', value: 'blank' },
						{ name: '', value: 'empty' },
						{ name: 'Custom API Call', value: '__CUSTOM_API_CALL__' },
					],
				}),
			]),
		);

		expect(groups).toEqual([{ heading: undefined, actions: [{ key: 'send', label: 'Send' }] }]);
	});

	it('returns no actions for a node without an operation property', () => {
		expect(getNodeActions(node([]))).toEqual([]);
	});

	it('skips an operation that the default version hides', () => {
		const groups = getNodeActions(
			node(
				[
					property({
						name: 'operation',
						displayOptions: { hide: { '@version': [2] } },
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

		expect(groups).toEqual([{ heading: undefined, actions: [{ key: 'new', label: 'New' }] }]);
	});
});

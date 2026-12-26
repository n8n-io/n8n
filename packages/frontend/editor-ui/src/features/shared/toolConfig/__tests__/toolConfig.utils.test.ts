import type { INodeTypeDescription } from 'n8n-workflow';

import { omitOperationOptions } from '../toolConfig.utils';

const makeDescription = (): INodeTypeDescription => ({
	displayName: 'Test Tool',
	name: 'n8n-nodes-base.testTool',
	group: ['transform'],
	version: 1,
	description: 'A test tool',
	defaults: { name: 'Test Tool' },
	inputs: ['main'],
	outputs: ['main'],
	properties: [
		{
			displayName: 'Resource',
			name: 'resource',
			type: 'options',
			options: [
				{ name: 'Message', value: 'message' },
				{ name: 'Contact', value: 'contact' },
			],
			default: 'message',
		},
		{
			displayName: 'Message Type',
			name: 'messageType',
			type: 'options',
			options: [{ name: 'Message', value: 'message' }],
			default: 'message',
		},
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			options: [
				{ name: 'Send', value: 'post' },
				{ name: 'Send and Wait', value: 'sendAndWait' },
			],
			default: 'sendAndWait',
		},
		{
			displayName: 'Other Operation',
			name: 'operation',
			type: 'options',
			options: [
				{ name: 'Dispatch', value: 'dispatch' },
				{ name: 'Dispatch and Wait', value: 'dispatchAndWait' },
			],
			default: 'dispatch',
		},
	],
});

describe('omitOperationOptions', () => {
	it('removes the given operations from every operation property', () => {
		const result = omitOperationOptions(makeDescription(), ['sendAndWait', 'dispatchAndWait']);

		const operationProperties = result.properties.filter(
			(property) => property.name === 'operation',
		);
		expect(operationProperties).toMatchObject([
			{ options: [{ name: 'Send', value: 'post' }] },
			{ options: [{ name: 'Dispatch', value: 'dispatch' }] },
		]);
	});

	it('remaps the default when it pointed at a removed operation', () => {
		const result = omitOperationOptions(makeDescription(), ['sendAndWait']);

		const operationProperty = result.properties.find((property) => property.name === 'operation');
		expect(operationProperty?.default).toBe('post');
	});

	it('keeps the default when it is not removed', () => {
		const result = omitOperationOptions(makeDescription(), ['dispatchAndWait']);

		const otherOperation = result.properties.filter((property) => property.name === 'operation')[1];
		expect(otherOperation.default).toBe('dispatch');
	});

	it('removes the given values from resource properties', () => {
		const result = omitOperationOptions(makeDescription(), ['message']);

		const resourceProperty = result.properties.find((property) => property.name === 'resource');
		expect(resourceProperty?.options).toEqual([{ name: 'Contact', value: 'contact' }]);
	});

	it('does not touch options properties other than resource or operation', () => {
		const result = omitOperationOptions(makeDescription(), ['message']);

		const messageTypeProperty = result.properties.find(
			(property) => property.name === 'messageType',
		);
		expect(messageTypeProperty?.options).toEqual([{ name: 'Message', value: 'message' }]);
	});

	it('does not mutate the input description', () => {
		const description = makeDescription();

		omitOperationOptions(description, ['sendAndWait']);

		const operationProperty = description.properties.find(
			(property) => property.name === 'operation',
		);
		expect(operationProperty?.options).toHaveLength(2);
		expect(operationProperty?.default).toBe('sendAndWait');
	});

	it('removes options from the named properties only, when names are given', () => {
		const description = makeDescription();
		description.properties.push({
			displayName: 'Authentication',
			name: 'authentication',
			type: 'options',
			options: [
				{ name: 'Bearer Auth', value: 'bearerAuth' },
				{ name: 'Send', value: 'post' },
			],
			default: 'post',
		});

		const result = omitOperationOptions(description, ['post'], ['authentication']);

		const authentication = result.properties.find((property) => property.name === 'authentication');
		expect(authentication?.options).toEqual([{ name: 'Bearer Auth', value: 'bearerAuth' }]);
		expect(authentication?.default).toBe('bearerAuth');
		// The operation with the same value stays.
		expect(result.properties.find((property) => property.name === 'operation')?.options).toEqual(
			makeDescription().properties[2].options,
		);
	});
});

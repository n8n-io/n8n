import type { NodeDescription } from '../../../types';
import { createParameterResolver, resourceOperationLabel } from '../operation-label';

const properties = [
	{
		name: 'resource',
		default: 'message',
		options: [
			{ name: 'Message', value: 'message' },
			{ name: 'Channel', value: 'channel' },
		],
	},
	{
		name: 'operation',
		default: 'send',
		displayOptions: { show: { resource: ['message'] } },
		options: [{ name: 'Send', value: 'send' }],
	},
	{
		name: 'operation',
		default: 'create',
		displayOptions: { show: { resource: ['channel'] } },
		options: [{ name: 'Create', value: 'create' }],
	},
] as unknown as NodeDescription['properties'];

describe('resourceOperationLabel', () => {
	it('uses the defaults for omitted parameters', () => {
		expect(resourceOperationLabel(createParameterResolver(properties, {}))).toBe('Message > Send');
	});

	it('names the operation of the resolved resource', () => {
		const resolve = createParameterResolver(properties, { resource: 'channel' });

		expect(resourceOperationLabel(resolve)).toBe('Channel > Create');
	});

	it('uses the default for a null parameter', () => {
		const resolve = createParameterResolver(properties, { operation: null });

		expect(resourceOperationLabel(resolve)).toBe('Message > Send');
	});

	it('names no option for a null parameter with nullIsSet', () => {
		const resolve = createParameterResolver(properties, { operation: null }, { nullIsSet: true });

		expect(resourceOperationLabel(resolve)).toBe('Message');
	});
});

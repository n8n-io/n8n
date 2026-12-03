import type { INodeProperties, INodeTypeDescription } from '../src/interfaces';
import { getNodeOperations } from '../src/node-operations';

const node = (
	properties: INodeProperties[],
	overrides: Partial<INodeTypeDescription> = {},
): INodeTypeDescription =>
	({
		name: 'test.node',
		displayName: 'Test',
		version: 1,
		properties,
		...overrides,
	}) as INodeTypeDescription;

const resource = (...values: string[]): INodeProperties => ({
	displayName: 'Resource',
	name: 'resource',
	type: 'options',
	default: values[0],
	options: values.map((value) => ({ name: value, value })),
});

const operation = (
	values: string[],
	displayOptions?: INodeProperties['displayOptions'],
): INodeProperties => ({
	displayName: 'Operation',
	name: 'operation',
	type: 'options',
	default: values[0],
	displayOptions,
	options: values.map((value) => ({ name: value, value })),
});

describe('getNodeOperations', () => {
	it('groups the operations by resource', () => {
		const user = operation(['get'], { show: { resource: ['user'] } });
		const page = operation(['create'], { show: { resource: ['page'] } });

		const result = getNodeOperations(node([resource('user', 'page'), user, page]));

		expect(result.usesResources).toBe(true);
		expect(result.groups.map((g) => [g.resource?.value, g.operation, g.isSingleResource])).toEqual([
			['user', user, false],
			['page', page, false],
		]);
	});

	it('matches an operation without a resource condition when the node has one resource', () => {
		const ops = operation(['get']);

		const [group] = getNodeOperations(node([resource('user'), ops])).groups;

		expect(group).toMatchObject({ isSingleResource: true, operation: ops });
	});

	it('skips an operation without a resource condition when the node has several resources', () => {
		const result = getNodeOperations(node([resource('user', 'page'), operation(['get'])]));

		expect(result).toEqual({ usesResources: true, groups: [] });
	});

	it('skips a resource that no operation property belongs to', () => {
		const page = operation(['get'], { show: { resource: ['page'] } });

		const result = getNodeOperations(node([resource('page', 'block'), page]));

		expect(result.groups.map((g) => [g.resource?.value, g.operation])).toEqual([['page', page]]);
	});

	it('skips a resource whose operation property has no options', () => {
		const withoutOptions = {
			...operation([], { show: { resource: ['page'] } }),
			options: undefined,
		};

		const result = getNodeOperations(node([resource('page'), withoutOptions]));

		expect(result).toEqual({ usesResources: true, groups: [] });
	});

	it('ignores the custom API call resource', () => {
		const result = getNodeOperations(
			node([resource('user', '__CUSTOM_API_CALL__'), operation(['get'])]),
		);

		expect(result.groups.map((g) => g.resource?.value)).toEqual(['user']);
		expect(result.groups[0].isSingleResource).toBe(true);
	});

	it('returns a flat operation property for a node without resources', () => {
		const ops = operation(['run']);

		expect(getNodeOperations(node([ops]))).toEqual({
			usesResources: false,
			groups: [{ isSingleResource: false, operation: ops }],
		});
	});

	it('matches the operation property name in any case', () => {
		const ops = { ...operation(['run']), name: 'Operation' };

		expect(getNodeOperations(node([ops])).groups).toHaveLength(1);
	});

	it('prefers the operation property of the default version', () => {
		const legacy = operation(['old'], { show: { '@version': [1] } });
		const current = operation(['new'], { show: { '@version': [2] } });

		const result = getNodeOperations(node([legacy, current], { version: [1, 2] }));

		expect(result.groups[0].operation).toBe(current);
	});

	it('falls back to an operation property that no version shows', () => {
		const legacy = operation(['old'], { show: { '@version': [1] } });

		const result = getNodeOperations(node([legacy], { version: [1, 2] }));

		expect(result.groups[0].operation).toBe(legacy);
	});

	it('uses the default version rather than the latest one', () => {
		const legacy = operation(['old'], { show: { '@version': [1] } });
		const latest = operation(['new'], { show: { '@version': [2] } });

		const result = getNodeOperations(
			node([legacy, latest], { version: [1, 2], defaultVersion: 1 }),
		);

		expect(result.groups[0].operation).toBe(legacy);
	});

	it('skips an operation that the default version hides', () => {
		const hidden = operation(['old'], { hide: { '@version': [2] } });
		const visible = operation(['new'], { show: { '@version': [2] } });

		const result = getNodeOperations(node([hidden, visible], { version: [1, 2] }));

		expect(result.groups[0].operation).toBe(visible);
	});

	it('does not use a resource property that the default version does not show', () => {
		const legacyResource = {
			...resource('user'),
			displayOptions: { show: { '@version': [1] } },
		};
		const ops = operation(['run']);

		const result = getNodeOperations(node([legacyResource, ops], { version: [1, 2] }));

		expect(result.usesResources).toBe(false);
		expect(result.groups[0].operation).toBe(ops);
	});
});

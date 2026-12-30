import { N8nV2 } from '../../v2/N8nV2.node';

describe('N8nV2', () => {
	const { description, methods } = new N8nV2({
		displayName: 'n8n',
		name: 'n8n',
		group: ['transform'],
		description: 'Handle events and perform actions on your n8n instance',
	});

	it('should set the n8n node client header in the request defaults', () => {
		expect(description.requestDefaults?.headers).toMatchObject({ 'x-n8n-client': 'n8n-node' });
	});

	const fields = description.properties.flatMap((property) => [
		property,
		...(property.options ?? []).filter((option) => 'type' in option),
	]);

	it('should define each load options method that a field uses', () => {
		const missing = fields
			.map(({ typeOptions }) => typeOptions?.loadOptionsMethod)
			.filter((name) => name !== undefined && !Object.hasOwn(methods.loadOptions, name));

		expect(missing).toEqual([]);
	});

	it('should define each search list method that a resource locator uses', () => {
		const missing = fields
			.flatMap(({ modes }) => modes ?? [])
			.map(({ typeOptions }) => typeOptions?.searchListMethod)
			.filter((name) => name !== undefined && !Object.hasOwn(methods.listSearch, name));

		expect(missing).toEqual([]);
	});

	it('should select schemas when the user adds Include to Discover', () => {
		const include = fields.find(
			({ name, displayOptions }) =>
				name === 'options' && displayOptions?.show?.resource?.includes('discover'),
		);

		expect(include?.options).toContainEqual(
			expect.objectContaining({ name: 'include', default: 'schemas' }),
		);
	});
});

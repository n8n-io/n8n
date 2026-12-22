import { SapOData } from '../SapOData.node';

// Function Import has one operation, an options field with a single entry
// like the operations of the other resources, so the router and the
// subtitle need no special case. The editor replaces an operation left from
// another resource (Entity > Create) only in a field with options; a hidden
// field kept it, and the run failed with "Unknown operation: create".
describe('operation of the Function Import resource', () => {
	const { description } = new SapOData();

	it('is an options field with the one entry functionImport, for that resource only', () => {
		const operations = description.properties.filter(
			(property) =>
				property.name === 'operation' &&
				property.displayOptions?.show?.resource?.includes('functionImport'),
		);
		expect(operations).toEqual([
			expect.objectContaining({
				type: 'options',
				default: 'functionImport',
				noDataExpression: true,
				displayOptions: { show: { resource: ['functionImport'] } },
				options: [
					{
						name: 'Call Function Import',
						value: 'functionImport',
						action: 'Call a function import',
					},
				],
			}),
		]);
	});

	it('has no hidden operation left', () => {
		expect(
			description.properties.some(
				(property) => property.name === 'operation' && property.type === 'hidden',
			),
		).toBe(false);
	});

	it('leaves the subtitle without a special case', () => {
		expect(description.subtitle).toBe(
			'={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		);
	});
});

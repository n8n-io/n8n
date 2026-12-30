import type { INodeProperties } from 'n8n-workflow';
import { sapODataProperties } from '../resources';

// The query options carry plain labels, as other nodes do. The OData name
// stays in the description and as the parameter name, so saved workflows
// keep their values.
const queryOptions = (sapODataProperties.find(
	(property) =>
		property.type === 'collection' &&
		(property.options ?? []).some((option) => (option as INodeProperties).name === '$filter'),
)?.options ?? []) as INodeProperties[];

describe('labels of the query options', () => {
	it.each([
		['$apply', 'Apply'],
		['$count', 'Count'],
		['$expand', 'Expand'],
		['$filter', 'Filter'],
		['$orderby', 'Sort'],
		['$search', 'Search'],
		['$select', 'Fields'],
	])('shows %s as %s and names it in the description', (name, label) => {
		const option = queryOptions.find((candidate) => candidate.name === name);
		expect(option?.displayName).toBe(label);
		expect(option?.description).toContain(name);
	});

	it('shows no label with a $', () => {
		const labels = queryOptions.map((option) => option.displayName);
		expect(labels.filter((label) => label.startsWith('$'))).toEqual([]);
	});
});

// Get reads one entity: filter, sort, search, apply and batch size only make
// sense for Get Many, batch size only with Return All
describe('query options per operation', () => {
	const show = (name: string) =>
		queryOptions.find((option) => option.name === name)?.displayOptions?.show;

	it.each(['$apply', '$filter', '$orderby', '$search'])('shows %s for Get Many only', (name) => {
		expect(show(name)).toEqual({ '/operation': ['getAll'] });
	});

	it('shows Batch Size for Get Many with Return All only', () => {
		expect(show('batchSize')).toEqual({ '/operation': ['getAll'], '/returnAll': [true] });
	});

	it.each(['$select', '$expand'])('shows %s for Get as well', (name) => {
		expect(show(name)).toBeUndefined();
	});
});

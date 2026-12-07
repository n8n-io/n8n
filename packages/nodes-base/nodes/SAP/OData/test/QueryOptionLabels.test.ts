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

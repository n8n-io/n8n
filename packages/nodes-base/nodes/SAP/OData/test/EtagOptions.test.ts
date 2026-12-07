import type { INodeProperties } from 'n8n-workflow';
import { sapODataProperties } from '../resources';

// The ETag is optional tuning: an option of the node-wide Options collection,
// shown for the operations that send If-Match, with the 428 guidance as a
// hint. It has no field and no Options collection of its own.
const shownFor = (property: INodeProperties) => property.displayOptions?.show ?? {};

describe('ETag as an option', () => {
	it('has no ETag field of its own any more', () => {
		const names = sapODataProperties.map((property) => property.name);
		for (const name of ['etag', 'actionEtag', 'functionEtag']) {
			expect(names).not.toContain(name);
		}
	});

	it('has no Options collection of its own for the ETag', () => {
		const etagCollections = sapODataProperties.filter(
			(property) =>
				property.name === 'options' &&
				(property.options as INodeProperties[] | undefined)?.some(
					(option) => option.name === 'etag',
				),
		);
		expect(etagCollections).toEqual([]);
	});

	it.each([
		[['entity'], ['update', 'delete']],
		[['entity'], ['callEntityOperation']],
		[['functionImport'], undefined],
	])(
		'offers ETag in the node-wide Options for %j %j, with a description and the 428 hint',
		(resource, operations) => {
			const advanced = sapODataProperties.find((property) => property.name === 'advancedOptions');
			const etag = (advanced?.options as INodeProperties[] | undefined)?.find(
				(option) =>
					option.name === 'etag' &&
					JSON.stringify(shownFor(option)['/resource']) === JSON.stringify(resource) &&
					JSON.stringify(shownFor(option)['/operation']) === JSON.stringify(operations),
			);
			expect(etag).toMatchObject({ type: 'string', default: '' });
			expect(etag?.description).toMatch(/If-Match/);
			expect(etag?.hint).toMatch(/428/);
		},
	);
});

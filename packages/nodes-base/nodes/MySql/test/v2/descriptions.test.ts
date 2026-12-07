import type { INodeParameters, INodeProperties } from 'n8n-workflow';
import { NodeHelpers } from 'n8n-workflow';

import { optionsCollection } from '../../v2/actions/common.descriptions';
import { versionDescription } from '../../v2/actions/versionDescription';

describe('MySQL v2, Load Rows With LOAD DATA option', () => {
	const visibleOptions = (operation: string, options: INodeParameters, typeVersion = 2.5) =>
		(optionsCollection.options as INodeProperties[])
			.filter((option) =>
				NodeHelpers.displayParameter(options, option, { typeVersion }, versionDescription, {
					operation,
					options,
				}),
			)
			.map((option) => option.name);

	const optionsHiddenByLoadData = ['queryBatching', 'priority', 'detailedOutput'];

	it.each([2.5, 2.6])('should show for Insert at v%s', (typeVersion) => {
		expect(visibleOptions('insert', {}, typeVersion)).toContain('useLoadData');
	});

	it('should not show before v2.5', () => {
		expect(visibleOptions('insert', {}, 2.4)).not.toContain('useLoadData');
	});

	it.each(['select', 'update', 'upsert', 'executeQuery', 'deleteTable'])(
		'should not show for %s',
		(operation) => {
			expect(visibleOptions(operation, {})).not.toContain('useLoadData');
		},
	);

	it.each([{}, { useLoadData: false }])(
		'should keep the other Insert options when it is off (%o)',
		(options) => {
			expect(visibleOptions('insert', options)).toEqual(
				expect.arrayContaining(optionsHiddenByLoadData),
			);
		},
	);

	it('should hide Query Batching, Priority and Output Query Execution Details when it is on', () => {
		const visible = visibleOptions('insert', { useLoadData: true });

		expect(visible).toContain('useLoadData');
		optionsHiddenByLoadData.forEach((name) => expect(visible).not.toContain(name));
	});

	it('should keep Skip on Conflict and Replace Empty Strings with NULL when it is on', () => {
		expect(visibleOptions('insert', { useLoadData: true })).toEqual(
			expect.arrayContaining(['skipOnConflict', 'replaceEmptyStrings']),
		);
	});
});

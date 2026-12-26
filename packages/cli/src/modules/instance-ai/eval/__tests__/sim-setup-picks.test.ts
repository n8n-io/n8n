import type { INode, INodeTypeDescription } from 'n8n-workflow';

import { pickOnlySetupOptions } from '../sim-setup-picks';

const description = {
	properties: [
		{
			name: 'documentId',
			type: 'resourceLocator',
			default: { mode: 'list', value: '' },
			modes: [
				{ name: 'list', type: 'list', typeOptions: { searchListMethod: 'spreadSheetsSearch' } },
				{ name: 'id', type: 'string' },
			],
		},
		{
			name: 'sheetName',
			type: 'resourceLocator',
			default: { mode: 'list', value: '' },
			modes: [{ name: 'list', type: 'list', typeOptions: { searchListMethod: 'sheetsSearch' } }],
		},
		{ name: 'note', type: 'string', default: '' },
	],
} as unknown as INodeTypeDescription;

const sheetsNode = (parameters: INode['parameters']): INode =>
	({
		name: 'Save Lead',
		type: 'n8n-nodes-base.googleSheets',
		typeVersion: 4.7,
		parameters,
	}) as INode;

const empty = { __rl: true, mode: 'list', value: '' };

describe('pickOnlySetupOptions', () => {
	it('fills an empty resource field with the only option, and a field that depends on it after it', async () => {
		const node = sheetsNode({ documentId: empty, sheetName: empty, note: '' });
		const lookup = vi.fn(async (looked: INode, methodName: string) =>
			methodName === 'spreadSheetsSearch'
				? { results: [{ name: 'Leads', value: 'doc-1', url: 'https://docs.example/doc-1' }] }
				: {
						// The sheet lookup runs with the spreadsheet already picked.
						results: [
							{
								name: `Sheet1 of ${String((looked.parameters.documentId as { value: string }).value)}`,
								value: 0,
							},
						],
					},
		);

		const picked = await pickOnlySetupOptions([node], () => description, lookup);

		expect(node.parameters.documentId).toEqual({
			__rl: true,
			mode: 'list',
			value: 'doc-1',
			cachedResultName: 'Leads',
			cachedResultUrl: 'https://docs.example/doc-1',
		});
		expect(node.parameters.sheetName).toMatchObject({
			value: 0,
			cachedResultName: 'Sheet1 of doc-1',
		});
		expect(picked).toEqual([
			'Save Lead.documentId = "Leads"',
			'Save Lead.sheetName = "Sheet1 of doc-1"',
		]);
		expect(lookup).toHaveBeenCalledWith(node, 'spreadSheetsSearch', 'parameters.documentId');
	});

	it('leaves a field empty when the account has no option, several options, or the lookup fails', async () => {
		const answers = [
			{ results: [] },
			{
				results: [
					{ name: 'A', value: 'a' },
					{ name: 'B', value: 'b' },
				],
			},
		];
		for (const answer of answers) {
			const node = sheetsNode({ documentId: empty });
			expect(
				await pickOnlySetupOptions(
					[node],
					() => description,
					async () => answer,
				),
			).toEqual([]);
			expect(node.parameters.documentId).toEqual(empty);
		}
		const node = sheetsNode({ documentId: empty });
		const failing = async () => {
			throw new Error('401');
		};
		expect(await pickOnlySetupOptions([node], () => description, failing)).toEqual([]);
	});

	it('does not touch a field that the build filled', async () => {
		const filled = { __rl: true, mode: 'id', value: 'doc-9' };
		const node = sheetsNode({ documentId: filled });
		const lookup = vi.fn(async () => ({ results: [{ name: 'Leads', value: 'doc-1' }] }));

		expect(await pickOnlySetupOptions([node], () => description, lookup)).toEqual([]);
		expect(node.parameters.documentId).toEqual(filled);
		expect(lookup).not.toHaveBeenCalled();
	});
});

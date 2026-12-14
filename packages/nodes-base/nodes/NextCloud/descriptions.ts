import type { INodeProperties } from 'n8n-workflow';

/** The File resource locator that `findFile` reads, by path or by file ID */
export function fileLocator(displayName: string, purpose: string, notes = ''): INodeProperties {
	return {
		displayName,
		name: 'file',
		type: 'resourceLocator',
		default: { mode: 'path', value: '' },
		required: true,
		modes: [
			{
				displayName: 'By Path',
				name: 'path',
				type: 'string',
				placeholder: 'e.g. /invoices/2019/invoice_1.pdf',
			},
			{
				displayName: 'By ID',
				name: 'id',
				type: 'string',
				placeholder: 'e.g. 12345',
				validation: [
					{
						type: 'regex',
						properties: {
							regex: '\\d+',
							errorMessage: 'Not a valid file ID. A file ID is a number.',
						},
					},
				],
			},
		],
		description: [
			purpose,
			'A file ID is the fileId field that Search, Create From Text and Folder List (Nextcloud node version 1.2 or later) return.',
			notes,
		]
			.filter(Boolean)
			.join(' '),
	};
}

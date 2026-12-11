import type { ProviderDefinition } from '../../core/provider';

const BEARER = { header: 'authorization', prefix: 'Bearer ' };

/**
 * Google Sheets, and the Drive file calls of the Google Sheets node. Two services read and write
 * the same spreadsheets of a tenant: `google-sheets`, and `google`, which n8n picks for a Google
 * host that several services share. The provider has no seed: each tenant starts with no
 * spreadsheet.
 */
export const googleSheetsProvider: ProviderDefinition = {
	id: 'google-sheets',
	title: 'Google Sheets',
	// 2: the bounds of each sheet are an index (`gsheets.sheets`), kept on write.
	version: 2,
	services: [
		{
			slug: 'google-sheets',
			hosts: [
				'sheets.googleapis.com',
				'docs.google.com',
				'www.googleapis.com',
				'oauth2.googleapis.com',
				'accounts.google.com',
			],
			auth: BEARER,
		},
		{
			slug: 'google',
			hosts: [
				'accounts.google.com',
				'oauth2.googleapis.com',
				'www.googleapis.com',
				'gmail.googleapis.com',
				'sheets.googleapis.com',
				'docs.google.com',
			],
			auth: BEARER,
			sharedHostDefault: true,
		},
	],
	storeNamespaces: ['gsheets', 'gdrive'],
	n8n: {
		nodeTypes: {
			'n8n-nodes-base.googleSheets': 'google-sheets',
			'n8n-nodes-base.googleSheetsTool': 'google-sheets',
		},
		credentialTypes: {
			googleSheetsOAuth2Api: { service: 'google-sheets' },
			googleOAuth2Api: { service: 'google' },
			googleApi: { service: 'google' },
		},
	},
	async load() {
		// Loaded on the first use, so a Gym that serves no Google call never loads the code.
		const { google, googleSheets } = await import('./service.js');
		return { google, 'google-sheets': googleSheets };
	},
};

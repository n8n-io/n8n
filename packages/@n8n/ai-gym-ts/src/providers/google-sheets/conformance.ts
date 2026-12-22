import type { ConformanceCase } from '../../conformance/conformance';

const S = 'https://sheets.googleapis.com/v4/spreadsheets';
const D = 'https://www.googleapis.com/drive/v3/files';
const json = { 'content-type': 'application/json' };

const doc = (memo: Record<string, unknown>) => (typeof memo.doc === 'string' ? memo.doc : 'none');

/**
 * Google Sheets as the n8n Google Sheets node (v4) calls it, through one service: `google`, the
 * vendor that n8n picks for a shared Google host, or `google-sheets`.
 */
function casesThrough(service: 'google' | 'google-sheets'): ConformanceCase[] {
	const call = (
		name: string,
		method: string,
		url: ConformanceCase['url'],
		body?: unknown,
		extra: Partial<ConformanceCase> = {},
	): ConformanceCase => ({
		name: `${service} ${name}`,
		service,
		method,
		url,
		headers: json,
		body,
		...extra,
	});
	const at =
		(path: string): ConformanceCase['url'] =>
		({ memo }) =>
			`${S}/${doc(memo)}${path}`;
	return [
		call('drive files (none yet)', 'GET', D),
		call(
			'create spreadsheet',
			'POST',
			S,
			{
				properties: { title: 'Budget 2026', locale: 'en_US' },
				sheets: [{ properties: { title: 'Sheet1' } }, { properties: { title: 'Other Tab' } }],
			},
			{
				keep: (body, memo) => {
					memo.doc =
						typeof body === 'object' && body !== null && 'spreadsheetId' in body
							? body.spreadsheetId
							: undefined;
				},
			},
		),
		call('create spreadsheet (no body)', 'POST', S, {}),
		call('get spreadsheet (sheets.properties)', 'GET', at('?fields=sheets.properties')),
		call(
			'read rows (empty sheet)',
			'GET',
			at(
				`/values/${encodeURIComponent("'Sheet1'")}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`,
			),
		),
		call(
			'write the header row',
			'PUT',
			at(`/values/${encodeURIComponent('Sheet1!1:1')}?valueInputOption=RAW`),
			{
				range: 'Sheet1!1:1',
				values: [['name', 'age', 'ok']],
			},
		),
		call(
			'append rows',
			'POST',
			at(
				`/values/${encodeURIComponent('Sheet1!A:C')}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
			),
			{
				range: 'Sheet1!A:C',
				values: [
					['Ann', 31, true],
					['Bob', 40, false],
				],
			},
		),
		call(
			'append a row (node: PUT after the last row)',
			'PUT',
			at(`/values/${encodeURIComponent('Sheet1!4:4')}?valueInputOption=USER_ENTERED`),
			{ range: 'Sheet1!4:4', values: [['Cid', 22, '']] },
		),
		call(
			'read rows (unformatted)',
			'GET',
			at(`/values/${encodeURIComponent('Sheet1!A:Z')}?valueRenderOption=UNFORMATTED_VALUE`),
		),
		call('read rows (formatted)', 'GET', at('/values/Sheet1?valueRenderOption=FORMATTED_VALUE')),
		call('read rows (columns)', 'GET', at('/values/Sheet1!A1:B3?majorDimension=COLUMNS')),
		call('update a row (values:batchUpdate)', 'POST', at('/values:batchUpdate'), {
			valueInputOption: 'RAW',
			data: [
				{ range: 'Sheet1!B3', values: [[41]] },
				{ range: 'Sheet1!D2:E2', values: [[null, 'x']] },
			],
		}),
		call(
			'batch read',
			'GET',
			at(
				`/values:batchGet?ranges=${encodeURIComponent('Sheet1!A1:C3')}&ranges=${encodeURIComponent("'Other Tab'!A1")}&valueRenderOption=UNFORMATTED_VALUE`,
			),
		),
		call('clear a range', 'POST', at(`/values/${encodeURIComponent('Sheet1!A3:C3')}:clear`), {}),
		call('clear ranges (values:batchClear)', 'POST', at('/values:batchClear'), {
			ranges: ['Sheet1!A2:C2'],
		}),
		call('read rows (after clear)', 'GET', at('/values/Sheet1')),
		call('read a quoted sheet', 'GET', at(`/values/${encodeURIComponent("'Other Tab'!A1:B2")}`)),
		call('read an unknown sheet', 'GET', at('/values/Nope!A1')),
		call('create a sheet (addSheet)', 'POST', at(':batchUpdate'), {
			requests: [{ addSheet: { properties: { title: 'Added' } } }],
		}),
		call('add a sheet without title, rename one, append rows', 'POST', at(':batchUpdate'), {
			requests: [
				{ addSheet: { properties: {} } },
				{
					updateSheetProperties: { properties: { sheetId: 2, title: 'Renamed' }, fields: 'title' },
				},
				{ appendDimension: { sheetId: '0', dimension: 'ROWS', length: 5 } },
			],
		}),
		call('delete rows (deleteDimension)', 'POST', at(':batchUpdate'), {
			requests: [
				{
					deleteDimension: { range: { sheetId: 0, dimension: 'ROWS', startIndex: 1, endIndex: 2 } },
				},
			],
		}),
		call(
			'read rows (after the delete)',
			'GET',
			at('/values/Sheet1?valueRenderOption=UNFORMATTED_VALUE'),
		),
		call('delete a sheet (deleteSheet)', 'POST', at(':batchUpdate'), {
			requests: [{ deleteSheet: { sheetId: 1 } }],
		}),
		call('delete an unknown sheet', 'POST', at(':batchUpdate'), {
			requests: [{ deleteSheet: { sheetId: 99 } }],
		}),
		call('get spreadsheet', 'GET', at('')),
		call(
			'drive files (node: spreadsheets by name)',
			'GET',
			`${D}?q=${encodeURIComponent("name contains 'Budget' and mimeType = 'application/vnd.google-apps.spreadsheet'")}&fields=${encodeURIComponent('nextPageToken, files(id, name, webViewLink)')}&orderBy=${encodeURIComponent('modifiedByMeTime desc,name_natural')}&includeItemsFromAllDrives=true&supportsAllDrives=true`,
		),
		call('drive files (all)', 'GET', D),
		call('drive files (page size 1)', 'GET', `${D}?pageSize=1`),
		call('drive file', 'GET', ({ memo }) => `${D}/${doc(memo)}`),
		call('delete spreadsheet (drive)', 'DELETE', ({ memo }) => `${D}/${doc(memo)}`),
		call('delete spreadsheet again', 'DELETE', ({ memo }) => `${D}/${doc(memo)}`),
		call('get spreadsheet (after delete)', 'GET', at('')),
		call('get unknown spreadsheet', 'GET', `${S}/nope`),
		call('unknown sheets path', 'GET', 'https://sheets.googleapis.com/v4/other'),
		call('no token', 'GET', at(''), undefined, { noAuth: true }),
		call('bad token', 'GET', at(''), undefined, {
			noAuth: true,
			headers: { authorization: 'Bearer ya29.bad' },
		}),
	];
}

export const GOOGLE_SHEETS_CASES: ConformanceCase[] = [
	...casesThrough('google'),
	...casesThrough('google-sheets'),
];

import * as XLSX from '@e965/xlsx';
import { testPollingTriggerNode } from '@test/nodes/TriggerHelpers';
import { NodeOperationError } from 'n8n-workflow';
import nock from 'nock';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { mockDeep } from 'vitest-mock-extended';

import { getGoogleAccessToken } from '../../GenericFunctions';
import { GoogleSheetsTrigger } from '../GoogleSheetsTrigger.node';
import { BINARY_MIME_TYPE, MAX_REVISION_FILE_SIZE_BYTES } from '../GoogleSheetsTrigger.utils';

// Mock only the service-account token mint so the service-account branch in the
// shared transport does not perform real JWT signing / token network calls.
// The OAuth2-fallback tests below never reach getGoogleAccessToken (they flow
// through the harness-stubbed requestOAuth2), so this mock leaves them intact.
vi.mock('../../GenericFunctions', () => ({
	getGoogleAccessToken: vi.fn().mockResolvedValue({ access_token: 'x' }),
}));

describe('GoogleSheetsTrigger', () => {
	const baseUrl = 'https://sheets.googleapis.com';

	beforeAll(() => {
		nock.disableNetConnect();
	});

	afterAll(() => {
		nock.enableNetConnect();
	});

	beforeEach(() => {
		// Reset call history (keeps the resolved-value implementation) so per-test
		// assertions on getGoogleAccessToken only see the current test's calls.
		vi.mocked(getGoogleAccessToken).mockClear();
		vi.mocked(getGoogleAccessToken).mockResolvedValue({ access_token: 'x' });
	});

	afterEach(() => {
		nock.cleanAll();
	});

	describe('rowAdded event', () => {
		it('should return rows without header', async () => {
			const scope = nock(baseUrl);
			scope
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				});
			scope
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A1:ZZZ'))
				.times(2)
				.reply(200, {
					values: [
						['name', 'count'],
						['apple', 14],
						['banana', 12],
					],
				});

			const { response } = await testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'manual',
				node: {
					parameters: {
						documentId: 'testDocumentId',
						sheetName: 1,
						event: 'rowAdded',
						options: {
							dataLocationOnSheet: null,
						},
					},
				},
			});

			scope.done();

			expect(response).toEqual([
				[{ json: { count: 14, name: 'apple' } }, { json: { count: 12, name: 'banana' } }],
			]);
		});

		it('should return rows starting from first data row', async () => {
			const scope = nock(baseUrl);
			scope
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				});
			scope
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A5:ZZZ'))
				.times(2)
				.reply(200, {
					values: [
						['name', 'count'],
						['apple', 14],
						['banana', 12],
						['orange', 10],
					],
				});

			const { response } = await testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'manual',
				node: {
					parameters: {
						documentId: 'testDocumentId',
						sheetName: 1,
						event: 'rowAdded',
						options: {
							dataLocationOnSheet: {
								values: {
									rangeDefinition: 'specifyRange',
									headerRow: 5,
									firstDataRow: 7,
								},
							},
						},
					},
				},
			});

			scope.done();

			expect(response).toEqual([
				[{ json: { count: 12, name: 'banana' } }, { json: { count: 10, name: 'orange' } }],
			]);
		});

		it('should return rows starting from header row when first data row is less than header row', async () => {
			const scope = nock(baseUrl);
			scope
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				});
			scope
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A5:ZZZ'))
				.times(2)
				.reply(200, {
					values: [
						['name', 'count'],
						['apple', 14],
						['banana', 12],
						['orange', 10],
					],
				});

			const { response } = await testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'manual',
				node: {
					parameters: {
						documentId: 'testDocumentId',
						sheetName: 1,
						event: 'rowAdded',
						options: {
							dataLocationOnSheet: {
								values: {
									rangeDefinition: 'specifyRange',
									headerRow: 5,
									firstDataRow: 4,
								},
							},
						},
					},
				},
			});

			scope.done();

			expect(response).toEqual([
				[
					{ json: { count: 14, name: 'apple' } },
					{ json: { count: 12, name: 'banana' } },
					{ json: { count: 10, name: 'orange' } },
				],
			]);
		});

		it('should return rows starting from first data row in trigger mode', async () => {
			const scope = nock(baseUrl);
			scope
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				});
			scope
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A5:ZZZ'))
				.times(2)
				.reply(200, {
					values: [
						['name', 'count'],
						['apple', 14],
						['banana', 12],
						['orange', 10],
					],
				});

			const { response } = await testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData: {
					documentId: 'testDocumentId',
					sheetId: 1,
					lastIndexChecked: 0,
				},
				node: {
					parameters: {
						documentId: 'testDocumentId',
						sheetName: 1,
						event: 'rowAdded',
						options: {
							dataLocationOnSheet: {
								values: {
									rangeDefinition: 'specifyRange',
									headerRow: 5,
									firstDataRow: 7,
								},
							},
						},
					},
				},
			});

			scope.done();

			expect(response).toEqual([
				[{ json: { count: 12, name: 'banana' } }, { json: { count: 10, name: 'orange' } }],
			]);
		});

		it('should return rows starting from header row when first data row is less than header row in trigger mode', async () => {
			const scope = nock(baseUrl);
			scope
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				});
			scope
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A5:ZZZ'))
				.times(2)
				.reply(200, {
					values: [
						['name', 'count'],
						['apple', 14],
						['banana', 12],
						['orange', 10],
					],
				});

			const { response } = await testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData: {
					documentId: 'testDocumentId',
					sheetId: 1,
					lastIndexChecked: 0,
				},
				node: {
					parameters: {
						documentId: 'testDocumentId',
						sheetName: 1,
						event: 'rowAdded',
						options: {
							dataLocationOnSheet: {
								values: {
									rangeDefinition: 'specifyRange',
									headerRow: 5,
									firstDataRow: 4,
								},
							},
						},
					},
				},
			});

			scope.done();

			expect(response).toEqual([
				[
					{ json: { count: 14, name: 'apple' } },
					{ json: { count: 12, name: 'banana' } },
					{ json: { count: 10, name: 'orange' } },
				],
			]);
		});

		it('should return rows when using service account authentication', async () => {
			const scope = nock(baseUrl);
			scope
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				});
			scope
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A1:ZZZ'))
				.times(2)
				.reply(200, {
					values: [
						['name', 'count'],
						['apple', 14],
						['banana', 12],
					],
				});

			const { response } = await testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'manual',
				node: {
					parameters: {
						authentication: 'serviceAccount',
						documentId: 'testDocumentId',
						sheetName: 1,
						event: 'rowAdded',
						options: {
							dataLocationOnSheet: null,
						},
					},
				},
			});

			scope.done();

			// Proves the rows were produced via the service-account auth path (not a
			// silent fall-through to OAuth2): the rowAdded Sheets-values calls mint a
			// token through getGoogleAccessToken with the narrower 'sheetV2' scope.
			expect(getGoogleAccessToken).toHaveBeenCalled();
			const rowAddedScopes = vi.mocked(getGoogleAccessToken).mock.calls.map((call) => call[1]);
			expect(rowAddedScopes).toContain('sheetV2');
			// rowAdded makes no Drive content-read calls, so it must never mint the
			// broader trigger scope (least privilege).
			expect(rowAddedScopes).not.toContain('sheetV2Trigger');

			expect(response).toEqual([
				[{ json: { count: 14, name: 'apple' } }, { json: { count: 12, name: 'banana' } }],
			]);
		});
	});

	describe('anyUpdate event', () => {
		const driveBaseUrl = 'https://www.googleapis.com';
		const exportHost = 'https://docs.google.com';
		const previousExportPath = '/spreadsheets/export';
		const previousExportUrl = `${exportHost}${previousExportPath}?id=testDocumentId&exportFormat=xlsx`;

		// Build a real xlsx workbook for the previous revision so the real XLSX.read
		// inside sheetBinaryToArrayOfArrays parses a valid file. The sheet name must
		// match the title resolved from the spreadsheet metadata nock ('testSheetName').
		const buildPreviousRevisionBuffer = (
			rows: Array<Array<string | number>>,
			compression = false,
		) => {
			const worksheet = XLSX.utils.aoa_to_sheet(rows);
			const workbook = XLSX.utils.book_new();
			XLSX.utils.book_append_sheet(workbook, worksheet, 'testSheetName');
			return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', compression }) as Buffer;
		};

		// NODE-5842: A poll must preserve its saved revision when Drive returns no revisions.
		it('should return no data and preserve the saved revision for an empty revisions list', async () => {
			const sheetsScope = nock(baseUrl)
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				});
			const driveScope = nock(driveBaseUrl)
				.get('/drive/v3/files/testDocumentId/revisions')
				.query({ fields: 'revisions(id, exportLinks), nextPageToken', pageSize: 1000 })
				.reply(200, { revisions: [] });
			const workflowStaticData = {
				documentId: 'testDocumentId',
				sheetId: 1,
				lastRevision: 1,
				lastRevisionLink: previousExportUrl,
			};
			const previousState = { ...workflowStaticData };

			const { response } = await testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData,
				node: {
					parameters: {
						authentication: 'triggerOAuth2',
						documentId: 'testDocumentId',
						sheetName: 1,
						event: 'anyUpdate',
						options: { dataLocationOnSheet: null },
					},
				},
			});

			sheetsScope.done();
			driveScope.done();
			expect(response).toBeNull();
			expect(workflowStaticData).toEqual(previousState);
		});

		it.each([
			{ name: 'no revisions field', body: {} },
			{ name: 'a null revisions field', body: { revisions: null } },
			{ name: 'an object revisions field', body: { revisions: { length: 1 } } },
			{ name: 'a string revisions field', body: { revisions: 'invalid' } },
		])(
			'should explain credential setup and preserve the saved revision for $name',
			async ({ body }) => {
				const sheetsScope = nock(baseUrl)
					.get('/v4/spreadsheets/testDocumentId')
					.query({ fields: 'sheets.properties' })
					.reply(200, {
						sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
					});
				const driveScope = nock(driveBaseUrl)
					.get('/drive/v3/files/testDocumentId/revisions')
					.query({ fields: 'revisions(id, exportLinks), nextPageToken', pageSize: 1000 })
					.reply(200, body);
				const workflowStaticData = {
					documentId: 'testDocumentId',
					sheetId: 1,
					lastRevision: 1,
					lastRevisionLink: previousExportUrl,
				};
				const previousState = { ...workflowStaticData };

				const poll = testPollingTriggerNode(GoogleSheetsTrigger, {
					credential: mockDeep(),
					mode: 'trigger',
					workflowStaticData,
					node: {
						parameters: {
							authentication: 'serviceAccount',
							documentId: 'testDocumentId',
							sheetName: 1,
							event: 'anyUpdate',
							options: { dataLocationOnSheet: null },
						},
					},
				});

				await expect(poll).rejects.toBeInstanceOf(NodeOperationError);
				await expect(poll).rejects.toMatchObject({
					message: 'Could not retrieve document revisions',
					description:
						'Use OAuth2 authentication, or enable "Impersonate a User" in your service account credential. For impersonation, configure domain-wide delegation in Google Workspace.',
				});
				sheetsScope.done();
				driveScope.done();
				expect(workflowStaticData).toEqual(previousState);
			},
		);

		it('should diff revisions via service account authentication and forward per-call scopes', async () => {
			const sheetsScope = nock(baseUrl);
			// Spreadsheet metadata lookup (spreadsheetGetSheet) - sheetV2 scope
			sheetsScope
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				});
			// Current sheet values (googleSheet.getData on A:ZZZ) - sheetV2 scope
			sheetsScope
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A:ZZZ'))
				.reply(200, {
					values: [
						['name', 'count'],
						['apple', 14],
						['banana', 99],
					],
				});

			const driveScope = nock(driveBaseUrl);
			// Revisions listing - sheetV2Trigger scope (needs drive.readonly so Google
			// returns exportLinks). id '2' > seeded lastRevision 1 so poll() proceeds,
			// storing the new revision link but downloading the previous one.
			driveScope
				.get('/drive/v3/files/testDocumentId/revisions')
				.query(true)
				.reply(200, {
					revisions: [
						{
							id: '2',
							exportLinks: {
								'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
									'https://example.com/export/current',
							},
						},
					],
				});

			// Previous-revision export download (getRevisionFile) - sheetV2Trigger scope.
			// Returns a real xlsx buffer so sheetBinaryToArrayOfArrays can parse it.
			const previousRevisionBuffer = buildPreviousRevisionBuffer([
				['name', 'count'],
				['apple', 14],
				['banana', 12],
			]);
			const exportScope = nock(exportHost);
			exportScope.get(previousExportPath).query(true).reply(200, previousRevisionBuffer, {
				'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
			});

			const workflowStaticData = {
				documentId: 'testDocumentId',
				sheetId: 1,
				lastRevision: 1,
				lastRevisionLink: previousExportUrl,
			};

			const { response } = await testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData,
				node: {
					parameters: {
						authentication: 'serviceAccount',
						documentId: 'testDocumentId',
						sheetName: 1,
						event: 'anyUpdate',
						// An explicit falsy value keeps poll() on the default range
						// (header row 1, data from row 2) without a data-location override.
						options: { dataLocationOnSheet: null },
					},
				},
			});

			sheetsScope.done();
			driveScope.done();
			exportScope.done();

			// (a) The diff reflects the only changed row (banana: 12 -> 99).
			expect(response).toEqual([
				[
					{
						json: {
							row_number: 3,
							change_type: 'updated',
							name: 'banana',
							count: 99,
						},
					},
				],
			]);
			expect(workflowStaticData).toEqual({
				documentId: 'testDocumentId',
				sheetId: 1,
				lastRevision: 2,
				lastRevisionLink: 'https://example.com/export/current',
			});

			// (b) Per-call least-privilege confinement: BOTH Drive content-read calls
			// (the revisions listing + the export download) mint with the broader
			// trigger scope, while the Sheets metadata + values calls stay on the
			// narrower sheetV2 scope. Asserting the COUNT (not mere membership) guards
			// the revisions-LIST call specifically: reverting only that call back to
			// sheetV2 would drop sheetV2Trigger to a single occurrence and fail here.
			const scopes = vi.mocked(getGoogleAccessToken).mock.calls.map((call) => call[1]);
			expect(scopes.filter((scope) => scope === 'sheetV2Trigger')).toHaveLength(2);
			expect(scopes.filter((scope) => scope === 'sheetV2')).toHaveLength(2);
		});

		it('should send no request to a stored revision link of another host', async () => {
			const sheetsScope = nock(baseUrl);
			sheetsScope
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				});
			sheetsScope
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A:ZZZ'))
				.reply(200, { values: [['name'], ['apple']] });
			nock(driveBaseUrl)
				.get('/drive/v3/files/testDocumentId/revisions')
				.query(true)
				.reply(200, {
					revisions: [{ id: '2', exportLinks: { [BINARY_MIME_TYPE]: previousExportUrl } }],
				});
			const foreignScope = nock('https://other.example').get('/export').query(true).reply(200, '');

			await expect(
				testPollingTriggerNode(GoogleSheetsTrigger, {
					credential: mockDeep(),
					mode: 'trigger',
					workflowStaticData: {
						documentId: 'testDocumentId',
						sheetId: 1,
						lastRevision: 1,
						lastRevisionLink: 'https://other.example/export',
					},
					node: {
						parameters: {
							authentication: 'serviceAccount',
							documentId: 'testDocumentId',
							sheetName: 1,
							event: 'anyUpdate',
							options: { dataLocationOnSheet: null },
						},
					},
				}),
			).rejects.toThrow('Unexpected revision export link');

			expect(foreignScope.isDone()).toBe(false);
		});

		// Parsing a large previous XLSX revision must not block the main event loop.
		it('should not block the event loop while diffing a large XLSX revision', async () => {
			const rowCount = 50_000;
			const columnCount = 20;
			const header = Array.from({ length: columnCount }, (_, col) => `col_${col}`);
			const previousRows: Array<Array<string | number>> = [header];
			for (let row = 1; row <= rowCount; row++) {
				previousRows.push(Array.from({ length: columnCount }, (_, col) => row * 100 + col));
			}
			const currentRows = previousRows.map((row) => row.slice());
			currentRows[1][1] = 999_999;

			const previousRevisionBuffer = buildPreviousRevisionBuffer(previousRows, true);
			const currentValuesPayload = JSON.stringify({ values: currentRows });

			const sheetsScope = nock(baseUrl);
			sheetsScope
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				});
			sheetsScope
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A:ZZZ'))
				.reply(200, currentValuesPayload, { 'Content-Type': 'application/json' });

			const driveScope = nock(driveBaseUrl)
				.get('/drive/v3/files/testDocumentId/revisions')
				.query(true)
				.reply(200, {
					revisions: [{ id: '2', exportLinks: { [BINARY_MIME_TYPE]: previousExportUrl } }],
				});

			const exportScope = nock(exportHost)
				.get(previousExportPath)
				.query(true)
				.reply(200, previousRevisionBuffer, {
					'Content-Type': BINARY_MIME_TYPE,
				});

			// Start measuring on a fresh turn so fixture generation does not skew the sample.
			await new Promise((resolve) => setTimeout(resolve, 0));
			const eventLoopDelay = monitorEventLoopDelay({ resolution: 10 });
			eventLoopDelay.enable();
			let response;
			try {
				({ response } = await testPollingTriggerNode(GoogleSheetsTrigger, {
					credential: mockDeep(),
					mode: 'trigger',
					workflowStaticData: {
						documentId: 'testDocumentId',
						sheetId: 1,
						lastRevision: 1,
						lastRevisionLink: previousExportUrl,
					},
					node: {
						parameters: {
							authentication: 'triggerOAuth2',
							documentId: 'testDocumentId',
							sheetName: 1,
							event: 'anyUpdate',
							options: { dataLocationOnSheet: null },
						},
					},
				}));
				// Wait one timer turn so libuv samples the lag from the final synchronous phase.
				await new Promise((resolve) => setTimeout(resolve, 20));
			} finally {
				eventLoopDelay.disable();
			}

			sheetsScope.done();
			driveScope.done();
			exportScope.done();

			expect(response).toHaveLength(1);
			expect(response?.[0]).toHaveLength(1);
			expect(response?.[0]?.[0]?.json).toMatchObject({
				row_number: 2,
				change_type: 'updated',
				col_0: 100,
				col_1: 999_999,
			});

			const maxEventLoopDelayMs = eventLoopDelay.max / 1e6;
			expect(maxEventLoopDelayMs).toBeLessThan(1000);
		}, 20_000);

		it('should reject an oversized revision and preserve the saved revision', async () => {
			const sheetsScope = nock(baseUrl)
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				})
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A:ZZZ'))
				.reply(200, { values: [['name'], ['apple']] });
			const driveScope = nock(driveBaseUrl)
				.get('/drive/v3/files/testDocumentId/revisions')
				.query(true)
				.reply(200, {
					revisions: [
						{
							id: '2',
							exportLinks: {
								[BINARY_MIME_TYPE]:
									'https://docs.google.com/spreadsheets/export?id=testDocumentId&rev=2',
							},
						},
					],
				});
			const exportScope = nock(exportHost)
				.get(previousExportPath)
				.query(true)
				.reply(200, Buffer.alloc(MAX_REVISION_FILE_SIZE_BYTES + 1), {
					'Content-Type': BINARY_MIME_TYPE,
				});

			const workflowStaticData = {
				documentId: 'testDocumentId',
				sheetId: 1,
				lastRevision: 1,
				lastRevisionLink: previousExportUrl,
			};
			const previousState = { ...workflowStaticData };

			const poll = testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData,
				node: {
					parameters: {
						authentication: 'triggerOAuth2',
						documentId: 'testDocumentId',
						sheetName: 1,
						event: 'anyUpdate',
						options: { dataLocationOnSheet: null },
					},
				},
			});

			await expect(poll).rejects.toBeInstanceOf(NodeOperationError);
			await expect(poll).rejects.toMatchObject({
				message: 'Previous spreadsheet revision is too large to process',
			});

			sheetsScope.done();
			driveScope.done();
			exportScope.done();
			expect(workflowStaticData).toEqual(previousState);
		});

		it('should abort parsing when the poll time budget is exceeded and preserve the saved revision', async () => {
			const rowCount = 25_000;
			const columnCount = 20;
			const header = Array.from({ length: columnCount }, (_, col) => `col_${col}`);
			const previousRows: Array<Array<string | number>> = [header];
			for (let row = 1; row <= rowCount; row++) {
				previousRows.push(Array.from({ length: columnCount }, (_, col) => row * 100 + col));
			}
			const previousRevisionBuffer = buildPreviousRevisionBuffer(previousRows, true);

			const sheetsScope = nock(baseUrl)
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				})
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A:ZZZ'))
				.reply(200, { values: [header, Array.from({ length: columnCount }, (_, col) => col)] });
			const driveScope = nock(driveBaseUrl)
				.get('/drive/v3/files/testDocumentId/revisions')
				.query(true)
				.reply(200, {
					revisions: [
						{
							id: '2',
							exportLinks: {
								[BINARY_MIME_TYPE]:
									'https://docs.google.com/spreadsheets/export?id=testDocumentId&rev=2',
							},
						},
					],
				});
			const exportScope = nock(exportHost)
				.get(previousExportPath)
				.query(true)
				.reply(200, previousRevisionBuffer, {
					'Content-Type': BINARY_MIME_TYPE,
				});

			const workflowStaticData = {
				documentId: 'testDocumentId',
				sheetId: 1,
				lastRevision: 1,
				lastRevisionLink: previousExportUrl,
			};
			const previousState = { ...workflowStaticData };

			const start = Date.now();
			const poll = testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData,
				pollBudgetMs: 25,
				node: {
					parameters: {
						authentication: 'triggerOAuth2',
						documentId: 'testDocumentId',
						sheetName: 1,
						event: 'anyUpdate',
						options: { dataLocationOnSheet: null },
					},
				},
			});

			await expect(poll).rejects.toBeInstanceOf(NodeOperationError);
			await expect(poll).rejects.toMatchObject({
				message: 'Timed out while processing previous spreadsheet revision',
			});
			expect(Date.now() - start).toBeLessThan(2000);

			sheetsScope.done();
			driveScope.done();
			exportScope.done();
			expect(workflowStaticData).toEqual(previousState);
		}, 15_000);

		it('should advance the saved revision without emitting rows when the watched sheet was renamed', async () => {
			const previousRevisionBuffer = buildPreviousRevisionBuffer([['name'], ['apple'], ['banana']]);
			const nextExportUrl = 'https://docs.google.com/spreadsheets/export?id=testDocumentId&rev=2';

			const sheetsScope = nock(baseUrl)
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'RenamedSheet' } }],
				})
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/RenamedSheet!A:ZZZ'))
				.reply(200, { values: [['name'], ['apple'], ['banana']] });
			const driveScope = nock(driveBaseUrl)
				.get('/drive/v3/files/testDocumentId/revisions')
				.query(true)
				.reply(200, {
					revisions: [{ id: '2', exportLinks: { [BINARY_MIME_TYPE]: nextExportUrl } }],
				});
			const exportScope = nock(exportHost)
				.get(previousExportPath)
				.query(true)
				.reply(200, previousRevisionBuffer, {
					'Content-Type': BINARY_MIME_TYPE,
				});

			const workflowStaticData = {
				documentId: 'testDocumentId',
				sheetId: 1,
				lastRevision: 1,
				lastRevisionLink: previousExportUrl,
			};

			const { response } = await testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData,
				node: {
					parameters: {
						authentication: 'triggerOAuth2',
						documentId: 'testDocumentId',
						sheetName: 1,
						event: 'anyUpdate',
						options: { dataLocationOnSheet: null },
					},
				},
			});

			sheetsScope.done();
			driveScope.done();
			exportScope.done();
			expect(response).toBeNull();
			expect(workflowStaticData).toEqual({
				documentId: 'testDocumentId',
				sheetId: 1,
				lastRevision: 2,
				lastRevisionLink: nextExportUrl,
			});
		});

		it('should skip an overlapping poll while the same trigger node is still diffing a revision', async () => {
			const previousRevisionBuffer = buildPreviousRevisionBuffer([['name'], ['apple']]);
			const nextExportUrl = 'https://docs.google.com/spreadsheets/export?id=testDocumentId&rev=2';
			let releaseExport!: () => void;
			const exportStarted = new Promise<void>((resolve) => {
				nock(exportHost)
					.get(previousExportPath)
					.query(true)
					.reply(
						200,
						async () => {
							resolve();
							return await new Promise<Buffer>((done) => {
								releaseExport = () => done(previousRevisionBuffer);
							});
						},
						{
							'Content-Type': BINARY_MIME_TYPE,
						},
					);
			});

			const sheetsScope = nock(baseUrl)
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				})
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A:ZZZ'))
				.reply(200, { values: [['name'], ['banana']] });
			const driveScope = nock(driveBaseUrl)
				.get('/drive/v3/files/testDocumentId/revisions')
				.query(true)
				.reply(200, {
					revisions: [{ id: '2', exportLinks: { [BINARY_MIME_TYPE]: nextExportUrl } }],
				});

			const workflowStaticData = {
				documentId: 'testDocumentId',
				sheetId: 1,
				lastRevision: 1,
				lastRevisionLink: previousExportUrl,
			};
			const nodeConfig = {
				id: 'overlapping-trigger-node',
				parameters: {
					authentication: 'triggerOAuth2',
					documentId: 'testDocumentId',
					sheetName: 1,
					event: 'anyUpdate',
					options: { dataLocationOnSheet: null },
				},
			};

			const firstPoll = testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData,
				node: nodeConfig,
			});

			await exportStarted;

			const overlappingPoll = await testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData,
				node: nodeConfig,
			});

			expect(overlappingPoll.response).toBeNull();

			releaseExport();
			const firstResult = await firstPoll;

			sheetsScope.done();
			driveScope.done();
			expect(firstResult.response).toEqual([
				[
					{
						json: {
							row_number: 2,
							change_type: 'updated',
							name: 'banana',
						},
					},
				],
			]);
			expect(workflowStaticData.lastRevision).toBe(2);
		});

		it('should not emit duplicate rows when a second poll overlaps during revision listing', async () => {
			const previousRevisionBuffer = buildPreviousRevisionBuffer([['name'], ['apple']]);
			const nextExportUrl = 'https://docs.google.com/spreadsheets/export?id=testDocumentId&rev=2';
			let releaseFirstRevisions!: () => void;
			let resolveFirstPollDone!: () => void;
			const firstPollDone = new Promise<void>((resolve) => {
				resolveFirstPollDone = resolve;
			});
			let revisionsCalls = 0;

			nock(baseUrl)
				.persist()
				.get('/v4/spreadsheets/testDocumentId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				})
				.get((uri) => uri.startsWith('/v4/spreadsheets/testDocumentId/values/testSheetName!A:ZZZ'))
				.reply(200, { values: [['name'], ['banana']] });
			nock(exportHost)
				.persist()
				.get(previousExportPath)
				.query(true)
				.reply(200, previousRevisionBuffer, {
					'Content-Type': BINARY_MIME_TYPE,
				});

			const firstRevisionsStarted = new Promise<void>((resolve) => {
				nock(driveBaseUrl)
					.persist()
					.get('/drive/v3/files/testDocumentId/revisions')
					.query(true)
					.reply(200, async () => {
						revisionsCalls += 1;
						if (revisionsCalls === 1) {
							resolve();
							await new Promise<void>((done) => {
								releaseFirstRevisions = done;
							});
						} else {
							await firstPollDone;
						}
						return {
							revisions: [{ id: '2', exportLinks: { [BINARY_MIME_TYPE]: nextExportUrl } }],
						};
					});
			});

			const workflowStaticData = {
				documentId: 'testDocumentId',
				sheetId: 1,
				lastRevision: 1,
				lastRevisionLink: previousExportUrl,
			};
			const nodeConfig = {
				id: 'revisions-overlap-trigger-node',
				parameters: {
					authentication: 'triggerOAuth2',
					documentId: 'testDocumentId',
					sheetName: 1,
					event: 'anyUpdate',
					options: { dataLocationOnSheet: null },
				},
			};

			const firstPoll = testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData,
				node: nodeConfig,
			});

			await firstRevisionsStarted;

			// Start a second tick while the first is still listing revisions.
			const secondPoll = testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData,
				node: nodeConfig,
			});

			// Yield a tick so an unguarded second poll can enter revision listing before the first finishes.
			await new Promise((resolve) => setTimeout(resolve, 10));

			releaseFirstRevisions();
			const firstResult = await firstPoll;
			resolveFirstPollDone();
			const secondResult = await secondPoll;

			expect(secondResult.response).toBeNull();
			expect(revisionsCalls).toBe(1);
			expect(firstResult.response).toEqual([
				[
					{
						json: {
							row_number: 2,
							change_type: 'updated',
							name: 'banana',
						},
					},
				],
			]);
			expect(workflowStaticData.lastRevision).toBe(2);
		});

		it('should defer without error and preserve the saved revision when the worker queue stays busy for the poll budget', async () => {
			const rowCount = 25_000;
			const columnCount = 20;
			const header = Array.from({ length: columnCount }, (_, col) => `col_${col}`);
			const largePreviousRows: Array<Array<string | number>> = [header];
			for (let row = 1; row <= rowCount; row++) {
				largePreviousRows.push(Array.from({ length: columnCount }, (_, col) => row * 100 + col));
			}
			const largeCurrentRows = largePreviousRows.map((row) => row.slice());
			largeCurrentRows[1][1] = 999_999;

			const largeRevisionBuffer = buildPreviousRevisionBuffer(largePreviousRows, true);
			const smallRevisionBuffer = buildPreviousRevisionBuffer([['name'], ['apple']]);

			const largePreviousExportUrl = `${exportHost}${previousExportPath}?id=largeDocId&exportFormat=xlsx`;
			const largeNextExportUrl = `${exportHost}${previousExportPath}?id=largeDocId&rev=2`;
			const smallPreviousExportUrl = `${exportHost}${previousExportPath}?id=smallDocId&exportFormat=xlsx`;
			const smallNextExportUrl = `${exportHost}${previousExportPath}?id=smallDocId&rev=2`;

			const largeSheetsScope = nock(baseUrl)
				.get('/v4/spreadsheets/largeDocId')
				.query({ fields: 'sheets.properties' })
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				})
				.get((uri) => uri.startsWith('/v4/spreadsheets/largeDocId/values/testSheetName!A:ZZZ'))
				.reply(200, JSON.stringify({ values: largeCurrentRows }), {
					'Content-Type': 'application/json',
				});
			const largeDriveScope = nock(driveBaseUrl)
				.get('/drive/v3/files/largeDocId/revisions')
				.query(true)
				.reply(200, {
					revisions: [{ id: '2', exportLinks: { [BINARY_MIME_TYPE]: largeNextExportUrl } }],
				});

			let markLargeExportServed!: () => void;
			const largeExportServed = new Promise<void>((resolve) => {
				markLargeExportServed = resolve;
			});
			const largeExportScope = nock(exportHost)
				.get(previousExportPath)
				.query((query) => query.id === 'largeDocId')
				.reply(
					200,
					() => {
						markLargeExportServed();
						return largeRevisionBuffer;
					},
					{ 'Content-Type': BINARY_MIME_TYPE },
				);

			const smallSheetsScope = nock(baseUrl)
				.get('/v4/spreadsheets/smallDocId')
				.query({ fields: 'sheets.properties' })
				.times(2)
				.reply(200, {
					sheets: [{ properties: { sheetId: 1, title: 'testSheetName' } }],
				})
				.get((uri) => uri.startsWith('/v4/spreadsheets/smallDocId/values/testSheetName!A:ZZZ'))
				.times(2)
				.reply(200, { values: [['name'], ['banana']] });
			const smallDriveScope = nock(driveBaseUrl)
				.get('/drive/v3/files/smallDocId/revisions')
				.query(true)
				.times(2)
				.reply(200, {
					revisions: [{ id: '2', exportLinks: { [BINARY_MIME_TYPE]: smallNextExportUrl } }],
				});
			const smallExportScope = nock(exportHost)
				.get(previousExportPath)
				.query((query) => query.id === 'smallDocId')
				.times(2)
				.reply(200, smallRevisionBuffer, { 'Content-Type': BINARY_MIME_TYPE });

			const largeStaticData = {
				documentId: 'largeDocId',
				sheetId: 1,
				lastRevision: 1,
				lastRevisionLink: largePreviousExportUrl,
			};
			const smallStaticData = {
				documentId: 'smallDocId',
				sheetId: 1,
				lastRevision: 1,
				lastRevisionLink: smallPreviousExportUrl,
			};
			const initialSmallStaticData = { ...smallStaticData };

			const largePoll = testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData: largeStaticData,
				pollBudgetMs: 15_000,
				node: {
					id: 'busy-large-trigger-node',
					parameters: {
						authentication: 'triggerOAuth2',
						documentId: 'largeDocId',
						sheetName: 1,
						event: 'anyUpdate',
						options: { dataLocationOnSheet: null },
					},
				},
			});

			await largeExportServed;
			// Let the large poll finish receiving the response and acquire the worker slot.
			await new Promise((resolve) => setTimeout(resolve, 30));

			const deferredSmallResult = await testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData: smallStaticData,
				pollBudgetMs: 25,
				node: {
					id: 'queued-small-trigger-node',
					parameters: {
						authentication: 'triggerOAuth2',
						documentId: 'smallDocId',
						sheetName: 1,
						event: 'anyUpdate',
						options: { dataLocationOnSheet: null },
					},
				},
			});

			expect(deferredSmallResult.response).toBeNull();
			expect(smallStaticData).toEqual(initialSmallStaticData);

			const largeResult = await largePoll;
			expect(largeResult.response?.[0]?.[0]?.json).toMatchObject({
				row_number: 2,
				change_type: 'updated',
				col_0: 100,
				col_1: 999_999,
			});
			expect(largeStaticData.lastRevision).toBe(2);

			// The next poll of the small trigger retries against the preserved revision.
			const retriedSmallResult = await testPollingTriggerNode(GoogleSheetsTrigger, {
				credential: mockDeep(),
				mode: 'trigger',
				workflowStaticData: smallStaticData,
				pollBudgetMs: 5_000,
				node: {
					id: 'queued-small-trigger-node',
					parameters: {
						authentication: 'triggerOAuth2',
						documentId: 'smallDocId',
						sheetName: 1,
						event: 'anyUpdate',
						options: { dataLocationOnSheet: null },
					},
				},
			});

			largeSheetsScope.done();
			largeDriveScope.done();
			largeExportScope.done();
			smallSheetsScope.done();
			smallDriveScope.done();
			smallExportScope.done();

			expect(retriedSmallResult.response).toEqual([
				[
					{
						json: {
							row_number: 2,
							change_type: 'updated',
							name: 'banana',
						},
					},
				],
			]);
			expect(smallStaticData).toEqual({
				documentId: 'smallDocId',
				sheetId: 1,
				lastRevision: 2,
				lastRevisionLink: smallNextExportUrl,
			});
		}, 20_000);
	});

	describe('node description', () => {
		const description = new GoogleSheetsTrigger().description;

		it('should expose Service Account and OAuth2 authentication options', () => {
			const authentication = description.properties.find(
				(property) => property.name === 'authentication',
			);

			expect(authentication).toBeDefined();
			expect(authentication?.type).toBe('options');
			expect(authentication?.default).toBe('triggerOAuth2');
			expect(authentication?.options?.map((option) => 'value' in option && option.value)).toEqual([
				'serviceAccount',
				'triggerOAuth2',
			]);
		});

		it('should gate the googleApi credential behind the serviceAccount auth option', () => {
			const googleApi = description.credentials?.find(
				(credential) => credential.name === 'googleApi',
			);

			expect(googleApi).toBeDefined();
			expect(googleApi?.testedBy).toBe('googleApiCredentialTest');
			expect(googleApi?.displayOptions?.show?.authentication).toEqual(['serviceAccount']);
		});

		it('should gate the OAuth2 credential behind the triggerOAuth2 auth option', () => {
			const oauth2 = description.credentials?.find(
				(credential) => credential.name === 'googleSheetsTriggerOAuth2Api',
			);

			expect(oauth2).toBeDefined();
			expect(oauth2?.displayOptions?.show?.authentication).toEqual(['triggerOAuth2']);
		});

		it('should register the googleApi credential test method', () => {
			expect(
				new GoogleSheetsTrigger().methods.credentialTest.googleApiCredentialTest,
			).toBeDefined();
		});
	});
});

import type { MockProxy } from 'vitest-mock-extended';
import { mock } from 'vitest-mock-extended';
import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { Readable } from 'stream';

import { HelpScout } from './HelpScout.node';
import * as GenericFunctions from './GenericFunctions';
import type { Mock, MockedFunction } from 'vitest';

vi.mock('./GenericFunctions', async (importOriginal) => ({
	...(await importOriginal<typeof import('./GenericFunctions')>()),
	helpscoutApiRequest: vi.fn(),
	helpscoutApiRequestAllItems: vi.fn(),
}));

describe('HelpScout Node', () => {
	let helpScout: HelpScout;
	let mockExecuteFunctions: MockProxy<IExecuteFunctions>;
	const mockHelpscoutApiRequest = GenericFunctions.helpscoutApiRequest as MockedFunction<
		typeof GenericFunctions.helpscoutApiRequest
	>;
	const mockHelpscoutApiRequestAllItems =
		GenericFunctions.helpscoutApiRequestAllItems as MockedFunction<
			typeof GenericFunctions.helpscoutApiRequestAllItems
		>;

	beforeEach(() => {
		helpScout = new HelpScout();
		mockExecuteFunctions = mock<IExecuteFunctions>({
			helpers: {
				assertBinaryData: vi.fn(),
				getBinaryStream: vi.fn(),
				binaryToBuffer: vi.fn(),
				constructExecutionMetaData: vi.fn((data: any) => data),
				returnJsonArray: vi.fn((data: any) =>
					Array.isArray(data) ? data.map((d) => ({ json: d })) : [{ json: data }],
				),
			},
		});
		vi.clearAllMocks();
		mockExecuteFunctions.getTimezone.mockReturnValue('UTC');
	});

	describe('Thread create operation - binary attachments', () => {
		it('should stream large binary files using getBinaryStream when binary data has an id', async () => {
			const inputData: INodeExecutionData[] = [
				{
					json: {},
					binary: {
						file1: {
							data: '',
							mimeType: 'image/png',
							fileName: 'test-image.png',
							fileExtension: 'png',
							id: 'binary-data-id-123',
						},
					},
				},
			];

			mockExecuteFunctions.getInputData.mockReturnValue(inputData);
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce('thread')
				.mockReturnValueOnce('create')
				.mockReturnValueOnce('conv-123')
				.mockReturnValueOnce('Test message')
				.mockReturnValueOnce({ customerId: 'customer-123' })
				.mockReturnValueOnce({
					attachmentsBinary: [{ property: 'file1' }],
				})
				.mockReturnValueOnce('note');

			mockExecuteFunctions.getNode.mockReturnValue({
				name: 'HelpScout',
				type: 'n8n-nodes-base.helpScout',
				typeVersion: 1,
				id: 'test-node-id',
			} as any);

			mockExecuteFunctions.continueOnFail.mockReturnValue(false);

			const mockBuffer = Buffer.from('mock-binary-content');
			const assertBinaryData = mockExecuteFunctions.helpers.assertBinaryData as Mock;
			const getBinaryStream = mockExecuteFunctions.helpers.getBinaryStream as Mock;
			const binaryToBuffer = mockExecuteFunctions.helpers.binaryToBuffer as Mock;

			assertBinaryData.mockReturnValue({
				data: '',
				mimeType: 'image/png',
				fileName: 'test-image.png',
				fileExtension: 'png',
				id: 'binary-data-id-123',
			});

			getBinaryStream.mockResolvedValue(Readable.from(mockBuffer) as any);
			binaryToBuffer.mockResolvedValue(mockBuffer);

			mockHelpscoutApiRequest.mockResolvedValue({ success: true });

			await helpScout.execute.call(mockExecuteFunctions);

			expect(mockExecuteFunctions.helpers.assertBinaryData).toHaveBeenCalledWith(0, 'file1');
			expect(mockExecuteFunctions.helpers.getBinaryStream).toHaveBeenCalledWith(
				'binary-data-id-123',
				256 * 1024,
			);
			expect(mockExecuteFunctions.helpers.binaryToBuffer).toHaveBeenCalled();

			expect(mockHelpscoutApiRequest).toHaveBeenCalledWith(
				'POST',
				expect.objectContaining({ value: '/v2/conversations/conv-123/notes' }),
				expect.objectContaining({
					text: 'Test message',
					customer: { id: 'customer-123' },
					attachments: expect.arrayContaining([
						expect.objectContaining({
							fileName: 'test-image.png',
							mimeType: 'image/png',
							data: mockBuffer.toString('base64'),
						}),
					]),
				}),
			);
		});

		it('should use direct base64 data when binary data does not have an id', async () => {
			const base64Data = Buffer.from('test-file-content').toString('base64');
			const inputData: INodeExecutionData[] = [
				{
					json: {},
					binary: {
						file1: {
							data: base64Data,
							mimeType: 'application/pdf',
							fileName: 'document.pdf',
							fileExtension: 'pdf',
						},
					},
				},
			];

			mockExecuteFunctions.getInputData.mockReturnValue(inputData);
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce('thread')
				.mockReturnValueOnce('create')
				.mockReturnValueOnce('conv-456')
				.mockReturnValueOnce('Test message with PDF')
				.mockReturnValueOnce({ customerEmail: 'customer@example.com' })
				.mockReturnValueOnce({
					attachmentsBinary: [{ property: 'file1' }],
				})
				.mockReturnValueOnce('note');

			mockExecuteFunctions.getNode.mockReturnValue({
				name: 'HelpScout',
				type: 'n8n-nodes-base.helpScout',
				typeVersion: 1,
				id: 'test-node-id',
			} as any);

			mockExecuteFunctions.continueOnFail.mockReturnValue(false);

			const assertBinaryData = mockExecuteFunctions.helpers.assertBinaryData as Mock;
			assertBinaryData.mockReturnValue({
				data: base64Data,
				mimeType: 'application/pdf',
				fileName: 'document.pdf',
				fileExtension: 'pdf',
			});

			mockHelpscoutApiRequest.mockResolvedValue({ success: true });

			await helpScout.execute.call(mockExecuteFunctions);

			expect(assertBinaryData).toHaveBeenCalledWith(0, 'file1');
			expect(mockExecuteFunctions.helpers.getBinaryStream).not.toHaveBeenCalled();

			expect(mockHelpscoutApiRequest).toHaveBeenCalledWith(
				'POST',
				expect.objectContaining({ value: '/v2/conversations/conv-456/notes' }),
				expect.objectContaining({
					text: 'Test message with PDF',
					customer: { email: 'customer@example.com' },
					attachments: expect.arrayContaining([
						expect.objectContaining({
							fileName: 'document.pdf',
							mimeType: 'application/pdf',
							data: base64Data,
						}),
					]),
				}),
			);
		});

		it('should process multiple binary attachments in a single request', async () => {
			const inputData: INodeExecutionData[] = [
				{
					json: {},
					binary: {
						file1: {
							data: Buffer.from('file1-content').toString('base64'),
							mimeType: 'image/png',
							fileName: 'image1.png',
							fileExtension: 'png',
						},
						file2: {
							data: Buffer.from('file2-content').toString('base64'),
							mimeType: 'image/jpeg',
							fileName: 'image2.jpg',
							fileExtension: 'jpg',
						},
					},
				},
			];

			mockExecuteFunctions.getInputData.mockReturnValue(inputData);
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce('thread')
				.mockReturnValueOnce('create')
				.mockReturnValueOnce('conv-789')
				.mockReturnValueOnce('Multiple attachments')
				.mockReturnValueOnce({ customerId: 'customer-789' })
				.mockReturnValueOnce({
					attachmentsBinary: [{ property: 'file1' }, { property: 'file2' }],
				})
				.mockReturnValueOnce('note');

			mockExecuteFunctions.getNode.mockReturnValue({
				name: 'HelpScout',
				type: 'n8n-nodes-base.helpScout',
				typeVersion: 1,
				id: 'test-node-id',
			} as any);

			mockExecuteFunctions.continueOnFail.mockReturnValue(false);

			const assertBinaryData = mockExecuteFunctions.helpers.assertBinaryData as Mock;
			assertBinaryData
				.mockReturnValueOnce({
					data: Buffer.from('file1-content').toString('base64'),
					mimeType: 'image/png',
					fileName: 'image1.png',
					fileExtension: 'png',
				})
				.mockReturnValueOnce({
					data: Buffer.from('file2-content').toString('base64'),
					mimeType: 'image/jpeg',
					fileName: 'image2.jpg',
					fileExtension: 'jpg',
				});

			mockHelpscoutApiRequest.mockResolvedValue({ success: true });

			await helpScout.execute.call(mockExecuteFunctions);

			expect(assertBinaryData).toHaveBeenCalledTimes(2);
			expect(assertBinaryData).toHaveBeenNthCalledWith(1, 0, 'file1');
			expect(assertBinaryData).toHaveBeenNthCalledWith(2, 0, 'file2');

			const callArgs = mockHelpscoutApiRequest.mock.calls[0];
			expect(callArgs[2].attachments).toHaveLength(2);
			expect(callArgs[2].attachments).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						fileName: 'image1.png',
						mimeType: 'image/png',
					}),
					expect.objectContaining({
						fileName: 'image2.jpg',
						mimeType: 'image/jpeg',
					}),
				]),
			);
		});

		it('should throw error when specified binary property does not exist on input', async () => {
			const inputData: INodeExecutionData[] = [
				{
					json: {},
					binary: {
						existingFile: {
							data: 'base64data',
							mimeType: 'image/png',
							fileName: 'existing.png',
							fileExtension: 'png',
						},
					},
				},
			];

			mockExecuteFunctions.getInputData.mockReturnValue(inputData);
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce('thread')
				.mockReturnValueOnce('create')
				.mockReturnValueOnce('conv-error')
				.mockReturnValueOnce('Test error')
				.mockReturnValueOnce({ customerId: 'customer-error' })
				.mockReturnValueOnce({
					attachmentsBinary: [{ property: 'nonExistentFile' }],
				})
				.mockReturnValueOnce('note');

			mockExecuteFunctions.getNode.mockReturnValue({
				name: 'HelpScout',
				type: 'n8n-nodes-base.helpScout',
				typeVersion: 1,
				id: 'test-node-id',
			} as any);

			mockExecuteFunctions.continueOnFail.mockReturnValue(false);

			const assertBinaryData = mockExecuteFunctions.helpers.assertBinaryData as Mock;
			assertBinaryData.mockImplementation(() => {
				throw new NodeOperationError(
					mockExecuteFunctions.getNode(),
					'Binary property nonExistentFile does not exist on input',
					{ itemIndex: 0 },
				);
			});

			await expect(helpScout.execute.call(mockExecuteFunctions)).rejects.toThrow(
				'Binary property nonExistentFile does not exist on input',
			);

			expect(assertBinaryData).toHaveBeenCalledWith(0, 'nonExistentFile');
		});

		it('should use default fileName "unknown" when binary data has no fileName', async () => {
			const inputData: INodeExecutionData[] = [
				{
					json: {},
					binary: {
						file1: {
							data: Buffer.from('content').toString('base64'),
							mimeType: 'application/octet-stream',
							fileExtension: 'bin',
						} as any,
					},
				},
			];

			mockExecuteFunctions.getInputData.mockReturnValue(inputData);
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce('thread')
				.mockReturnValueOnce('create')
				.mockReturnValueOnce('conv-default')
				.mockReturnValueOnce('Default filename test')
				.mockReturnValueOnce({ customerId: 'customer-default' })
				.mockReturnValueOnce({
					attachmentsBinary: [{ property: 'file1' }],
				})
				.mockReturnValueOnce('note');

			mockExecuteFunctions.getNode.mockReturnValue({
				name: 'HelpScout',
				type: 'n8n-nodes-base.helpScout',
				typeVersion: 1,
				id: 'test-node-id',
			} as any);

			mockExecuteFunctions.continueOnFail.mockReturnValue(false);

			const assertBinaryData = mockExecuteFunctions.helpers.assertBinaryData as Mock;
			assertBinaryData.mockReturnValue({
				data: Buffer.from('content').toString('base64'),
				mimeType: 'application/octet-stream',
				fileExtension: 'bin',
			} as any);

			mockHelpscoutApiRequest.mockResolvedValue({ success: true });

			await helpScout.execute.call(mockExecuteFunctions);

			expect(mockHelpscoutApiRequest).toHaveBeenCalledWith(
				'POST',
				expect.objectContaining({ value: '/v2/conversations/conv-default/notes' }),
				expect.objectContaining({
					attachments: expect.arrayContaining([
						expect.objectContaining({
							fileName: 'unknown',
							mimeType: 'application/octet-stream',
						}),
					]),
				}),
			);
		});

		it('should handle IBinaryData object passed directly as property value', async () => {
			const base64Data = Buffer.from('direct-binary-content').toString('base64');
			const inputData: INodeExecutionData[] = [
				{
					json: {},
					binary: {},
				},
			];

			const binaryDataObject = {
				data: base64Data,
				mimeType: 'image/gif',
				fileName: 'animation.gif',
				fileExtension: 'gif',
			};

			mockExecuteFunctions.getInputData.mockReturnValue(inputData);
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce('thread')
				.mockReturnValueOnce('create')
				.mockReturnValueOnce('conv-obj')
				.mockReturnValueOnce('Test with IBinaryData object')
				.mockReturnValueOnce({ customerId: 'customer-obj' })
				.mockReturnValueOnce({
					attachmentsBinary: [{ property: binaryDataObject }],
				})
				.mockReturnValueOnce('note');

			mockExecuteFunctions.getNode.mockReturnValue({
				name: 'HelpScout',
				type: 'n8n-nodes-base.helpScout',
				typeVersion: 1,
				id: 'test-node-id',
			} as any);

			mockExecuteFunctions.continueOnFail.mockReturnValue(false);

			const assertBinaryData = mockExecuteFunctions.helpers.assertBinaryData as Mock;
			assertBinaryData.mockReturnValue(binaryDataObject);

			mockHelpscoutApiRequest.mockResolvedValue({ success: true });

			await helpScout.execute.call(mockExecuteFunctions);

			expect(assertBinaryData).toHaveBeenCalledWith(0, binaryDataObject);

			expect(mockHelpscoutApiRequest).toHaveBeenCalledWith(
				'POST',
				expect.objectContaining({ value: '/v2/conversations/conv-obj/notes' }),
				expect.objectContaining({
					attachments: expect.arrayContaining([
						expect.objectContaining({
							fileName: 'animation.gif',
							mimeType: 'image/gif',
							data: base64Data,
						}),
					]),
				}),
			);
		});
	});

	describe('Conversation getAll - modifiedSince handling', () => {
		beforeEach(() => {
			mockExecuteFunctions.getInputData.mockReturnValue([{ json: {} }]);
			mockExecuteFunctions.continueOnFail.mockReturnValue(false);
			mockHelpscoutApiRequestAllItems.mockResolvedValue([]);
		});

		it('should handle modifiedSince when provided as an array (date picker)', async () => {
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce('conversation') // resource
				.mockReturnValueOnce('getAll') // operation
				.mockReturnValueOnce(true) // returnAll
				.mockReturnValueOnce({ modifiedSince: ['2024-01-01T00:00:00Z'] }); // options

			await helpScout.execute.call(mockExecuteFunctions);

			expect(mockHelpscoutApiRequestAllItems).toHaveBeenCalledWith(
				'_embedded.conversations',
				'GET',
				expect.objectContaining({ value: '/v3/conversations' }),
				{},
				expect.objectContaining({ modifiedSince: '2024-01-01T00:00:00Z' }),
				undefined,
			);
		});

		it('should handle modifiedSince when provided as a string', async () => {
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce('conversation') // resource
				.mockReturnValueOnce('getAll') // operation
				.mockReturnValueOnce(true) // returnAll
				.mockReturnValueOnce({ modifiedSince: '2024-06-15T12:00:00Z' }); // options

			await helpScout.execute.call(mockExecuteFunctions);

			expect(mockHelpscoutApiRequestAllItems).toHaveBeenCalledWith(
				'_embedded.conversations',
				'GET',
				expect.objectContaining({ value: '/v3/conversations' }),
				{},
				expect.objectContaining({ modifiedSince: '2024-06-15T12:00:00Z' }),
				undefined,
			);
		});
	});

	describe('Customer getAll - modifiedSince handling', () => {
		beforeEach(() => {
			mockExecuteFunctions.getInputData.mockReturnValue([{ json: {} }]);
			mockExecuteFunctions.continueOnFail.mockReturnValue(false);
			mockHelpscoutApiRequestAllItems.mockResolvedValue([]);
		});

		it('should handle modifiedSince when provided as an array (date picker)', async () => {
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce('customer') // resource
				.mockReturnValueOnce('getAll') // operation
				.mockReturnValueOnce(true) // returnAll
				.mockReturnValueOnce({ modifiedSince: ['2024-03-01T00:00:00Z'] }); // options

			await helpScout.execute.call(mockExecuteFunctions);

			expect(mockHelpscoutApiRequestAllItems).toHaveBeenCalledWith(
				'_embedded.customers',
				'GET',
				expect.objectContaining({ value: '/v3/customers' }),
				{},
				expect.objectContaining({ modifiedSince: '2024-03-01T00:00:00Z' }),
				undefined,
			);
		});

		it('should handle modifiedSince when provided as a string', async () => {
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce('customer') // resource
				.mockReturnValueOnce('getAll') // operation
				.mockReturnValueOnce(true) // returnAll
				.mockReturnValueOnce({ modifiedSince: '2024-09-01T00:00:00Z' }); // options

			await helpScout.execute.call(mockExecuteFunctions);

			expect(mockHelpscoutApiRequestAllItems).toHaveBeenCalledWith(
				'_embedded.customers',
				'GET',
				expect.objectContaining({ value: '/v3/customers' }),
				{},
				expect.objectContaining({ modifiedSince: '2024-09-01T00:00:00Z' }),
				undefined,
			);
		});
	});

	describe('Get many on the v3 endpoints', () => {
		const node = {
			name: 'HelpScout',
			type: 'n8n-nodes-base.helpScout',
			typeVersion: 1,
			id: 'test-node-id',
		};

		const runGetMany = async (
			resource: 'conversation' | 'customer',
			options: Record<string, unknown>,
			limit?: number,
		) => {
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce(resource)
				.mockReturnValueOnce('getAll')
				.mockReturnValueOnce(limit === undefined)
				.mockReturnValueOnce(options);
			if (limit !== undefined) mockExecuteFunctions.getNodeParameter.mockReturnValueOnce(limit);
			return await helpScout.execute.call(mockExecuteFunctions);
		};

		const lastCall = () => {
			const [property, method, endpoint, body, qs, maxItems] =
				mockHelpscoutApiRequestAllItems.mock.calls.at(-1)!;
			return { property, method, path: (endpoint as { value: string }).value, body, qs, maxItems };
		};

		beforeEach(() => {
			mockExecuteFunctions.getInputData.mockReturnValue([{ json: {} }]);
			mockExecuteFunctions.continueOnFail.mockReturnValue(false);
			mockExecuteFunctions.getNode.mockReturnValue(node as any);
			mockHelpscoutApiRequestAllItems.mockResolvedValue([]);
		});

		describe('Conversation', () => {
			it('should send the typed filters to List Conversations with their v3 names', async () => {
				await runGetMany('conversation', {
					mailbox: '123',
					assignTo: 1771,
					status: 'closed',
					tags: ['vip', 'urgent'],
					number: 42,
					modifiedSince: '2024-01-01T00:00:00Z',
					embed: 'threads',
					sortField: 'modifiedAt',
					sortOrder: 'asc',
				});

				expect(lastCall().path).toBe('/v3/conversations');
				expect(lastCall().qs).toEqual({
					inboxId: '123',
					assignedId: 1771,
					status: 'closed',
					tag: 'vip,urgent',
					number: 42,
					modifiedSince: '2024-01-01T00:00:00Z',
					embed: 'threads',
					sortField: 'modifiedAt',
					sortOrder: 'asc',
				});
			});

			it('should not send blank or zero options, which v3 rejects', async () => {
				await runGetMany('conversation', {
					embed: '',
					assignTo: 0,
					number: 0,
					sortField: '',
					mailbox: '',
					tags: [],
					modifiedSince: '',
				});

				expect(lastCall().qs).toEqual({});
			});

			it('should add no clauses for blank or zero options in a search', async () => {
				await runGetMany('conversation', {
					query: 'tag:vip',
					status: 'all',
					mailbox: '',
					tags: [],
					modifiedSince: '',
					assignTo: 0,
					number: 0,
				});

				expect(lastCall().path).toBe('/v3/conversations/search');
				expect(lastCall().qs).toEqual({ query: '(tag:vip)' });
			});

			it('should send Mailbox ID to List Conversations as a clean comma-separated list', async () => {
				await runGetMany('conversation', { mailbox: '1, 2,,3 ' });

				expect(lastCall().qs).toEqual({ inboxId: '1,2,3' });
			});

			it('should read Modified Since in the workflow timezone for List and Search', async () => {
				mockExecuteFunctions.getTimezone.mockReturnValue('Europe/Madrid');

				await runGetMany('conversation', { modifiedSince: '2024-02-27T10:00:00' });
				expect(lastCall().qs).toEqual({ modifiedSince: '2024-02-27T09:00:00Z' });

				await runGetMany('conversation', {
					query: 'tag:vip',
					status: 'all',
					modifiedSince: '2024-02-27T10:00:00',
				});
				expect(lastCall().qs).toEqual({
					query: '(tag:vip) AND modifiedAt:[2024-02-27T09:00:00Z TO *]',
				});
			});

			it('should send List Conversations a UTC Modified Since without milliseconds', async () => {
				await runGetMany('conversation', { modifiedSince: '2024-02-27T10:00:00.123+02:00' });

				expect(lastCall().qs).toEqual({ modifiedSince: '2024-02-27T08:00:00Z' });
			});

			it.each([
				['a search', { query: 'tag:vip' }],
				['a list', {}],
			])(
				'should reject an invalid Modified Since in %s before calling the API',
				async (_, extra) => {
					const error = await runGetMany('conversation', {
						...extra,
						modifiedSince: 'not a date',
					}).catch((e: unknown) => e);

					expect(error).toBeInstanceOf(NodeOperationError);
					expect((error as Error).message).toContain('"not a date" is not a valid date');
					expect(mockHelpscoutApiRequestAllItems).not.toHaveBeenCalled();
				},
			);

			it('should accept a search query of exactly 500 characters', async () => {
				// "(" + 498 characters + ")" with no other clauses
				await runGetMany('conversation', { query: 'a'.repeat(498), status: 'all' });

				expect((lastCall().qs as { query: string }).query).toHaveLength(500);
			});

			it('should reject a search query over 500 characters and explain the added clauses', async () => {
				const error = await runGetMany('conversation', { query: 'a'.repeat(490) }).catch(
					(e: unknown) => e,
				);

				expect(error).toBeInstanceOf(NodeOperationError);
				expect((error as Error).message).toContain('limit of 500');
				expect((error as Error).message).toContain('count toward the limit');
				expect((error as Error).message).toContain('Status to All');
				expect(mockHelpscoutApiRequestAllItems).not.toHaveBeenCalled();
			});

			it('should call Search Conversations with the filters folded into the query', async () => {
				await runGetMany('conversation', {
					query: 'subject:refund OR body:refund',
					mailbox: '1, 2',
					status: 'open',
					tags: ['dogs love carrots'],
					assignTo: 1771,
					number: 42,
					modifiedSince: '2024-02-27T10:00:00.000+02:00',
					embed: 'threads',
					sortField: 'createdAt',
					sortOrder: 'desc',
				});

				expect(lastCall().path).toBe('/v3/conversations/search');
				expect(lastCall().qs).toEqual({
					query:
						'(subject:refund OR body:refund) AND inboxId:(1 OR 2) AND status:(active OR pending) AND tag:"dogs love carrots" AND assignedId:1771 AND number:42 AND modifiedAt:[2024-02-27T08:00:00Z TO *]',
					embed: 'threads',
					sortField: 'createdAt',
					sortOrder: 'desc',
				});
			});

			it('should keep v2 query semantics by adding status:active when no status is set', async () => {
				await runGetMany('conversation', { query: 'tag:vip' });

				expect(lastCall().qs).toEqual({ query: '(tag:vip) AND status:active' });
			});

			it('should add no status clause for status all', async () => {
				await runGetMany('conversation', { query: 'tag:vip', status: 'all' });

				expect(lastCall().qs).toEqual({ query: '(tag:vip)' });
			});

			it('should quote and escape tag names in the query', async () => {
				await runGetMany('conversation', {
					query: 'tag:vip',
					status: 'all',
					tags: ['a"b', 'c\\d'],
				});

				expect(lastCall().qs).toEqual({ query: '(tag:vip) AND tag:("a\\"b" OR "c\\\\d")' });
			});
		});

		describe('Customer', () => {
			it('should send only firstName, lastName and modifiedSince to List Customers', async () => {
				await runGetMany('customer', {
					firstName: 'Mary Ann',
					lastName: 'Smith',
					modifiedSince: ['2024-03-01T00:00:00Z'],
				});

				expect(lastCall().path).toBe('/v3/customers');
				expect(lastCall().qs).toEqual({
					firstName: 'Mary Ann',
					lastName: 'Smith',
					modifiedSince: '2024-03-01T00:00:00Z',
				});
			});

			it('should call Search Customers with the filters folded into the query', async () => {
				await runGetMany('customer', {
					query: 'email:(a@acme.com OR b@acme.com)',
					firstName: 'Mary Ann',
					lastName: 'Smith',
					modifiedSince: '2024-03-01T00:00:00Z',
				});

				expect(lastCall().path).toBe('/v3/customers/search');
				expect(lastCall().qs).toEqual({
					query:
						'(email:(a@acme.com OR b@acme.com)) AND firstName:"Mary Ann" AND lastName:"Smith" AND modifiedAt:[2024-03-01T00:00:00Z TO *]',
				});
			});

			it('should send nothing to List Customers for blank options', async () => {
				await runGetMany('customer', { firstName: '', lastName: '', modifiedSince: '' });

				expect(lastCall().path).toBe('/v3/customers');
				expect(lastCall().qs).toEqual({});
			});

			it('should add no clauses for blank options in a search', async () => {
				await runGetMany('customer', {
					query: 'email:"a@acme.com"',
					firstName: '',
					lastName: '',
					modifiedSince: '',
				});

				expect(lastCall().qs).toEqual({ query: '(email:"a@acme.com")' });
			});

			it('should quote names that are not strings, such as expression results', async () => {
				await runGetMany('customer', { query: 'email:"a@acme.com"', lastName: 42 });

				expect(lastCall().qs).toEqual({ query: '(email:"a@acme.com") AND lastName:"42"' });
			});

			it('should reject a search query over 500 characters', async () => {
				const error = await runGetMany('customer', {
					query: 'a'.repeat(480),
					firstName: 'Mary Ann',
				}).catch((e: unknown) => e);

				expect(error).toBeInstanceOf(NodeOperationError);
				expect((error as Error).message).toContain('limit of 500');
				expect(mockHelpscoutApiRequestAllItems).not.toHaveBeenCalled();
			});
		});

		describe('limit', () => {
			it.each([
				['conversation', '_embedded.conversations', {}],
				['conversation', '_embedded.conversations', { query: 'tag:vip' }],
				['customer', '_embedded.customers', {}],
				['customer', '_embedded.customers', { query: 'firstName:Ada' }],
			] as const)(
				'should not send limit to the %s endpoint and truncate to it (%j)',
				async (resource, property, options) => {
					mockHelpscoutApiRequestAllItems.mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 3 }]);

					const result = await runGetMany(resource, options, 2);

					expect(lastCall().property).toBe(property);
					expect(lastCall().qs).not.toHaveProperty('limit');
					expect(lastCall().maxItems).toBe(2);
					expect(result[0]).toHaveLength(2);
				},
			);
		});

		describe('options removed with v3', () => {
			it.each([
				['conversation', { folder: '555' }, '"Folder ID"'],
				['conversation', { sortField: 'score' }, '"Sort Field" option value "score"'],
				[
					'conversation',
					{ sortField: 'customerEmail' },
					'"Sort Field" option value "customerEmail"',
				],
				['customer', { mailbox: '123' }, '"Mailbox ID"'],
				['customer', { sortField: 'score' }, '"Sort Field"'],
				['customer', { sortOrder: 'desc' }, '"Sort Order"'],
			] as const)('should reject a stored %s option %j', async (resource, options, name) => {
				const error = await runGetMany(resource, options).catch((e: unknown) => e);

				expect(error).toBeInstanceOf(NodeOperationError);
				expect((error as Error).message).toContain(name);
				expect((error as Error).message).toContain('v3');
				expect(mockHelpscoutApiRequestAllItems).not.toHaveBeenCalled();
			});

			it('should accept the conversation sort fields v3 supports', async () => {
				for (const sortField of ['createdAt', 'modifiedAt', 'waitingSince', 'number']) {
					await runGetMany('conversation', { sortField });
					expect(lastCall().qs).toEqual({ sortField });
				}
			});
		});

		it("should not leak one item's query into the next item's request", async () => {
			mockExecuteFunctions.getInputData.mockReturnValue([{ json: {} }, { json: {} }]);
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce('conversation')
				.mockReturnValueOnce('getAll')
				.mockReturnValueOnce(true)
				.mockReturnValueOnce({ query: 'tag:vip' })
				.mockReturnValueOnce(true)
				.mockReturnValueOnce({ status: 'closed' });

			await helpScout.execute.call(mockExecuteFunctions);

			const [first, second] = mockHelpscoutApiRequestAllItems.mock.calls;
			expect((first[2] as { value: string }).value).toBe('/v3/conversations/search');
			expect((second[2] as { value: string }).value).toBe('/v3/conversations');
			expect(second[4]).toEqual({ status: 'closed' });
		});
	});

	describe('Thread create operation - customer validation', () => {
		it('should throw error when neither customer email nor customer ID is provided', async () => {
			const inputData: INodeExecutionData[] = [
				{
					json: {},
				},
			];

			mockExecuteFunctions.getInputData.mockReturnValue(inputData);
			mockExecuteFunctions.getNodeParameter
				.mockReturnValueOnce('thread')
				.mockReturnValueOnce('create')
				.mockReturnValueOnce('conv-no-customer')
				.mockReturnValueOnce('Test without customer')
				.mockReturnValueOnce({})
				.mockReturnValueOnce({})
				.mockReturnValueOnce('note');

			mockExecuteFunctions.getNode.mockReturnValue({
				name: 'HelpScout',
				type: 'n8n-nodes-base.helpScout',
				typeVersion: 1,
				id: 'test-node-id',
			} as any);

			mockExecuteFunctions.continueOnFail.mockReturnValue(false);

			await expect(helpScout.execute.call(mockExecuteFunctions)).rejects.toThrow(
				'Either customer email or customer ID must be set',
			);
		});
	});
});

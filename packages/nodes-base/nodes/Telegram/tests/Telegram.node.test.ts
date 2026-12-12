import { mockDeep } from 'vitest-mock-extended';
import type {
	IDataObject,
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	NodeExecutionWithMetadata,
} from 'n8n-workflow';

import { getNodeParameters } from 'n8n-workflow';

import * as GenericFunctions from '../GenericFunctions';
import { Telegram } from '../Telegram.node';
import type { MockInstance } from 'vitest';

describe('Telegram node', () => {
	const executeFunctionsMock = mockDeep<IExecuteFunctions>();
	let apiRequestSpy: MockInstance;
	const node = new Telegram();

	const legacyBinaryAccessHelper = (index: number, propertyName: string | any) => {
		const items = executeFunctionsMock.getInputData();
		return items[index].binary![propertyName as string];
	};

	beforeEach(() => {
		vi.resetAllMocks();
		apiRequestSpy = vi.spyOn(GenericFunctions, 'apiRequest');
		executeFunctionsMock.getCredentials.mockResolvedValue({
			baseUrl: 'https://api.telegram.org',
			accessToken: 'test-token',
		});
		executeFunctionsMock.getNode.mockReturnValue({
			typeVersion: 1.2,
		} as INode);
		executeFunctionsMock.getInputData.mockReturnValue([{ json: {} }]);
		executeFunctionsMock.helpers.returnJsonArray.mockImplementation(
			(input) => input as INodeExecutionData[],
		);
		executeFunctionsMock.helpers.constructExecutionMetaData.mockImplementation(
			(input) => input as NodeExecutionWithMetadata[],
		);
	});

	describe('file:get', () => {
		beforeEach(() => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'file';
					case 'operation':
						return 'get';
					case 'download':
						return true;
					case 'fileId':
						return 'file-id';
					default:
						return undefined;
				}
			});
		});

		it('should determine the mime type of the file', async () => {
			apiRequestSpy.mockResolvedValueOnce({
				result: {
					file_id: 'file-id',
					file_path: 'documents/file_1.pdf',
				},
			});
			apiRequestSpy.mockResolvedValueOnce({
				body: Buffer.from('test-file'),
			});
			executeFunctionsMock.helpers.prepareBinaryData.mockResolvedValue({
				data: 'test-file',
				mimeType: 'application/pdf',
			});

			const result = await node.execute.call(executeFunctionsMock);

			expect(result).toEqual([
				[
					{
						json: {
							result: {
								file_id: 'file-id',
								file_path: 'documents/file_1.pdf',
							},
						},
						binary: {
							data: {
								data: 'test-file',
								mimeType: 'application/pdf',
							},
						},
						pairedItem: { item: 0 },
					},
				],
			]);
			expect(executeFunctionsMock.helpers.prepareBinaryData).toHaveBeenCalledWith(
				Buffer.from('test-file'),
				'file_1.pdf',
				'application/pdf',
			);
			expect(String(apiRequestSpy.mock.calls[1][5])).toBe(
				'https://api.telegram.org/file/bottest-token/documents/file_1.pdf',
			);
		});

		it('should fallback to application/octet-stream if the mime type cannot be determined', async () => {
			apiRequestSpy.mockResolvedValueOnce({
				result: {
					file_id: 'file-id',
					file_path: 'documents/file_1.foo',
				},
			});
			apiRequestSpy.mockResolvedValueOnce({
				body: Buffer.from('test-file'),
			});
			executeFunctionsMock.helpers.prepareBinaryData.mockResolvedValue({
				data: 'test-file',
				mimeType: 'application/octet-stream',
			});

			const result = await node.execute.call(executeFunctionsMock);

			expect(result).toEqual([
				[
					{
						json: {
							result: {
								file_id: 'file-id',
								file_path: 'documents/file_1.foo',
							},
						},
						binary: {
							data: {
								data: 'test-file',
								mimeType: 'application/octet-stream',
							},
						},
						pairedItem: { item: 0 },
					},
				],
			]);
			expect(executeFunctionsMock.helpers.prepareBinaryData).toHaveBeenCalledWith(
				Buffer.from('test-file'),
				'file_1.foo',
				'application/octet-stream',
			);
		});

		it('should use the provided mime type if it is specified', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'file';
					case 'operation':
						return 'get';
					case 'download':
						return true;
					case 'fileId':
						return 'file-id';
					case 'additionalFields':
						return { mimeType: 'image/jpeg' };
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValueOnce({
				result: {
					file_id: 'file-id',
					file_path: 'documents/file_1.pdf',
				},
			});
			apiRequestSpy.mockResolvedValueOnce({
				body: Buffer.from('test-file'),
			});
			executeFunctionsMock.helpers.prepareBinaryData.mockResolvedValue({
				data: 'test-file',
				mimeType: 'image/jpeg',
			});

			const result = await node.execute.call(executeFunctionsMock);

			expect(result).toEqual([
				[
					{
						json: {
							result: {
								file_id: 'file-id',
								file_path: 'documents/file_1.pdf',
							},
						},
						binary: {
							data: {
								data: 'test-file',
								mimeType: 'image/jpeg',
							},
						},
						pairedItem: { item: 0 },
					},
				],
			]);
			expect(executeFunctionsMock.helpers.prepareBinaryData).toHaveBeenCalledWith(
				Buffer.from('test-file'),
				'file_1.pdf',
				'image/jpeg',
			);
		});
	});

	describe('assertBinaryData usage', () => {
		beforeEach(() => {
			executeFunctionsMock.getNodeParameter.mockImplementation((paramName, _) => {
				switch (paramName) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendPhoto';
					case 'binaryData':
						return true;
					case 'chatId':
						return 'chat-id';
					case 'binaryPropertyName':
						return 'data';
					case 'additionalFields.fileName':
						return '';
					case 'additionalFields':
						return {};
					default:
						return undefined;
				}
			});
		});

		it('should call assertBinaryData with correct parameters', async () => {
			executeFunctionsMock.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						data: {
							data: 'binary-data',
							mimeType: 'image/jpeg',
							fileName: 'photo.jpg',
						},
					},
				},
			]);

			executeFunctionsMock.helpers.assertBinaryData.mockReturnValue({
				data: 'binary-data',
				mimeType: 'image/jpeg',
				fileName: 'photo.jpg',
			});

			apiRequestSpy.mockResolvedValue([{ result: { message_id: 123 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(executeFunctionsMock.helpers.assertBinaryData).toHaveBeenCalledWith(0, 'data');
		});

		it('should call assertBinaryData for each item with correct index', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((paramName, index) => {
				switch (paramName) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendPhoto';
					case 'binaryData':
						return true;
					case 'chatId':
						return `chat-id-${index}`;
					case 'binaryPropertyName':
						return `data${index}`;
					case 'additionalFields.fileName':
						return '';
					case 'additionalFields':
						return {};
					default:
						return undefined;
				}
			});

			executeFunctionsMock.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						data0: {
							data: 'binary-data-0',
							mimeType: 'image/jpeg',
							fileName: 'photo0.jpg',
						},
					},
				},
				{
					json: {},
					binary: {
						data1: {
							data: 'binary-data-1',
							mimeType: 'image/png',
							fileName: 'photo1.png',
						},
					},
				},
				{
					json: {},
					binary: {
						data2: {
							data: 'binary-data-2',
							mimeType: 'image/gif',
							fileName: 'photo2.gif',
						},
					},
				},
			]);

			executeFunctionsMock.helpers.assertBinaryData.mockImplementation(legacyBinaryAccessHelper);

			apiRequestSpy.mockResolvedValue([{ result: { message_id: 123 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(executeFunctionsMock.helpers.assertBinaryData).toHaveBeenCalledTimes(3);
			expect(executeFunctionsMock.helpers.assertBinaryData).toHaveBeenNthCalledWith(1, 0, 'data0');
			expect(executeFunctionsMock.helpers.assertBinaryData).toHaveBeenNthCalledWith(2, 1, 'data1');
			expect(executeFunctionsMock.helpers.assertBinaryData).toHaveBeenNthCalledWith(3, 2, 'data2');
		});

		it('should throw error when binary data is missing', async () => {
			executeFunctionsMock.getInputData.mockReturnValue([
				{
					json: {},
					// No binary data
				},
			]);

			executeFunctionsMock.helpers.assertBinaryData.mockImplementation(() => {
				throw new Error('No binary data exists on item!');
			});

			await expect(node.execute.call(executeFunctionsMock)).rejects.toThrow(
				'No binary data exists on item!',
			);

			expect(executeFunctionsMock.helpers.assertBinaryData).toHaveBeenCalledWith(0, 'data');
		});

		it('should throw error when specified binary property does not exist', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((paramName) => {
				switch (paramName) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendPhoto';
					case 'binaryData':
						return true;
					case 'chatId':
						return 'chat-id';
					case 'binaryPropertyName':
						return 'nonExistentProperty';
					case 'additionalFields.fileName':
						return '';
					case 'additionalFields':
						return {};
					default:
						return undefined;
				}
			});

			executeFunctionsMock.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						data: {
							data: 'binary-data',
							mimeType: 'image/jpeg',
							fileName: 'photo.jpg',
						},
					},
				},
			]);

			executeFunctionsMock.helpers.assertBinaryData.mockImplementation(() => {
				throw new Error("There is no binary data property 'nonExistentProperty' on item!");
			});

			await expect(node.execute.call(executeFunctionsMock)).rejects.toThrow(
				"There is no binary data property 'nonExistentProperty' on item!",
			);

			expect(executeFunctionsMock.helpers.assertBinaryData).toHaveBeenCalledWith(
				0,
				'nonExistentProperty',
			);
		});

		it('should use fileName from assertBinaryData result when additionalFields.fileName is not provided', async () => {
			const mockBinaryData = {
				data: 'binary-data',
				mimeType: 'image/jpeg',
				fileName: 'from-binary-data.jpg',
			};

			executeFunctionsMock.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						data: mockBinaryData,
					},
				},
			]);

			executeFunctionsMock.helpers.assertBinaryData.mockReturnValue(mockBinaryData);

			apiRequestSpy.mockResolvedValue([{ result: { message_id: 123 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(executeFunctionsMock.helpers.assertBinaryData).toHaveBeenCalledWith(0, 'data');
			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendPhoto',
				{},
				{},
				expect.objectContaining({
					formData: expect.objectContaining({
						photo: expect.objectContaining({
							options: expect.objectContaining({
								filename: 'from-binary-data.jpg',
								contentType: 'image/jpeg',
							}),
						}),
					}),
				}),
			);
		});
	});

	describe('message:sendMessage', () => {
		it('should include protect_content in the payload when set to true', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendMessage';
					case 'binaryData':
						return false;
					case 'chatId':
						return '123';
					case 'text':
						return 'Hello';
					case 'additionalFields':
						return { protect_content: true };
					case 'replyMarkup':
						return 'none';
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: { message_id: 100 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendMessage',
				expect.objectContaining({
					chat_id: '123',
					protect_content: true,
				}),
				{},
			);
		});

		it('should include protect_content in the payload when set to false', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendMessage';
					case 'binaryData':
						return false;
					case 'chatId':
						return '123';
					case 'text':
						return 'Hello';
					case 'additionalFields':
						return { protect_content: false };
					case 'replyMarkup':
						return 'none';
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: { message_id: 100 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendMessage',
				expect.objectContaining({
					chat_id: '123',
					protect_content: false,
				}),
				{},
			);
		});
	});

	describe('message:sendPhoto (non-binary)', () => {
		it('should include protect_content in the payload when provided in additionalFields', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendPhoto';
					case 'binaryData':
						return false;
					case 'chatId':
						return '123';
					case 'file':
						return 'https://example.com/photo.jpg';
					case 'additionalFields':
						return { protect_content: true };
					case 'replyMarkup':
						return 'none';
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: { message_id: 100 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendPhoto',
				{
					chat_id: '123',
					photo: 'https://example.com/photo.jpg',
					protect_content: true,
				},
				{},
			);
		});
	});

	describe('message:sendPhoto with binary data', () => {
		beforeEach(() => {
			executeFunctionsMock.helpers.assertBinaryData.mockImplementation(legacyBinaryAccessHelper);

			executeFunctionsMock.getNodeParameter.mockImplementation((paramName, index) => {
				switch (paramName) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendPhoto';
					case 'binaryData':
						return true;
					case 'chatId':
						return index === 0 ? 'chat-id-0' : index === 1 ? 'chat-id-1' : 'chat-id-2';
					case 'binaryPropertyName':
						return index === 0 ? 'data0' : index === 1 ? 'data1' : 'data2';
					case 'additionalFields.fileName':
						return index === 0 ? 'photo0.jpg' : index === 1 ? 'photo1.png' : 'photo2.gif';
					case 'additionalFields':
						return {};
					default:
						return undefined;
				}
			});
		});

		it('should use correct index for binaryPropertyName parameter', async () => {
			executeFunctionsMock.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						data0: {
							data: 'binary-data-0',
							mimeType: 'image/jpeg',
							fileName: 'original0.jpg',
						},
					},
				},
				{
					json: {},
					binary: {
						data1: {
							data: 'binary-data-1',
							mimeType: 'image/png',
							fileName: 'original1.png',
						},
					},
				},
			]);

			apiRequestSpy.mockResolvedValue([{ result: { message_id: 123 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(executeFunctionsMock.getNodeParameter).toHaveBeenCalledWith('binaryPropertyName', 0);
			expect(executeFunctionsMock.getNodeParameter).toHaveBeenCalledWith('binaryPropertyName', 1);
			expect(executeFunctionsMock.getNodeParameter).not.toHaveBeenCalledWith(
				'binaryPropertyName',
				0,
				expect.anything(),
			);
			expect(executeFunctionsMock.getNodeParameter).not.toHaveBeenCalledWith(
				'binaryPropertyName',
				1,
				expect.anything(),
			);
		});

		it('should use correct index for additionalFields.fileName parameter', async () => {
			executeFunctionsMock.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						data0: {
							data: 'binary-data-0',
							mimeType: 'image/jpeg',
						},
					},
				},
				{
					json: {},
					binary: {
						data1: {
							data: 'binary-data-1',
							mimeType: 'image/png',
						},
					},
				},
			]);

			apiRequestSpy.mockResolvedValue([{ result: { message_id: 123 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(executeFunctionsMock.getNodeParameter).toHaveBeenCalledWith(
				'additionalFields.fileName',
				0,
				'',
			);
			expect(executeFunctionsMock.getNodeParameter).toHaveBeenCalledWith(
				'additionalFields.fileName',
				1,
				'',
			);
		});

		it('should use correct binary data for each item based on binaryPropertyName index', async () => {
			executeFunctionsMock.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						data0: {
							data: 'binary-data-0',
							mimeType: 'image/jpeg',
							fileName: 'original0.jpg',
						},
						wrongData: {
							data: 'wrong-binary-data',
							mimeType: 'image/gif',
						},
					},
				},
				{
					json: {},
					binary: {
						data1: {
							data: 'binary-data-1',
							mimeType: 'image/png',
							fileName: 'original1.png',
						},
						wrongData: {
							data: 'wrong-binary-data',
							mimeType: 'image/gif',
						},
					},
				},
			]);

			apiRequestSpy.mockResolvedValue([{ result: { message_id: 123 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledTimes(2);

			expect(apiRequestSpy).toHaveBeenNthCalledWith(
				1,
				'POST',
				'sendPhoto',
				{},
				{},
				expect.objectContaining({
					formData: expect.objectContaining({
						chat_id: 'chat-id-0',
						photo: expect.objectContaining({
							value: expect.any(Buffer),
							options: expect.objectContaining({
								filename: 'photo0.jpg',
								contentType: 'image/jpeg',
							}),
						}),
					}),
				}),
			);

			expect(apiRequestSpy).toHaveBeenNthCalledWith(
				2,
				'POST',
				'sendPhoto',
				{},
				{},
				expect.objectContaining({
					formData: expect.objectContaining({
						chat_id: 'chat-id-1',
						photo: expect.objectContaining({
							value: expect.any(Buffer),
							options: expect.objectContaining({
								filename: 'photo1.png',
								contentType: 'image/png',
							}),
						}),
					}),
				}),
			);
		});

		it('should fallback to binary fileName when additionalFields.fileName is empty', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((paramName, index) => {
				switch (paramName) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendPhoto';
					case 'binaryData':
						return true;
					case 'chatId':
						return index === 0 ? 'chat-id-0' : 'chat-id-1';
					case 'binaryPropertyName':
						return index === 0 ? 'data0' : 'data1';
					case 'additionalFields.fileName':
						return index === 0 ? '' : 'custom-name.jpg';
					case 'additionalFields':
						return {};
					default:
						return undefined;
				}
			});

			executeFunctionsMock.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						data0: {
							data: 'binary-data-0',
							mimeType: 'image/jpeg',
							fileName: 'fallback-name.jpg',
						},
					},
				},
				{
					json: {},
					binary: {
						data1: {
							data: 'binary-data-1',
							mimeType: 'image/png',
							fileName: 'original-name.png',
						},
					},
				},
			]);

			apiRequestSpy.mockResolvedValue([{ result: { message_id: 123 } }]);

			await node.execute.call(executeFunctionsMock);

			const expectFileName = (index: number, filename: string) => {
				expect(apiRequestSpy).toHaveBeenNthCalledWith(
					index,
					'POST',
					'sendPhoto',
					{},
					{},
					{
						formData: expect.objectContaining({
							photo: expect.objectContaining({
								options: expect.objectContaining({
									filename,
								}),
							}),
						}),
					},
				);
			};

			expectFileName(1, 'fallback-name.jpg');
			expectFileName(2, 'custom-name.jpg');
		});

		it('should process different chat IDs for multiple items correctly', async () => {
			executeFunctionsMock.getInputData.mockReturnValue([
				{
					json: {},
					binary: {
						data0: {
							data: 'binary-data-0',
							mimeType: 'image/jpeg',
							fileName: 'photo0.jpg',
						},
					},
				},
				{
					json: {},
					binary: {
						data1: {
							data: 'binary-data-1',
							mimeType: 'image/png',
							fileName: 'photo1.png',
						},
					},
				},
				{
					json: {},
					binary: {
						data2: {
							data: 'binary-data-2',
							mimeType: 'image/gif',
							fileName: 'photo2.gif',
						},
					},
				},
			]);

			apiRequestSpy.mockResolvedValue([{ result: { message_id: 123 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(executeFunctionsMock.getNodeParameter).toHaveBeenCalledWith('chatId', 0);
			expect(executeFunctionsMock.getNodeParameter).toHaveBeenCalledWith('chatId', 1);
			expect(executeFunctionsMock.getNodeParameter).toHaveBeenCalledWith('chatId', 2);

			expect(apiRequestSpy).toHaveBeenCalledTimes(3);

			const expectChatId = (n: number, chatId: string) => {
				expect(apiRequestSpy).toHaveBeenNthCalledWith(
					n,
					'POST',
					'sendPhoto',
					{},
					{},
					{
						formData: expect.objectContaining({
							chat_id: chatId,
						}),
					},
				);
			};

			expectChatId(1, 'chat-id-0');
			expectChatId(2, 'chat-id-1');
			expectChatId(3, 'chat-id-2');
		});
	});

	describe('message:sendMessageDraft', () => {
		it('should send the draft with chat_id, draft_id, text and additional fields', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendMessageDraft';
					case 'binaryData':
						return false;
					case 'chatId':
						return '123456789';
					case 'draftId':
						return 42;
					case 'text':
						return 'Generating an answer';
					case 'additionalFields':
						return { parse_mode: 'HTML', message_thread_id: 7 };
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: true }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendMessageDraft',
				{
					chat_id: '123456789',
					draft_id: 42,
					text: 'Generating an answer',
					parse_mode: 'HTML',
					message_thread_id: 7,
				},
				{},
			);
		});

		it('should allow an empty text in the draft', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendMessageDraft';
					case 'binaryData':
						return false;
					case 'chatId':
						return '123456789';
					case 'draftId':
						return 1;
					case 'text':
						return '';
					case 'additionalFields':
						return {};
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: true }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendMessageDraft',
				{ chat_id: '123456789', draft_id: 1, text: '' },
				{},
			);
		});

		it('should throw when the draft ID is zero', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendMessageDraft';
					case 'binaryData':
						return false;
					case 'chatId':
						return '123456789';
					case 'draftId':
						return 0;
					case 'text':
						return 'hello';
					case 'additionalFields':
						return {};
					default:
						return undefined;
				}
			});
			executeFunctionsMock.continueOnFail.mockReturnValue(false);

			await expect(node.execute.call(executeFunctionsMock)).rejects.toThrow(
				'Draft ID must be non-zero',
			);
			expect(apiRequestSpy).not.toHaveBeenCalled();
		});
	});

	describe('message:sendRichMessage', () => {
		it('should wrap markdown content in rich_message and merge send options', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendRichMessage';
					case 'binaryData':
						return false;
					case 'chatId':
						return '@channel';
					case 'richFormat':
						return 'markdown';
					case 'richMessageText':
						return '# Title\n\nBody';
					case 'additionalFields':
						return { is_rtl: true, disable_notification: true, message_thread_id: 5 };
					case 'replyMarkup':
						return 'none';
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: { message_id: 99 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendRichMessage',
				{
					chat_id: '@channel',
					rich_message: { markdown: '# Title\n\nBody', is_rtl: true },
					disable_notification: true,
					message_thread_id: 5,
				},
				{},
			);
		});

		it('should use the html field when the format is HTML', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendRichMessage';
					case 'binaryData':
						return false;
					case 'chatId':
						return '123';
					case 'richFormat':
						return 'html';
					case 'richMessageText':
						return '<b>Hello</b>';
					case 'additionalFields':
						return { skip_entity_detection: true };
					case 'replyMarkup':
						return 'none';
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: { message_id: 100 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendRichMessage',
				{
					chat_id: '123',
					rich_message: { html: '<b>Hello</b>', skip_entity_detection: true },
				},
				{},
			);
		});

		it('should materialize single line breaks as <br> when Preserve Line Breaks is on', async () => {
			// https://github.com/n8n-io/n8n/issues/37361
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendRichMessage';
					case 'binaryData':
						return false;
					case 'chatId':
						return '@channel';
					case 'richFormat':
						return 'markdown';
					case 'richMessageText':
						return 'string1\nstring2\n\nstring3';
					case 'additionalFields':
						return { preserveLineBreaks: true };
					case 'replyMarkup':
						return 'none';
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: { message_id: 101 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendRichMessage',
				{
					chat_id: '@channel',
					rich_message: { markdown: 'string1<br>\nstring2\n\nstring3' },
				},
				{},
			);
		});

		it('should materialize line breaks in HTML when Preserve Line Breaks is on', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendRichMessage';
					case 'binaryData':
						return false;
					case 'chatId':
						return '@channel';
					case 'richFormat':
						return 'html';
					case 'richMessageText':
						return 'string1\nstring2\n\nstring3';
					case 'additionalFields':
						return { preserveLineBreaks: true };
					case 'replyMarkup':
						return 'none';
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: { message_id: 101 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendRichMessage',
				{
					chat_id: '@channel',
					rich_message: { html: 'string1<br>\nstring2<br><br>\n\nstring3' },
				},
				{},
			);
		});

		it('should send the rich message text unchanged when Preserve Line Breaks is off', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendRichMessage';
					case 'binaryData':
						return false;
					case 'chatId':
						return '@channel';
					case 'richFormat':
						return 'markdown';
					case 'richMessageText':
						return 'string1\nstring2';
					case 'additionalFields':
						return {};
					case 'replyMarkup':
						return 'none';
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: { message_id: 101 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendRichMessage',
				{ chat_id: '@channel', rich_message: { markdown: 'string1\nstring2' } },
				{},
			);
		});

		it('should attach reply_markup with an inline keyboard', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendRichMessage';
					case 'binaryData':
						return false;
					case 'chatId':
						return '123';
					case 'richFormat':
						return 'html';
					case 'richMessageText':
						return '<b>Hi</b>';
					case 'additionalFields':
						return {};
					case 'replyMarkup':
						return 'inlineKeyboard';
					case 'inlineKeyboard':
						return {
							rows: [
								{
									row: {
										buttons: [{ text: 'Open', additionalFields: { url: 'https://n8n.io' } }],
									},
								},
							],
						};
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: { message_id: 5 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendRichMessage',
				{
					chat_id: '123',
					rich_message: { html: '<b>Hi</b>' },
					reply_markup: {
						inline_keyboard: [[{ text: 'Open', url: 'https://n8n.io' }]],
					},
				},
				{},
			);
		});

		it('should include protect_content in the payload when provided in additionalFields', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendRichMessage';
					case 'binaryData':
						return false;
					case 'chatId':
						return '123';
					case 'richFormat':
						return 'html';
					case 'richMessageText':
						return '<b>Hi</b>';
					case 'additionalFields':
						return { protect_content: true };
					case 'replyMarkup':
						return 'none';
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: { message_id: 100 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendRichMessage',
				{
					chat_id: '123',
					rich_message: { html: '<b>Hi</b>' },
					protect_content: true,
				},
				{},
			);
		});
	});

	describe('message:editMessageText', () => {
		it('should work correctly even when protect_content is set in additionalFields', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'editMessageText';
					case 'binaryData':
						return false;
					case 'chatId':
						return '123';
					case 'messageId':
						return '456';
					case 'text':
						return 'Updated text';
					case 'additionalFields':
						return { protect_content: true };
					case 'replyMarkup':
						return 'none';
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: { message_id: 456 } }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'editMessageText',
				expect.objectContaining({
					chat_id: '123',
					message_id: '456',
					text: 'Updated text',
				}),
				{},
			);
		});
	});

	describe('message:sendRichMessageDraft', () => {
		it('should stream the rich message with chat_id and draft_id', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((p) => {
				switch (p) {
					case 'resource':
						return 'message';
					case 'operation':
						return 'sendRichMessageDraft';
					case 'binaryData':
						return false;
					case 'chatId':
						return '123456789';
					case 'draftId':
						return 7;
					case 'richFormat':
						return 'markdown';
					case 'richMessageText':
						return '## Streaming';
					case 'additionalFields':
						return {};
					default:
						return undefined;
				}
			});
			apiRequestSpy.mockResolvedValue([{ ok: true, result: true }]);

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'sendRichMessageDraft',
				{
					chat_id: '123456789',
					draft_id: 7,
					rich_message: { markdown: '## Streaming' },
				},
				{},
			);
		});
	});

	describe('message:editMessageText', () => {
		const inlineEdit = {
			resource: 'message',
			operation: 'editMessageText',
			messageType: 'inlineMessage',
			inlineMessageId: 'inline-id',
			replyMarkup: 'none',
		};

		beforeEach(() => {
			executeFunctionsMock.helpers.returnJsonArray.mockImplementation((data) =>
				(Array.isArray(data) ? data : [data]).map((json) => ({ json })),
			);
		});

		it.each(['sendRichMessage', 'sendRichMessageDraft'])(
			'uses the default HTML format when switching from a JSON edit to %s',
			(operation) => {
				const { description } = node;
				const saved = getNodeParameters(
					description.properties,
					{ ...inlineEdit, editContentFormat: 'json' },
					false,
					false,
					null,
					description,
				);
				const parameters = getNodeParameters(
					description.properties,
					{ ...saved, operation },
					true,
					false,
					null,
					description,
				);
				expect(parameters).toMatchObject({
					richFormat: 'html',
					richMessageText: '',
					additionalFields: {},
				});
				expect(parameters).not.toHaveProperty('editContentFormat');
			},
		);

		it.each([
			{
				name: 'Markdown with line breaks',
				parameters: {
					editContentFormat: 'markdown',
					richMessageText: 'First\nSecond',
					additionalFields: { preserveLineBreaks: true, skip_entity_detection: false },
				},
				expected: { markdown: 'First<br>\nSecond', skip_entity_detection: false },
			},
			{
				name: 'native blocks',
				parameters: {
					editContentFormat: 'json',
					richMessageJson: { blocks: [{ type: 'divider' }, { type: 'footer', text: 'Updated' }] },
				},
				expected: { blocks: [{ type: 'divider' }, { type: 'footer', text: 'Updated' }] },
			},
			{
				name: 'HTML with referenced media',
				parameters: {
					editContentFormat: 'json',
					richMessageJson: {
						html: '<img src="tg://photo?id=cover"/>',
						media: [{ id: 'cover', media: { type: 'photo', media: 'file-id' } }],
						is_rtl: true,
					},
				},
				expected: {
					html: '<img src="tg://photo?id=cover"/>',
					media: [{ id: 'cover', media: { type: 'photo', media: 'file-id' } }],
					is_rtl: true,
				},
			},
		])('edits inline content using $name', async ({ parameters, expected }) => {
			const values: IDataObject = { ...inlineEdit, ...parameters };
			executeFunctionsMock.getNodeParameter.mockImplementation((key) => values[key]);
			apiRequestSpy.mockResolvedValue({ ok: true, result: true });

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'editMessageText',
				{ inline_message_id: 'inline-id', rich_message: expected },
				{},
			);
		});

		it('keeps regular text and parse mode for edits saved without a content format', async () => {
			const values: IDataObject = {
				...inlineEdit,
				text: '<b>Updated</b>',
				additionalFields: { parse_mode: 'HTML', disable_web_page_preview: true },
			};
			executeFunctionsMock.getNodeParameter.mockImplementation((key) => values[key]);
			apiRequestSpy.mockResolvedValue({ ok: true, result: true });

			await node.execute.call(executeFunctionsMock);

			expect(apiRequestSpy).toHaveBeenCalledWith(
				'POST',
				'editMessageText',
				{
					inline_message_id: 'inline-id',
					text: '<b>Updated</b>',
					parse_mode: 'HTML',
					disable_web_page_preview: true,
				},
				{},
			);
		});

		it('rejects competing content fields in a rich message object', async () => {
			const values: IDataObject = {
				...inlineEdit,
				editContentFormat: 'json',
				richMessageJson: { html: '<b>Hello</b>', markdown: '**Hello**' },
			};
			executeFunctionsMock.getNodeParameter.mockImplementation((key) => values[key]);

			await expect(node.execute.call(executeFunctionsMock)).rejects.toThrow('Set exactly one');
			expect(apiRequestSpy).not.toHaveBeenCalled();
		});

		it.each([
			{ html: null },
			{ markdown: 42 },
			{ blocks: 'not-an-array' },
			{ blocks: [null] },
			{ blocks: [{ type: 'divider' }, 'invalid'] },
			{ blocks: [[]] },
		])('rejects a rich message with an invalid content type: %j', async (richMessageJson) => {
			const values: IDataObject = { ...inlineEdit, editContentFormat: 'json', richMessageJson };
			executeFunctionsMock.getNodeParameter.mockImplementation((key) => values[key]);

			await expect(node.execute.call(executeFunctionsMock)).rejects.toThrow(
				'Use a string for html or markdown, or an array of objects for blocks',
			);
			expect(apiRequestSpy).not.toHaveBeenCalled();
		});
	});
});

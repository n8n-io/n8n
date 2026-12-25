import type { DeepMockProxy } from 'vitest-mock-extended';
import { mockDeep } from 'vitest-mock-extended';
import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	INodePropertyCollection,
} from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';

import * as GenericFunctions from '../GenericFunctions';
import { Jira } from '../Jira.node';
import type { Mock } from 'vitest';

vi.mock('../GenericFunctions', () => ({
	jiraSoftwareCloudApiRequest: vi.fn().mockResolvedValue({ issues: [] }),
	jiraSoftwareCloudApiRequestAllItems: vi.fn().mockResolvedValue([]),
}));

const jiraSoftwareCloudApiRequestMock = GenericFunctions.jiraSoftwareCloudApiRequest as Mock;
const jiraSoftwareCloudApiRequestAllItems =
	GenericFunctions.jiraSoftwareCloudApiRequestAllItems as Mock;

describe('Jira Node', () => {
	let jiraNode: Jira;
	let executeFunctionsMock: DeepMockProxy<IExecuteFunctions>;

	beforeEach(() => {
		vi.clearAllMocks();
		jiraNode = new Jira();
		executeFunctionsMock = mockDeep<IExecuteFunctions>();
		executeFunctionsMock.getInputData.mockReturnValue([{ json: {} }]);
		executeFunctionsMock.helpers.returnJsonArray.mockReturnValue([]);
		executeFunctionsMock.helpers.constructExecutionMetaData.mockReturnValue([]);
	});

	describe('description', () => {
		it('should show the Site selector only for the service account version', () => {
			const site = jiraNode.description.properties.find((property) => property.name === 'site');

			expect(site?.type).toBe('resourceLocator');
			expect(site?.displayOptions).toEqual({ show: { jiraVersion: ['cloudServiceAccount'] } });
			expect(site?.modes?.map((mode) => mode.name)).toEqual(['list', 'url']);
			expect(site?.modes?.[0].typeOptions?.searchListMethod).toBe('getSites');
		});

		it('should reload site-scoped pickers when the Site changes', () => {
			const collectPickers = (properties: INodeProperties[]): INodeProperties[] =>
				properties.flatMap((property) => {
					const nested = [
						...((property.options ?? []) as INodeProperties[]),
						...((property.options ?? []) as INodePropertyCollection[]).flatMap(
							(option) => option.values ?? [],
						),
					];
					const isPicker =
						property.type === 'resourceLocator' ||
						property.typeOptions?.loadOptionsMethod !== undefined;
					return [...(isPicker ? [property] : []), ...collectPickers(nested)];
				});

			const pickers = collectPickers(jiraNode.description.properties).filter(
				(property) => property.name !== 'site',
			);

			expect(pickers.length).toBeGreaterThan(10);
			for (const picker of pickers) {
				expect(picker.typeOptions?.loadOptionsDependsOn).toContain('site.value');
			}
		});
	});

	describe('issue getAll', () => {
		it('should set default fields to "*navigable" when not provided', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
				switch (parameterName) {
					case 'resource':
						return 'issue';
					case 'operation':
						return 'getAll';
					case 'jiraVersion':
						return 'cloud';
					case 'returnAll':
						return false;
					case 'limit':
						return 10;
					case 'options':
						return { fields: undefined };
					default:
						return null;
				}
			});

			await jiraNode.execute.call(executeFunctionsMock);

			expect(jiraSoftwareCloudApiRequestMock).toHaveBeenCalledWith(
				requestPath`/api/2/search/jql`,
				'POST',
				expect.objectContaining({
					fields: ['*navigable'],
				}),
			);
		});

		it('should set default JQL filter to "created >= 1970-01-01" when not provided', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
				switch (parameterName) {
					case 'resource':
						return 'issue';
					case 'operation':
						return 'getAll';
					case 'jiraVersion':
						return 'cloud';
					case 'returnAll':
						return false;
					case 'limit':
						return 10;
					case 'options':
						return { jql: undefined };
					default:
						return null;
				}
			});

			await jiraNode.execute.call(executeFunctionsMock);

			expect(jiraSoftwareCloudApiRequestMock).toHaveBeenCalledWith(
				requestPath`/api/2/search/jql`,
				'POST',
				expect.objectContaining({
					jql: 'created >= "1970-01-01"',
				}),
			);
		});

		it('should use custom fields when provided', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
				switch (parameterName) {
					case 'resource':
						return 'issue';
					case 'operation':
						return 'getAll';
					case 'jiraVersion':
						return 'cloud';
					case 'returnAll':
						return false;
					case 'limit':
						return 10;
					case 'options':
						return { fields: 'summary,description' };
					default:
						return null;
				}
			});

			await jiraNode.execute.call(executeFunctionsMock);

			expect(jiraSoftwareCloudApiRequestMock).toHaveBeenCalledWith(
				requestPath`/api/2/search/jql`,
				'POST',
				expect.objectContaining({
					fields: ['summary', 'description'],
				}),
			);
		});

		it('should send expand as a comma-separated string on Jira Cloud', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
				switch (parameterName) {
					case 'resource':
						return 'issue';
					case 'operation':
						return 'getAll';
					case 'jiraVersion':
						return 'cloud';
					case 'returnAll':
						return false;
					case 'limit':
						return 10;
					case 'options':
						return { expand: ['changelog', 'names'] };
					default:
						return null;
				}
			});

			await jiraNode.execute.call(executeFunctionsMock);

			expect(jiraSoftwareCloudApiRequestMock).toHaveBeenCalledWith(
				requestPath`/api/2/search/jql`,
				'POST',
				expect.objectContaining({
					expand: 'changelog,names',
				}),
			);
		});

		it('should send expand as an array on Jira Server', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
				switch (parameterName) {
					case 'resource':
						return 'issue';
					case 'operation':
						return 'getAll';
					case 'jiraVersion':
						return 'server';
					case 'returnAll':
						return false;
					case 'limit':
						return 10;
					case 'options':
						return { expand: ['changelog', 'names'] };
					default:
						return null;
				}
			});

			await jiraNode.execute.call(executeFunctionsMock);

			expect(jiraSoftwareCloudApiRequestMock).toHaveBeenCalledWith(
				requestPath`/api/2/search`,
				'POST',
				expect.objectContaining({
					expand: ['changelog', 'names'],
				}),
			);
		});

		it('should use custom JQL filter when provided', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
				switch (parameterName) {
					case 'resource':
						return 'issue';
					case 'operation':
						return 'getAll';
					case 'jiraVersion':
						return 'cloud';
					case 'returnAll':
						return false;
					case 'limit':
						return 10;
					case 'options':
						return { jql: 'project = TEST' };
					default:
						return null;
				}
			});

			await jiraNode.execute.call(executeFunctionsMock);

			expect(jiraSoftwareCloudApiRequestMock).toHaveBeenCalledWith(
				requestPath`/api/2/search/jql`,
				'POST',
				expect.objectContaining({
					jql: 'project = TEST',
				}),
			);
		});

		it('should call new endpoint for the cloud version with return all = true', async () => {
			executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
				switch (parameterName) {
					case 'resource':
						return 'issue';
					case 'operation':
						return 'getAll';
					case 'jiraVersion':
						return 'cloud';
					case 'returnAll':
						return true;
					case 'options':
						return {};
					default:
						return null;
				}
			});

			await jiraNode.execute.call(executeFunctionsMock);

			expect(jiraSoftwareCloudApiRequestAllItems).toHaveBeenCalledWith(
				'issues',
				requestPath`/api/2/search/jql`,
				'POST',
				expect.anything(),
				{},
				'token',
			);
		});

		it.each([['server'], ['serverPat']])(
			'should call old endpoint for the self-hosted version with return all = false',
			async (jiraVersion: string) => {
				executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
					switch (parameterName) {
						case 'resource':
							return 'issue';
						case 'operation':
							return 'getAll';
						case 'jiraVersion':
							return jiraVersion;
						case 'returnAll':
							return false;
						case 'limit':
							return 10;
						case 'options':
							return {};
						default:
							return null;
					}
				});

				await jiraNode.execute.call(executeFunctionsMock);

				expect(jiraSoftwareCloudApiRequestMock).toHaveBeenCalledWith(
					requestPath`/api/2/search`,
					'POST',
					expect.anything(),
				);
			},
		);

		it.each([['server'], ['serverPat']])(
			'should call old endpoint for the self-hosted version with return all = true',
			async (jiraVersion: string) => {
				executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
					switch (parameterName) {
						case 'resource':
							return 'issue';
						case 'operation':
							return 'getAll';
						case 'jiraVersion':
							return jiraVersion;
						case 'returnAll':
							return true;
						case 'options':
							return {};
						default:
							return null;
					}
				});

				await jiraNode.execute.call(executeFunctionsMock);

				expect(jiraSoftwareCloudApiRequestAllItems).toHaveBeenCalledWith(
					'issues',
					requestPath`/api/2/search`,
					'POST',
					expect.anything(),
				);
			},
		);
	});

	describe('issue getAll on cloud-gateway auth versions', () => {
		it.each(['cloudOAuth2', 'cloudServiceAccount'])(
			'should use cloud JQL endpoint when jiraVersion is "%s"',
			async (jiraVersion) => {
				executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
					switch (parameterName) {
						case 'resource':
							return 'issue';
						case 'operation':
							return 'getAll';
						case 'jiraVersion':
							return jiraVersion;
						case 'returnAll':
							return false;
						case 'limit':
							return 10;
						case 'options':
							return { fields: undefined };
						default:
							return null;
					}
				});

				await jiraNode.execute.call(executeFunctionsMock);

				expect(jiraSoftwareCloudApiRequestMock).toHaveBeenCalledWith(
					requestPath`/api/2/search/jql`,
					'POST',
					expect.objectContaining({
						fields: ['*navigable'],
					}),
				);
			},
		);
	});

	describe('issueAttachment download', () => {
		const attachmentMeta = {
			id: '10001',
			filename: 'file.txt',
			mimeType: 'text/plain',
			content: 'https://example.atlassian.net/rest/api/3/attachment/content/10001',
		};
		const downloadOptions = {
			json: false,
			encoding: null,
			useStream: true,
			sendCredentialsOnCrossOriginRedirect: false,
		};

		const mockParameters = (operation: 'get' | 'getAll') => {
			executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
				switch (parameterName) {
					case 'resource':
						return 'issueAttachment';
					case 'operation':
						return operation;
					case 'jiraVersion':
						return 'cloudServiceAccount';
					case 'attachmentId':
						return attachmentMeta.id;
					case 'issueKey':
						return 'KEY-1';
					case 'returnAll':
						return true;
					case 'download':
						return true;
					case 'binaryProperty':
						return 'data';
					default:
						return null;
				}
			});
		};

		beforeEach(() => {
			executeFunctionsMock.helpers.returnJsonArray.mockImplementation(
				(data: IDataObject | IDataObject[]) =>
					(Array.isArray(data) ? data : [data]).map((item) =>
						'json' in item ? item : { json: item },
					) as INodeExecutionData[],
			);
			executeFunctionsMock.helpers.constructExecutionMetaData.mockImplementation(
				(items) =>
					items as ReturnType<typeof executeFunctionsMock.helpers.constructExecutionMetaData>,
			);
			executeFunctionsMock.helpers.prepareBinaryData.mockResolvedValue({
				data: '',
				mimeType: 'text/plain',
			});
		});

		it('should download a single attachment without forwarding credentials across origins', async () => {
			mockParameters('get');
			jiraSoftwareCloudApiRequestMock
				.mockResolvedValueOnce(attachmentMeta)
				.mockResolvedValueOnce(Buffer.from('content'));

			await jiraNode.execute.call(executeFunctionsMock);

			expect(jiraSoftwareCloudApiRequestMock).toHaveBeenNthCalledWith(
				2,
				requestPath``,
				'GET',
				{},
				{},
				attachmentMeta.content,
				downloadOptions,
			);
		});

		it('should download all attachments without forwarding credentials across origins', async () => {
			mockParameters('getAll');
			jiraSoftwareCloudApiRequestMock
				.mockResolvedValueOnce({ fields: { attachment: [attachmentMeta] } })
				.mockResolvedValueOnce(Buffer.from('content'));

			await jiraNode.execute.call(executeFunctionsMock);

			expect(jiraSoftwareCloudApiRequestMock).toHaveBeenNthCalledWith(
				2,
				requestPath``,
				'GET',
				{},
				{},
				attachmentMeta.content,
				downloadOptions,
			);
		});

		describe('with several input items', () => {
			const attachments = ['1', '2', '3'].map((id) => ({
				id,
				filename: `${id}.txt`,
				mimeType: 'text/plain',
				content: `https://example.atlassian.net/rest/api/3/attachment/content/${id}`,
			}));

			const mockItems = (operation: 'get' | 'getAll', perItem: IDataObject[]) => {
				executeFunctionsMock.getInputData.mockReturnValue(perItem.map(() => ({ json: {} })));
				executeFunctionsMock.getNodeParameter.mockImplementation(((name: string, i: number) => {
					if (name === 'resource') return 'issueAttachment';
					if (name === 'operation') return operation;
					if (name === 'jiraVersion') return 'cloud';
					if (name === 'returnAll') return true;
					return perItem[i][name];
				}) as IExecuteFunctions['getNodeParameter']);
			};

			const binaryFields = (rows: INodeExecutionData[]) =>
				rows.map((row) => Object.keys(row.binary ?? {}));

			it('should put each file in the field set for its own item', async () => {
				mockItems('get', [
					{ attachmentId: '1', download: true, binaryProperty: 'invoice' },
					{ attachmentId: '2', download: false },
					{ attachmentId: '3', download: true, binaryProperty: 'receipt' },
				]);
				jiraSoftwareCloudApiRequestMock
					.mockResolvedValueOnce(attachments[0])
					.mockResolvedValueOnce(attachments[1])
					.mockResolvedValueOnce(attachments[2])
					.mockResolvedValue(Buffer.from('content'));

				const [rows] = await jiraNode.execute.call(executeFunctionsMock);

				expect(binaryFields(rows)).toEqual([['invoice'], [], ['receipt']]);
				expect(jiraSoftwareCloudApiRequestMock).toHaveBeenCalledTimes(5);
			});

			it('should use the settings of the issue an attachment belongs to', async () => {
				mockItems('getAll', [
					{ issueKey: 'KEY-1', download: true, binaryProperty: 'invoice' },
					{ issueKey: 'KEY-2', download: true, binaryProperty: 'receipt' },
				]);
				jiraSoftwareCloudApiRequestMock
					.mockResolvedValueOnce({ fields: { attachment: attachments.slice(0, 2) } })
					.mockResolvedValueOnce({ fields: { attachment: attachments.slice(2) } })
					.mockResolvedValue(Buffer.from('content'));

				const [rows] = await jiraNode.execute.call(executeFunctionsMock);

				expect(binaryFields(rows)).toEqual([['invoice'], ['invoice'], ['receipt']]);
			});

			it('should keep the settings aligned after an item that fails', async () => {
				executeFunctionsMock.continueOnFail.mockReturnValue(true);
				mockItems('getAll', [
					{ issueKey: 'KEY-1', download: true, binaryProperty: 'invoice' },
					{ issueKey: 'KEY-2', download: true, binaryProperty: 'receipt' },
				]);
				jiraSoftwareCloudApiRequestMock
					.mockRejectedValueOnce(new Error('Issue does not exist'))
					.mockResolvedValueOnce({ fields: { attachment: attachments.slice(0, 2) } })
					.mockResolvedValue(Buffer.from('content'));

				const [rows] = await jiraNode.execute.call(executeFunctionsMock);

				expect(rows[0]).toEqual({ json: { error: 'Issue does not exist' } });
				expect(binaryFields(rows)).toEqual([[], ['receipt'], ['receipt']]);
			});
		});
	});

	describe('continueOnFail', () => {
		it('should return error item when API request fails and continueOnFail is true', async () => {
			const errorMessage = 'Issue does not exist';
			jiraSoftwareCloudApiRequestMock.mockRejectedValueOnce(new Error(errorMessage));
			executeFunctionsMock.continueOnFail.mockReturnValue(true);
			executeFunctionsMock.helpers.returnJsonArray.mockImplementation(
				(data: IDataObject | IDataObject[]) =>
					[{ json: data as IDataObject }] as INodeExecutionData[],
			);
			executeFunctionsMock.helpers.constructExecutionMetaData.mockImplementation(
				(items) =>
					items as unknown as ReturnType<
						typeof executeFunctionsMock.helpers.constructExecutionMetaData
					>,
			);

			executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
				switch (parameterName) {
					case 'resource':
						return 'issue';
					case 'operation':
						return 'get';
					case 'jiraVersion':
						return 'cloud';
					case 'issueKey':
						return 'TEST-123';
					case 'simplifyOutput':
						return false;
					case 'additionalFields':
						return {};
					default:
						return null;
				}
			});

			const result = await jiraNode.execute.call(executeFunctionsMock);

			expect(result).toEqual([[{ json: { error: errorMessage } }]]);
		});

		it('should throw when API request fails and continueOnFail is false', async () => {
			const error = new Error('Issue does not exist');
			jiraSoftwareCloudApiRequestMock.mockRejectedValueOnce(error);
			executeFunctionsMock.continueOnFail.mockReturnValue(false);

			executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
				switch (parameterName) {
					case 'resource':
						return 'issue';
					case 'operation':
						return 'get';
					case 'jiraVersion':
						return 'cloud';
					case 'issueKey':
						return 'TEST-123';
					case 'simplifyOutput':
						return false;
					case 'additionalFields':
						return {};
					default:
						return null;
				}
			});

			await expect(jiraNode.execute.call(executeFunctionsMock)).rejects.toThrow(
				'Issue does not exist',
			);
		});

		it('should return error item with preserved paired-item metadata when attachment download fails', async () => {
			const attachmentMeta = {
				id: '10001',
				filename: 'file.txt',
				mimeType: 'text/plain',
				content: 'https://jira.example.com/attachments/10001',
			};
			jiraSoftwareCloudApiRequestMock
				.mockResolvedValueOnce(attachmentMeta)
				.mockRejectedValueOnce(new Error('Download failed'));

			executeFunctionsMock.continueOnFail.mockReturnValue(true);
			executeFunctionsMock.helpers.returnJsonArray.mockImplementation(
				(data: IDataObject | IDataObject[]) =>
					[{ json: data as IDataObject }] as INodeExecutionData[],
			);
			executeFunctionsMock.helpers.constructExecutionMetaData.mockImplementation(
				(items, { itemData }) =>
					items.map((item) => ({
						...item,
						pairedItem: itemData,
					})) as unknown as ReturnType<
						typeof executeFunctionsMock.helpers.constructExecutionMetaData
					>,
			);

			executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
				switch (parameterName) {
					case 'resource':
						return 'issueAttachment';
					case 'operation':
						return 'get';
					case 'jiraVersion':
						return 'cloud';
					case 'attachmentId':
						return '10001';
					case 'download':
						return true;
					case 'binaryProperty':
						return 'data';
					default:
						return null;
				}
			});
			executeFunctionsMock.helpers.assertBinaryData.mockReturnValue({
				mimeType: 'text/plain',
				data: '',
			});

			const result = await jiraNode.execute.call(executeFunctionsMock);

			expect(result[0]).toHaveLength(1);
			expect(result[0][0].json).toEqual({ error: 'Download failed' });
			expect(result[0][0].pairedItem).toEqual({ item: 0 });
		});

		it('should return error items for failed items and success items for passing items', async () => {
			const errorMessage = 'Issue does not exist';
			jiraSoftwareCloudApiRequestMock
				.mockResolvedValueOnce({ id: '1', key: 'TEST-1' })
				.mockRejectedValueOnce(new Error(errorMessage))
				.mockResolvedValueOnce({ id: '3', key: 'TEST-3' });

			executeFunctionsMock.continueOnFail.mockReturnValue(true);
			executeFunctionsMock.getInputData.mockReturnValue([{ json: {} }, { json: {} }, { json: {} }]);

			executeFunctionsMock.helpers.returnJsonArray.mockImplementation(
				(data: IDataObject | IDataObject[]) =>
					[{ json: data as IDataObject }] as INodeExecutionData[],
			);
			executeFunctionsMock.helpers.constructExecutionMetaData.mockImplementation(
				(items) =>
					items as unknown as ReturnType<
						typeof executeFunctionsMock.helpers.constructExecutionMetaData
					>,
			);

			executeFunctionsMock.getNodeParameter.mockImplementation((parameterName: string) => {
				switch (parameterName) {
					case 'resource':
						return 'issue';
					case 'operation':
						return 'get';
					case 'jiraVersion':
						return 'cloud';
					case 'issueKey':
						return 'TEST-123';
					case 'simplifyOutput':
						return false;
					case 'additionalFields':
						return {};
					default:
						return null;
				}
			});

			const result = await jiraNode.execute.call(executeFunctionsMock);

			expect(result[0]).toHaveLength(3);
			expect(result[0][0].json).toEqual({ id: '1', key: 'TEST-1' });
			expect(result[0][1].json).toEqual({ error: errorMessage });
			expect(result[0][2].json).toEqual({ id: '3', key: 'TEST-3' });
		});
	});
});

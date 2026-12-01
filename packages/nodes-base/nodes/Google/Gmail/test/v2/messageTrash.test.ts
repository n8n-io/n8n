import { mock, mockDeep } from 'vitest-mock-extended';
import type {
	IDataObject,
	IExecuteFunctions,
	INode,
	INodeProperties,
	INodePropertyOptions,
	INodeTypeBaseDescription,
} from 'n8n-workflow';
import { requestUrl } from 'n8n-workflow';

import { Gmail } from '../../Gmail.node';
import { GmailV2 } from '../../v2/GmailV2.node';

const getMessageOperations = (properties: INodeProperties[]): INodePropertyOptions[] => {
	const operationProperty = properties.find(
		(property) =>
			property.name === 'operation' && property.displayOptions?.show?.resource?.includes('message'),
	);

	return (operationProperty?.options ?? []).filter(
		(option): option is INodePropertyOptions => 'value' in option,
	);
};

const createExecuteContext = (params: IDataObject) => {
	const context = mockDeep<IExecuteFunctions>();
	context.getInputData.mockReturnValue([{ json: {} }]);
	context.getNode.mockReturnValue(mock<INode>({ typeVersion: 2.2 }));
	context.getNodeParameter.mockImplementation((name: string) => params[name]);
	context.helpers.returnJsonArray.mockImplementation((data) =>
		Array.isArray(data) ? data.map((json) => ({ json })) : [{ json: data }],
	);
	context.helpers.constructExecutionMetaData.mockImplementation((data, { itemData }) =>
		data.map((entry) => ({ ...entry, pairedItem: itemData })),
	);
	context.helpers.requestWithAuthentication.mockResolvedValue({
		id: '18c0000000000001',
		threadId: '18c0000000000001',
		labelIds: ['TRASH', 'CATEGORY_PROMOTIONS'],
	});
	return context;
};

describe('Gmail v2 message trash and delete semantics', () => {
	it('exposes message trash and untrash operations and warns that delete is permanent', () => {
		const gmail = new Gmail();
		const v1Description = gmail.nodeVersions[1].description;
		const v2Description = gmail.nodeVersions[2.2].description;
		const messageOps = getMessageOperations(v2Description.properties);

		const trashOp = messageOps.find((op) => op.value === 'trash');
		const untrashOp = messageOps.find((op) => op.value === 'untrash');
		const deleteOp = messageOps.find((op) => op.value === 'delete');

		expect(trashOp).toBeDefined();
		expect(trashOp?.description).toMatch(/trash/i);
		expect(untrashOp).toBeDefined();
		expect(untrashOp?.description).toMatch(/trash/i);
		expect(deleteOp?.description).toMatch(/permanently/i);
		expect(deleteOp?.builderHint?.propertyHint).toMatch(/trash/i);
		expect(v2Description.builderHint?.searchHint).toMatch(/trash/i);
		expect(
			v1Description.builderHint?.extraTypeDefContent?.some((entry) =>
				entry.content.includes("operation: 'trash'"),
			),
		).toBe(false);
		expect(
			v2Description.builderHint?.extraTypeDefContent?.some(
				(entry) =>
					entry.displayOptions?.show?.resource?.includes('message') &&
					entry.displayOptions?.show?.operation?.includes('delete') &&
					entry.content.includes("operation: 'trash'"),
			),
		).toBe(true);
		expect(
			v2Description.builderHint?.extraTypeDefContent?.some(
				(entry) =>
					entry.displayOptions?.show?.resource?.includes('thread') &&
					entry.displayOptions?.show?.operation?.includes('delete') &&
					entry.content.includes("operation: 'trash'"),
			),
		).toBe(true);

		const messageIdField = v2Description.properties.find(
			(property) =>
				property.name === 'messageId' &&
				property.displayOptions?.show?.resource?.includes('message') &&
				property.displayOptions?.show?.operation?.includes('delete'),
		);
		expect(messageIdField?.displayOptions?.show?.operation).toEqual(
			expect.arrayContaining(['trash', 'untrash']),
		);
	});

	it('rejects a message ID containing a dot segment when trashing or untrashing', async () => {
		const node = new GmailV2(mock<INodeTypeBaseDescription>());
		for (const operation of ['trash', 'untrash']) {
			const context = createExecuteContext({
				authentication: 'oAuth2',
				resource: 'message',
				operation,
				messageId: '18c0000000000001/../other',
			});

			await expect(node.execute.call(context)).rejects.toThrow('Invalid identifier');
			expect(context.helpers.requestWithAuthentication).not.toHaveBeenCalled();
		}
	});

	it('moves a message to recoverable Trash via POST /messages/{id}/trash without calling DELETE', async () => {
		const node = new GmailV2(mock<INodeTypeBaseDescription>());
		const context = createExecuteContext({
			authentication: 'oAuth2',
			resource: 'message',
			operation: 'trash',
			messageId: '18c0000000000001',
		});

		const result = await node.execute.call(context);

		expect(context.helpers.requestWithAuthentication).toHaveBeenCalledTimes(1);
		expect(context.helpers.requestWithAuthentication).toHaveBeenCalledWith(
			'gmailOAuth2',
			expect.objectContaining({
				method: 'POST',
				uri: requestUrl`https://www.googleapis.com/gmail/v1/users/me/messages/18c0000000000001/trash`,
			}),
		);
		expect(result).toEqual([
			[
				{
					json: {
						id: '18c0000000000001',
						threadId: '18c0000000000001',
						labelIds: ['TRASH', 'CATEGORY_PROMOTIONS'],
					},
					pairedItem: { item: 0 },
				},
			],
		]);
	});

	it('restores a message from Trash via POST /messages/{id}/untrash', async () => {
		const node = new GmailV2(mock<INodeTypeBaseDescription>());
		const context = createExecuteContext({
			authentication: 'oAuth2',
			resource: 'message',
			operation: 'untrash',
			messageId: '18c0000000000001',
		});
		context.helpers.requestWithAuthentication.mockResolvedValue({
			id: '18c0000000000001',
			threadId: '18c0000000000001',
			labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'],
		});

		const result = await node.execute.call(context);

		expect(context.helpers.requestWithAuthentication).toHaveBeenCalledTimes(1);
		expect(context.helpers.requestWithAuthentication).toHaveBeenCalledWith(
			'gmailOAuth2',
			expect.objectContaining({
				method: 'POST',
				uri: requestUrl`https://www.googleapis.com/gmail/v1/users/me/messages/18c0000000000001/untrash`,
			}),
		);
		expect(result).toEqual([
			[
				{
					json: {
						id: '18c0000000000001',
						threadId: '18c0000000000001',
						labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'],
					},
					pairedItem: { item: 0 },
				},
			],
		]);
	});
});

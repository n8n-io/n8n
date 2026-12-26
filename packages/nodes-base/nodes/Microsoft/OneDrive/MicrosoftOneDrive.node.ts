import { IncomingMessage } from 'http';
import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
	RequestPath,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, requestPath } from 'n8n-workflow';

import { escapeODataValue } from '@utils/query-escaping';

import {
	isAppOnlyCredential,
	setCurrentItemIndex,
	stampItemIndexOnError,
} from '../GenericFunctions';
import { targetDescription } from './descriptions/TargetDescription';
import { fileFields, fileOperations } from './FileDescription';
import { folderFields, folderOperations } from './FolderDescription';
import {
	getOneDriveCredentialType,
	microsoftApiRequest,
	microsoftApiRequestAllItems,
	resolveDriveScopeRoot,
	usesDriveTarget,
	validateOneDriveFileName,
} from './GenericFunctions';

export class MicrosoftOneDrive implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Microsoft OneDrive',
		name: 'microsoftOneDrive',
		icon: 'file:oneDrive.svg',
		group: ['input'],
		version: [1, 1.1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Consume Microsoft OneDrive API',
		schemaPath: 'Microsoft/OneDrive',
		defaults: {
			name: 'Microsoft OneDrive',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'microsoftOneDriveOAuth2Api',
				required: true,
				displayOptions: {
					show: {
						authentication: ['microsoftOneDriveOAuth2Api'],
					},
				},
			},
			{
				name: 'microsoftOAuth2Api',
				required: true,
				displayOptions: {
					show: {
						authentication: ['microsoftOAuth2Api'],
					},
				},
			},
			{
				name: 'microsoftEntraServicePrincipalApi',
				required: true,
				displayOptions: {
					show: {
						authentication: ['microsoftEntraServicePrincipalApi'],
					},
				},
			},
			{
				name: 'microsoftEntraAgentIdApi',
				required: true,
				displayOptions: {
					show: {
						authentication: ['microsoftEntraAgentIdApi'],
					},
				},
			},
		],
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'OneDrive OAuth2',
						value: 'microsoftOneDriveOAuth2Api',
					},
					{
						name: 'Microsoft OAuth2 (Graph)',
						value: 'microsoftOAuth2Api',
						description:
							'Generic Microsoft Graph credential. Enable the scopes this node needs (e.g. Files.ReadWrite.All) on the credential.',
					},
					{
						name: 'Microsoft Entra Service Principal (App-Only)',
						value: 'microsoftEntraServicePrincipalApi',
						description:
							'App-only access via a Microsoft Entra app registration. Choose which user or drive to act on under "Access As".',
					},
					{
						name: 'Microsoft Entra Agent ID',
						value: 'microsoftEntraAgentIdApi',
						description:
							'Access as a Microsoft Entra agent identity. Choose which user or drive to act on under "Access As".',
					},
				],
				default: 'microsoftOneDriveOAuth2Api',
			},
			...targetDescription,
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'File',
						value: 'file',
					},
					{
						name: 'Folder',
						value: 'folder',
					},
				],
				default: 'file',
			},
			...fileOperations,
			...fileFields,
			...folderOperations,
			...folderFields,
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const length = items.length;
		const nodeVersion = this.getNode().typeVersion;
		let responseData;
		const resource = this.getNodeParameter('resource', 0);
		const operation = this.getNodeParameter('operation', 0);

		// The credential/auth selectors are `noDataExpression` (per-node); the target id
		// itself is resolved per item inside the loop below.
		const credentialType = getOneDriveCredentialType.call(this);
		const isServicePrincipal = usesDriveTarget(credentialType);

		// Copy/Move under app-only need the destination drive. Resolving it can cost a
		// `GET /<root>/drive?$select=id`, so resolve lazily and cache per scope root —
		// with per-item targets, user A's default drive must not be reused for user B.
		const resolvedDestinationDriveIds = new Map<string, string>();
		const resolveDestinationDriveId = async (
			providedDriveId: string,
			itemIndex: number,
			driveScopeRoot: RequestPath | undefined,
		): Promise<string | undefined> => {
			// Explicit destination drive (any auth) wins — supports cross-drive moves.
			if (providedDriveId) return providedDriveId;
			// OAuth2: omit to move within the signed-in user's drive (same-drive).
			if (!driveScopeRoot) return undefined;
			// SP + `Access As: Drive` — the target id IS the destination drive id, so
			// use it directly (no `GET …/drive` round-trip is needed to discover it).
			const target = this.getNodeParameter('resourceTarget', itemIndex, 'user') as string;
			if (target === 'drive') {
				return this.getNodeParameter(`${target}Target`, itemIndex, '', {
					extractValue: true,
				}) as string;
			}
			// SP + user: resolve the default drive once per distinct scope root.
			let resolvedDriveId = resolvedDestinationDriveIds.get(driveScopeRoot.value);
			if (resolvedDriveId === undefined) {
				const drive = (await microsoftApiRequest.call(
					this,
					'GET',
					requestPath``,
					{},
					{ $select: 'id' },
					undefined,
					{},
					{ json: true },
					driveScopeRoot,
				)) as IDataObject;
				const driveId = typeof drive?.id === 'string' ? drive.id : '';
				if (!driveId) {
					throw new NodeOperationError(
						this.getNode(),
						'Could not resolve a destination Drive ID for the app-only copy/move',
						{
							itemIndex,
							description:
								"Set a destination Drive ID — app-only Microsoft Graph can't target a personal (/me) drive.",
						},
					);
				}
				resolvedDestinationDriveIds.set(driveScopeRoot.value, driveId);
				resolvedDriveId = driveId;
			}
			return resolvedDriveId;
		};

		// App-only Microsoft Graph cannot search a drive. The Agent ID credential is
		// app-only only when it acts as the agent identity.
		const assertSearchAllowed = async (itemIndex: number, alternative: string) => {
			if (!isServicePrincipal) return;
			const credentials = await this.getCredentials(credentialType, itemIndex);
			if (!isAppOnlyCredential(credentialType, credentials)) return;
			const isAgentId = credentialType === 'microsoftEntraAgentIdApi';
			throw new NodeOperationError(
				this.getNode(),
				isAgentId
					? 'Search is not supported when the Agent ID credential acts as the agent identity'
					: 'Search is not supported with the Service Principal credential',
				{
					itemIndex,
					description: `App-only Microsoft Graph cannot search a drive. Use ${alternative}, or ${isAgentId ? 'a credential that acts as a user' : 'an OAuth2 credential'}.`,
				},
			);
		};

		for (let i = 0; i < length; i++) {
			try {
				setCurrentItemIndex(this, i);
				// The target RLC accepts expressions, so resolve the app-only scope root per
				// item — each item may address a different user/drive. `undefined` for OAuth2
				// (uses /me). Resolving inside the try means a bad target on item N fails
				// item N (continueOnFail emits an error item) instead of aborting the run.
				const driveScopeRoot = resolveDriveScopeRoot.call(this, false, i);
				if (resource === 'file') {
					//https://docs.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_copy?view=odsp-graph-online
					if (operation === 'copy') {
						const fileId = this.getNodeParameter('fileId', i) as string;
						const additionalFields = this.getNodeParameter('additionalFields', i);
						const parentReference = this.getNodeParameter('parentReference', i) as IDataObject;
						const body: IDataObject = {};
						if (parentReference) {
							body.parentReference = { ...parentReference };
						}
						if (additionalFields.name) {
							body.name = additionalFields.name as string;
						}
						// App-only Graph has no /me, so a destination drive id is required.
						if (isServicePrincipal) {
							const providedDriveId =
								typeof parentReference?.driveId === 'string' ? parentReference.driveId : '';
							const destinationDriveId = await resolveDestinationDriveId(
								providedDriveId,
								i,
								driveScopeRoot,
							);
							if (destinationDriveId) {
								body.parentReference = {
									...(body.parentReference as IDataObject),
									driveId: destinationDriveId,
								};
							}
						}
						responseData = await microsoftApiRequest.call(
							this,
							'POST',
							requestPath`/items/${fileId}/copy`,
							body,
							{},
							undefined,
							{},
							{ json: true, resolveWithFullResponse: true },
							driveScopeRoot,
						);
						responseData = { location: responseData.headers.location };
					}
					//https://docs.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_delete?view=odsp-graph-online
					if (operation === 'delete') {
						const fileId = this.getNodeParameter('fileId', i) as string;
						responseData = await microsoftApiRequest.call(
							this,
							'DELETE',
							requestPath`/items/${fileId}`,
							{},
							{},
							undefined,
							{},
							{ json: true },
							driveScopeRoot,
						);
						responseData = { success: true };
					}
					//https://docs.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_list_children?view=odsp-graph-online
					if (operation === 'download') {
						const fileId = this.getNodeParameter('fileId', i) as string;
						const dataPropertyNameDownload = this.getNodeParameter('binaryPropertyName', i);
						responseData = await microsoftApiRequest.call(
							this,
							'GET',
							requestPath`/items/${fileId}`,
							{},
							{},
							undefined,
							{},
							{ json: true },
							driveScopeRoot,
						);

						const fileName = responseData.name;
						const downloadUrl = responseData['@microsoft.graph.downloadUrl'];

						if (responseData.file === undefined) {
							throw new NodeApiError(this.getNode(), responseData as JsonObject, {
								message: 'The ID you provided does not belong to a file.',
							});
						}

						let mimeType: string | undefined;
						if (responseData.file.mimeType) {
							mimeType = responseData.file.mimeType;
						}

						try {
							responseData = await microsoftApiRequest.call(
								this,
								'GET',
								requestPath`/items/${fileId}/content`,
								{},
								{},
								undefined,
								{},
								{ encoding: null, resolveWithFullResponse: true },
								driveScopeRoot,
							);
						} catch (error) {
							// `@microsoft.graph.downloadUrl` is an absolute, pre-signed Graph URL —
							// scope-independent, so it is fetched verbatim (never threaded through
							// the scope root) and behaves identically across credential types.
							if (downloadUrl) {
								responseData = await this.helpers.httpRequest({
									method: 'GET',
									url: downloadUrl,
									returnFullResponse: true,
									encoding: 'arraybuffer',
									json: false,
								});
							}
						}

						const newItem: INodeExecutionData = {
							json: items[i].json,
							binary: {},
						};

						if (mimeType === undefined && responseData.headers['content-type']) {
							mimeType = responseData.headers['content-type'];
						}

						if (items[i].binary !== undefined) {
							// Create a shallow copy of the binary data so that the old
							// data references which do not get changed still stay behind
							// but the incoming data does not get changed.
							Object.assign(newItem.binary!, items[i].binary);
						}

						items[i] = newItem;

						let data;
						if (responseData?.body instanceof IncomingMessage) {
							data = responseData.body;
						} else {
							data = Buffer.from(responseData.body as Buffer);
						}

						items[i].binary![dataPropertyNameDownload] = await this.helpers.prepareBinaryData(
							data,
							fileName as string,
							mimeType,
						);
					}
					//https://docs.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_get?view=odsp-graph-online
					if (operation === 'get') {
						const fileId = this.getNodeParameter('fileId', i) as string;
						responseData = await microsoftApiRequest.call(
							this,
							'GET',
							requestPath`/items/${fileId}`,
							{},
							{},
							undefined,
							{},
							{ json: true },
							driveScopeRoot,
						);
					}
					//https://docs.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_search?view=odsp-graph-online
					if (operation === 'search') {
						await assertSearchAllowed(i, 'File: Get');
						const query = escapeODataValue(this.getNodeParameter('query', i));
						responseData = await microsoftApiRequestAllItems.call(
							this,
							'value',
							'GET',
							requestPath`/root/search(q='${query}')`,
							{},
							{},
							driveScopeRoot,
						);
						responseData = responseData.filter((item: IDataObject) => item.file);
					}
					//https://docs.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_createlink?view=odsp-graph-online
					if (operation === 'share') {
						const fileId = this.getNodeParameter('fileId', i) as string;
						const type = this.getNodeParameter('type', i) as string;
						const scope = this.getNodeParameter('scope', i) as string;
						const body: IDataObject = {
							type,
							scope,
						};
						responseData = await microsoftApiRequest.call(
							this,
							'POST',
							requestPath`/items/${fileId}/createLink`,
							body,
							{},
							undefined,
							{},
							{ json: true },
							driveScopeRoot,
						);
					}
					//https://docs.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_put_content?view=odsp-graph-online#example-upload-a-new-file
					if (operation === 'upload') {
						const parentId = this.getNodeParameter('parentId', i) as string;
						const isBinaryData = this.getNodeParameter('binaryData', i);
						const fileName = this.getNodeParameter('fileName', i) as string;

						if (isBinaryData) {
							const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i);
							const binaryData = this.helpers.assertBinaryData(i, binaryPropertyName);

							// Resolve the effective file name following each version's precedence:
							// v1.1+ prefers the explicit File Name and falls back to the binary
							// file name; v1 lets the binary file name overwrite the parameter.
							let resolvedFileName: string | undefined;
							if (nodeVersion >= 1.1) {
								if (fileName !== '') {
									resolvedFileName = fileName;
								} else if (binaryData.fileName !== undefined) {
									resolvedFileName = binaryData.fileName;
								}
							} else {
								if (fileName !== '') {
									resolvedFileName = fileName;
								}

								if (binaryData.fileName !== undefined) {
									resolvedFileName = binaryData.fileName;
								}
							}

							validateOneDriveFileName(this.getNode(), resolvedFileName, i);

							const body = await this.helpers.getBinaryDataBuffer(i, binaryPropertyName);
							responseData = await microsoftApiRequest.call(
								this,
								'PUT',
								requestPath`/items/${parentId}:/${resolvedFileName}:/content`,
								body,
								{},
								undefined,
								{ 'Content-Type': binaryData.mimeType, 'Content-length': body.length },
								{},
								driveScopeRoot,
							);

							responseData = JSON.parse(responseData as string);
						} else {
							const body = this.getNodeParameter('fileContent', i) as string;
							validateOneDriveFileName(this.getNode(), fileName, i);
							responseData = await microsoftApiRequest.call(
								this,
								'PUT',
								requestPath`/items/${parentId}:/${fileName}:/content`,
								body,
								{},
								undefined,
								{ 'Content-Type': 'text/plain' },
								{ json: true },
								driveScopeRoot,
							);
						}
					}
				}
				if (resource === 'folder') {
					//https://docs.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_post_children?view=odsp-graph-online
					if (operation === 'create') {
						const names = (this.getNodeParameter('name', i) as string)
							.split('/')
							.filter((s) => s.trim() !== '');
						const options = this.getNodeParameter('options', i);
						let parentFolderId = options.parentFolderId ? options.parentFolderId : null;
						for (const name of names) {
							const body: IDataObject = {
								name,
								folder: {},
							};
							let endpoint = requestPath`/root/children`;
							if (parentFolderId) {
								endpoint = requestPath`/items/${parentFolderId}/children`;
							}
							responseData = await microsoftApiRequest.call(
								this,
								'POST',
								endpoint,
								body,
								{},
								undefined,
								{},
								{ json: true },
								driveScopeRoot,
							);
							if (!responseData.id) {
								break;
							}
							parentFolderId = responseData.id;
						}
					}
					//https://docs.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_delete?view=odsp-graph-online
					if (operation === 'delete') {
						const folderId = this.getNodeParameter('folderId', i) as string;
						responseData = await microsoftApiRequest.call(
							this,
							'DELETE',
							requestPath`/items/${folderId}`,
							{},
							{},
							undefined,
							{},
							{ json: true },
							driveScopeRoot,
						);
						responseData = { success: true };
					}
					//https://docs.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_list_children?view=odsp-graph-online
					if (operation === 'getChildren') {
						const folderId = this.getNodeParameter('folderId', i) as string;
						responseData = await microsoftApiRequestAllItems.call(
							this,
							'value',
							'GET',
							requestPath`/items/${folderId}/children`,
							{},
							{},
							driveScopeRoot,
						);
					}
					//https://docs.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_search?view=odsp-graph-online
					if (operation === 'search') {
						await assertSearchAllowed(i, 'Folder: Get Children');
						const query = escapeODataValue(this.getNodeParameter('query', i));
						responseData = await microsoftApiRequestAllItems.call(
							this,
							'value',
							'GET',
							requestPath`/root/search(q='${query}')`,
							{},
							{},
							driveScopeRoot,
						);
						responseData = responseData.filter((item: IDataObject) => item.folder);
					}
					//https://docs.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_createlink?view=odsp-graph-online
					if (operation === 'share') {
						const folderId = this.getNodeParameter('folderId', i) as string;
						const type = this.getNodeParameter('type', i) as string;
						const scope = this.getNodeParameter('scope', i) as string;
						const body: IDataObject = {
							type,
							scope,
						};
						responseData = await microsoftApiRequest.call(
							this,
							'POST',
							requestPath`/items/${folderId}/createLink`,
							body,
							{},
							undefined,
							{},
							{ json: true },
							driveScopeRoot,
						);
					}
				}
				if (resource === 'file' || resource === 'folder') {
					if (operation === 'rename') {
						const itemId = this.getNodeParameter('itemId', i) as string;
						const newName = this.getNodeParameter('newName', i) as string;
						const body = { name: newName };
						responseData = await microsoftApiRequest.call(
							this,
							'PATCH',
							requestPath`/items/${itemId}`,
							body,
							{},
							undefined,
							{},
							{ json: true },
							driveScopeRoot,
						);
					}
					//https://learn.microsoft.com/en-us/onedrive/developer/rest-api/api/driveitem_move
					if (operation === 'move') {
						// Shared file+folder branch: read the item id under the
						// resource-appropriate name to match the sibling operations.
						const itemIdParam = resource === 'file' ? 'fileId' : 'folderId';
						const itemId = this.getNodeParameter(itemIdParam, i) as string;
						const destinationFolderId = this.getNodeParameter('destinationFolderId', i) as string;
						const additionalFields = this.getNodeParameter('additionalFields', i);

						const renameName =
							typeof additionalFields.name === 'string' ? additionalFields.name : '';

						// A move only relocates the item via the destination folder; with no
						// destination folder and no rename it is a silent Graph no-op. Require
						// one of them so the operation always does something.
						if (!destinationFolderId && !renameName) {
							throw new NodeOperationError(
								this.getNode(),
								'Set a Destination Folder ID to move the item (use `root` for the drive root), or a Name to rename it in place.',
								{ itemIndex: i },
							);
						}

						// `parentReference.id` (destination folder) and `driveId` are body-only
						// JSON, so they are never path-interpolated and need no encoding.
						const moveParentReference: IDataObject = {};
						if (destinationFolderId) {
							moveParentReference.id = destinationFolderId;
						}

						// Cross-drive moves aren't supported (Graph requires an async op), so the
						// user can't pick a destination drive. For app-only we still inject the
						// scope drive id so a same-drive move resolves to the right drive; OAuth2
						// resolves to `undefined` (same `/me` drive) — unchanged behaviour.
						const destinationDriveId = await resolveDestinationDriveId('', i, driveScopeRoot);
						if (destinationDriveId) {
							moveParentReference.driveId = destinationDriveId;
						}

						const body: IDataObject = {};
						if (Object.keys(moveParentReference).length > 0) {
							body.parentReference = moveParentReference;
						}
						if (renameName) {
							body.name = renameName;
						}

						responseData = await microsoftApiRequest.call(
							this,
							'PATCH',
							requestPath`/items/${itemId}`,
							body,
							{},
							undefined,
							{},
							{ json: true },
							driveScopeRoot,
						);
					}
				}
			} catch (error) {
				if (this.continueOnFail()) {
					if (resource === 'file' && operation === 'download') {
						items[i].json = { error: error.message };
					} else {
						const executionErrorData = this.helpers.constructExecutionMetaData(
							this.helpers.returnJsonArray({ error: error.message }),
							{ itemData: { item: i } },
						);
						returnData.push(...executionErrorData);
					}
					continue;
				}
				// A NodeError from the transport may be missing the itemIndex, add it
				throw stampItemIndexOnError(error, i);
			}
			const executionData = this.helpers.constructExecutionMetaData(
				this.helpers.returnJsonArray(responseData as IDataObject),
				{ itemData: { item: i } },
			);

			returnData.push(...executionData);
		}
		if (resource === 'file' && operation === 'download') {
			// For file downloads the files get attached to the existing items
			return [items];
		}

		return [returnData];
	}
}

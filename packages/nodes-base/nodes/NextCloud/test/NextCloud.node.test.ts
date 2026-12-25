import type {
	IDataObject,
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	INodeType,
	JsonObject,
} from 'n8n-workflow';
import {
	NodeApiError,
	NodeOperationError,
	READ_ONLY_ANNOTATIONS,
	resolveNodeAnnotations,
} from 'n8n-workflow';
import type { Mock } from 'vitest';

import { NextCloud } from '../NextCloud.node';

const webDavUrl = 'https://nextcloud.example.com/remote.php/webdav';
const baseUrl = 'https://nextcloud.example.com';

const ocsSuccessResponse = `<?xml version="1.0"?>
<ocs>
  <meta><status>ok</status></meta>
  <data><id>123</id><url>https://nc.example.com/s/abc</url></data>
</ocs>`;

const ocsUserResponse = `<?xml version="1.0"?>
<ocs>
  <meta><status>ok</status></meta>
  <data><id>alice</id><email>alice@example.com</email><displayname>Alice</displayname></data>
</ocs>`;

const ocsUserListResponse = `<?xml version="1.0"?>
<ocs>
  <meta><status>ok</status></meta>
  <data><users><element>alice</element><element>bob</element></users></data>
</ocs>`;

const ocsSingleUserListResponse = `<?xml version="1.0"?>
<ocs>
  <meta><status>ok</status></meta>
  <data><users><element>alice</element></users></data>
</ocs>`;

const ocsEmptyUserListResponse = `<?xml version="1.0"?>
<ocs>
  <meta><status>ok</status><statuscode>100</statuscode><message>OK</message><totalitems></totalitems><itemsperpage></itemsperpage></meta>
  <data><users/></data>
</ocs>`;

const ocsErrorResponse = `<?xml version="1.0"?>
<ocs>
  <meta><status>failure</status><statuscode>102</statuscode><message>User already exists</message><totalitems></totalitems><itemsperpage></itemsperpage></meta>
  <data/>
</ocs>`;

const ocsEmptyMessageErrorResponse = `<?xml version="1.0"?>
<ocs>
  <meta><status>failure</status><statuscode>998</statuscode><message></message><totalitems></totalitems><itemsperpage></itemsperpage></meta>
  <data/>
</ocs>`;

const ocsShareNotFoundResponse = `<?xml version="1.0"?>
<ocs>
 <meta>
  <status>failure</status>
  <statuscode>404</statuscode>
  <message>Wrong path, file/folder does not exist</message>
 </meta>
 <data/>
</ocs>
`;

const ocsAlreadySharedResponse = `<?xml version="1.0"?>
<ocs>
 <meta>
  <status>failure</status>
  <statuscode>403</statuscode>
  <message>Sharing Preexisting conditions.pdf failed, because this item is already shared with the account bob</message>
 </meta>
 <data/>
</ocs>
`;

const ocsUnauthorisedResponse = `<?xml version="1.0"?>
<ocs>
 <meta>
  <status>failure</status>
  <statuscode>997</statuscode>
  <message>Unauthorised</message>
 </meta>
 <data/>
</ocs>
`;

const ocsMaintenanceResponse = `<?xml version="1.0"?>
<ocs>
 <meta>
  <status>failure</status>
  <statuscode>503</statuscode>
  <message>Service unavailable</message>
 </meta>
 <data/>
</ocs>
`;

const webDavFilePropfindResponse = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">
  <d:response>
    <d:href>/remote.php/webdav/test.txt</d:href>
    <d:propstat><d:prop><oc:fileid>55555</oc:fileid></d:prop></d:propstat>
  </d:response>
</d:multistatus>`;

const webDavFolderListResponse = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">
  <d:response>
    <d:href>/remote.php/webdav/projects/</d:href>
    <d:propstat><d:prop><d:getlastmodified>Mon, 01 Jan 2024</d:getlastmodified><d:resourcetype><d:collection /></d:resourcetype><d:getetag>"folder-etag"</d:getetag></d:prop></d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/webdav/projects/file1.txt</d:href>
    <d:propstat><d:prop><d:getlastmodified>Tue, 02 Jan 2024</d:getlastmodified><d:getcontentlength>1024</d:getcontentlength><d:getcontenttype>text/plain</d:getcontenttype><d:resourcetype></d:resourcetype><d:getetag>"file-etag"</d:getetag></d:prop></d:propstat>
  </d:response>
</d:multistatus>`;

// What Nextcloud answers to the named props of version 1.2: every entry carries oc:fileid, only files carry nc:upload_time.
// The 404 propstat on archive is what Nextcloud sends for the file-only props of a folder. It checks that the 200 propstat is read.
const webDavFolderListWithFileIdResponse = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
  <d:response>
    <d:href>/remote.php/webdav/projects/</d:href>
    <d:propstat><d:prop><oc:fileid>10</oc:fileid><d:getlastmodified>Mon, 01 Jan 2024</d:getlastmodified><d:resourcetype><d:collection /></d:resourcetype><d:getetag>"folder-etag"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/webdav/projects/file1.txt</d:href>
    <d:propstat><d:prop><oc:fileid>11</oc:fileid><d:getlastmodified>Tue, 02 Jan 2024</d:getlastmodified><d:getcontentlength>1024</d:getcontentlength><d:getcontenttype>text/plain</d:getcontenttype><nc:upload_time>1795176000</nc:upload_time><d:resourcetype></d:resourcetype><d:getetag>"file-etag"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/webdav/projects/archive/</d:href>
    <d:propstat><d:prop><oc:fileid>12</oc:fileid><d:getlastmodified>Wed, 03 Jan 2024</d:getlastmodified><d:resourcetype><d:collection /></d:resourcetype><d:getetag>"archive-etag"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
    <d:propstat><d:prop><d:getcontentlength/><d:getcontenttype/><nc:upload_time/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>
  </d:response>
</d:multistatus>`;

const webDavEncodedFolderListResponse = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">
  <d:response>
    <d:href>/remote.php/webdav/My%20Folder/</d:href>
    <d:propstat><d:prop><d:getlastmodified>Mon, 01 Jan 2024</d:getlastmodified><d:resourcetype><d:collection /></d:resourcetype><d:getetag>"folder-etag"</d:getetag></d:prop></d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/webdav/My%20Folder/a%20b%23c%3f%25d%c3%a9.txt</d:href>
    <d:propstat><d:prop><d:getlastmodified>Tue, 02 Jan 2024</d:getlastmodified><d:getcontentlength>1024</d:getcontentlength><d:getcontenttype>text/plain</d:getcontenttype><d:resourcetype></d:resourcetype><d:getetag>"file-etag"</d:getetag></d:prop></d:propstat>
  </d:response>
</d:multistatus>`;

const webDavMissingFileIdResponse = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">
  <d:response>
    <d:href>/remote.php/webdav/test.txt</d:href>
    <d:propstat><d:prop></d:prop></d:propstat>
  </d:response>
</d:multistatus>`;

const webDavFolderPropfindResponse = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">
  <d:response>
    <d:href>/remote.php/webdav/projects/</d:href>
    <d:propstat><d:prop><oc:fileid>77777</oc:fileid></d:prop></d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/webdav/projects/file1.txt</d:href>
    <d:propstat><d:prop><oc:fileid>88888</oc:fileid></d:prop></d:propstat>
  </d:response>
</d:multistatus>`;

type ParameterValue = string | number | boolean | IDataObject;

interface BuildExecuteFunctionsOptions {
	parameters: Record<string, ParameterValue> | Array<Record<string, ParameterValue>>;
	inputData?: INodeExecutionData[];
	authentication?: 'accessToken' | 'oAuth2';
	continueOnFail?: boolean;
	typeVersion?: number;
}

const nextCloudNode = new NextCloud();

function buildExecuteFunctions({
	parameters,
	inputData = [{ json: {} }],
	authentication = 'accessToken',
	continueOnFail = false,
	typeVersion = 1,
}: BuildExecuteFunctionsOptions) {
	const requestWithAuthentication = vi.fn();
	const getCredentials = vi.fn(async () => ({ webDavUrl }));
	const prepareBinaryData = vi.fn(async () => ({
		data: 'prepared-binary-data',
		mimeType: 'text/plain',
		fileName: 'test.txt',
	}));
	const getBinaryDataBuffer = vi.fn(async () => Buffer.from('binary upload'));
	const assertBinaryData = vi.fn();
	const constructExecutionMetaData = vi.fn(
		(data: INodeExecutionData[], metadata?: { itemData?: { item: number } }) =>
			data.map((item) => ({ ...item, pairedItem: metadata?.itemData })),
	);

	const parameterForItem = (itemIndex: number) =>
		Array.isArray(parameters) ? (parameters[itemIndex] ?? parameters[0]) : parameters;

	const executeFunctions = {
		continueOnFail: vi.fn(() => continueOnFail),
		getCredentials,
		getInputData: vi.fn(() => inputData),
		getNode: vi.fn(
			() =>
				({
					id: 'nextcloud-node',
					name: 'Nextcloud',
					type: 'n8n-nodes-base.nextCloud',
					typeVersion,
					position: [0, 0],
					parameters: {},
				}) as INode,
		),
		getNodeParameter: vi.fn(
			(parameterName: string, itemIndex: number, defaultValue?: ParameterValue) => {
				if (parameterName === 'authentication') return authentication;
				const itemParameters = parameterForItem(itemIndex);
				if (parameterName in itemParameters) return itemParameters[parameterName];
				return defaultValue;
			},
		),
		helpers: {
			assertBinaryData,
			constructExecutionMetaData,
			getBinaryDataBuffer,
			prepareBinaryData,
			requestWithAuthentication,
		},
	} as unknown as IExecuteFunctions;

	return {
		assertBinaryData,
		constructExecutionMetaData,
		executeFunctions,
		getBinaryDataBuffer,
		getCredentials,
		prepareBinaryData,
		requestWithAuthentication,
	};
}

async function executeNode(executeFunctions: IExecuteFunctions) {
	return (await (nextCloudNode as INodeType).execute!.call(
		executeFunctions,
	)) as INodeExecutionData[][];
}

function httpError(node: INode, statusCode: number, body: string) {
	const cause = Object.assign(new Error(`${statusCode} - ${JSON.stringify(body)}`), {
		statusCode,
		error: body,
	});
	return new NodeApiError(node, cause as unknown as JsonObject);
}

function requestOptions(requestWithAuthentication: Mock, callIndex = 0): IDataObject {
	const options = requestWithAuthentication.mock.calls[callIndex][1] as IDataObject;
	return { ...options, uri: String(options.uri) };
}

function expectWebDavUri(uri: unknown) {
	expect(uri).toEqual(expect.stringContaining('/remote.php/webdav'));
}

function expectOcsUri(uri: unknown) {
	expect(uri).not.toEqual(expect.stringContaining('/remote.php/webdav'));
}

function webDavUri(path: string) {
	return `${webDavUrl}/${path}`;
}

describe('NextCloud Node', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('gives new nodes version 1.2', () => {
		expect(nextCloudNode.description.version).toEqual([1, 1.1, 1.2]);
	});

	it.each([
		['file', 'download'],
		['folder', 'list'],
		['folder', 'search'],
		['user', 'get'],
		['user', 'getAll'],
	])('marks %s %s as read-only', (resource, operation) => {
		expect(
			resolveNodeAnnotations(nextCloudNode.description, {
				parameters: { resource, operation },
				typeVersion: 1.1,
			}),
		).toEqual(READ_ONLY_ANNOTATIONS);
	});

	it('keeps a write operation off the read-only list', () => {
		expect(
			resolveNodeAnnotations(nextCloudNode.description, {
				parameters: { resource: 'folder', operation: 'create' },
				typeVersion: 1.1,
			}),
		).not.toEqual(READ_ONLY_ANNOTATIONS);
	});

	describe.each(['accessToken', 'oAuth2'] as const)('authentication: %s', (authentication) => {
		it('uses the matching credential type', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				authentication,
				parameters: {
					resource: 'file',
					operation: 'delete',
					path: '/test.txt',
				},
			});
			requestWithAuthentication.mockResolvedValue({ status: 'deleted' });

			await executeNode(executeFunctions);

			expect(requestWithAuthentication).toHaveBeenCalledWith(
				authentication === 'accessToken' ? 'nextCloudApi' : 'nextCloudOAuth2Api',
				expect.any(Object),
			);
		});
	});

	describe('file', () => {
		it('downloads a file as binary data', async () => {
			const downloadBuffer = Buffer.from('downloaded file');
			const { executeFunctions, prepareBinaryData, requestWithAuthentication } =
				buildExecuteFunctions({
					parameters: {
						resource: 'file',
						operation: 'download',
						path: '/test.txt',
						binaryPropertyName: 'data',
					},
				});
			requestWithAuthentication.mockResolvedValue(downloadBuffer);

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'GET',
				uri: `${webDavUri('/test.txt')}`,
				encoding: null,
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(prepareBinaryData).toHaveBeenCalledWith(downloadBuffer, '/test.txt');
			expect(result[0][0]).toEqual({
				json: {},
				pairedItem: { item: 0 },
				binary: {
					data: {
						data: 'prepared-binary-data',
						mimeType: 'text/plain',
						fileName: 'test.txt',
					},
				},
			});
		});

		it('uploads a text file', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'file',
					operation: 'upload',
					path: '/test.txt',
					binaryDataUpload: false,
					fileContent: 'hello world',
				},
			});
			requestWithAuthentication.mockResolvedValue({ status: 'uploaded' });

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'PUT',
				uri: `${webDavUri('/test.txt')}`,
				body: 'hello world',
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([[{ json: { status: 'uploaded' }, pairedItem: { item: 0 } }]]);
		});

		it('uploads a binary file', async () => {
			const { executeFunctions, getBinaryDataBuffer, requestWithAuthentication } =
				buildExecuteFunctions({
					inputData: [
						{ json: {}, binary: { data: { data: 'binary-data', mimeType: 'text/plain' } } },
					],
					parameters: {
						resource: 'file',
						operation: 'upload',
						path: '/test.txt',
						binaryDataUpload: true,
						binaryPropertyName: 'data',
					},
				});
			requestWithAuthentication.mockResolvedValue({ status: 'uploaded' });

			const result = await executeNode(executeFunctions);

			expect(getBinaryDataBuffer).toHaveBeenCalledWith(0, 'data');
			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'PUT',
				uri: `${webDavUri('/test.txt')}`,
				body: Buffer.from('binary upload'),
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([[{ json: { status: 'uploaded' }, pairedItem: { item: 0 } }]]);
		});

		it('copies a file', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'file',
					operation: 'copy',
					path: '/from.txt',
					toPath: '/to.txt',
				},
			});
			requestWithAuthentication.mockResolvedValue({ status: 'copied' });

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'COPY',
				uri: `${webDavUri('/from.txt')}`,
				headers: { Destination: `${webDavUri('/to.txt')}` },
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([[{ json: { status: 'copied' }, pairedItem: { item: 0 } }]]);
		});

		it('moves a file', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'file',
					operation: 'move',
					path: '/from.txt',
					toPath: '/to.txt',
				},
			});
			requestWithAuthentication.mockResolvedValue({ status: 'moved' });

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'MOVE',
				uri: `${webDavUri('/from.txt')}`,
				headers: { Destination: `${webDavUri('/to.txt')}` },
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([[{ json: { status: 'moved' }, pairedItem: { item: 0 } }]]);
		});

		it('deletes a file', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'file',
					operation: 'delete',
					path: '/test.txt',
				},
			});
			requestWithAuthentication.mockResolvedValue({ status: 'deleted' });

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'DELETE',
				uri: `${webDavUri('/test.txt')}`,
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([[{ json: { status: 'deleted' }, pairedItem: { item: 0 } }]]);
		});
	});

	describe('relative path segments', () => {
		it('rejects a file path with a relative segment', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: { resource: 'file', operation: 'delete', path: 'a/../../ocs/x' },
			});

			await expect(executeNode(executeFunctions)).rejects.toThrow();
			expect(requestWithAuthentication).not.toHaveBeenCalled();
		});

		it('rejects a destination path with a relative segment', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'file',
					operation: 'move',
					path: '/from.txt',
					toPath: 'a/../../ocs/x',
				},
			});

			await expect(executeNode(executeFunctions)).rejects.toThrow();
			expect(requestWithAuthentication).not.toHaveBeenCalled();
		});
	});

	describe('folder', () => {
		it('creates a folder', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'folder',
					operation: 'create',
					path: '/projects',
				},
			});
			requestWithAuthentication.mockResolvedValue({ status: 'created' });

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'MKCOL',
				uri: `${webDavUri('/projects')}`,
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([[{ json: { status: 'created' }, pairedItem: { item: 0 } }]]);
		});

		it('lists a folder', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'folder',
					operation: 'list',
					path: '/projects',
				},
			});
			requestWithAuthentication.mockResolvedValue(webDavFolderListResponse);

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'PROPFIND',
				uri: `${webDavUri('/projects')}`,
				body: '',
			});
			expect(requestOptions(requestWithAuthentication).headers).toEqual({});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([
				[
					{
						json: {
							path: 'projects/file1.txt',
							type: 'file',
							lastModified: 'Tue, 02 Jan 2024',
							contentLength: '1024',
							contentType: 'text/plain',
							eTag: 'file-etag',
						},
						pairedItem: { item: 0 },
					},
				],
			]);
		});

		it('sends no PROPFIND body on version 1.1', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: { resource: 'folder', operation: 'list', path: '/projects' },
				typeVersion: 1.1,
			});
			requestWithAuthentication.mockResolvedValue(webDavFolderListResponse);

			await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({ body: '' });
			expect(requestOptions(requestWithAuthentication).headers).toEqual({});
		});

		it('asks for every output prop plus the file ID on version 1.2, and keeps every field', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: { resource: 'folder', operation: 'list', path: '/projects' },
				typeVersion: 1.2,
			});
			requestWithAuthentication.mockResolvedValue(webDavFolderListWithFileIdResponse);

			const result = await executeNode(executeFunctions);

			const options = requestOptions(requestWithAuthentication);
			expect(options).toMatchObject({ method: 'PROPFIND', uri: webDavUri('/projects') });
			expect(options.headers).toEqual({ 'Content-Type': 'application/xml', Depth: '1' });
			for (const prop of [
				'oc:fileid',
				'd:getlastmodified',
				'd:getcontentlength',
				'd:getcontenttype',
				'nc:upload_time',
				'd:getetag',
				'd:resourcetype',
			]) {
				expect(String(options.body)).toContain(`<${prop}/>`);
			}
			expect(String(options.body)).toContain('xmlns:oc="http://owncloud.org/ns"');
			expect(String(options.body)).toContain('xmlns:nc="http://nextcloud.org/ns"');
			expect(result).toEqual([
				[
					{
						json: {
							path: '/projects/file1.txt',
							fileId: '11',
							lastModified: 'Tue, 02 Jan 2024',
							contentLength: '1024',
							contentType: 'text/plain',
							uploadTime: 'Fri, 20 Nov 2026 12:00:00 GMT',
							type: 'file',
							eTag: 'file-etag',
						},
						pairedItem: { item: 0 },
					},
					{
						json: {
							path: '/projects/archive',
							fileId: '12',
							lastModified: 'Wed, 03 Jan 2024',
							type: 'folder',
							eTag: 'archive-etag',
						},
						pairedItem: { item: 0 },
					},
				],
			]);
		});

		it('keeps the encoded folder list path on version 1', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: { resource: 'folder', operation: 'list', path: '/My Folder' },
			});
			requestWithAuthentication.mockResolvedValue(webDavEncodedFolderListResponse);

			const [[listedFile]] = await executeNode(executeFunctions);

			expect(listedFile.json.path).toBe('My%20Folder/a%20b%23c%3f%25d%c3%a9.txt');
		});

		it.each([
			[1.1, 'My Folder/a b#c?%dé.txt', 'My%20Folder/a%20b%23c%3F%25d%C3%A9.txt'],
			[1.2, '/My Folder/a b#c?%dé.txt', '/My%20Folder/a%20b%23c%3F%25d%C3%A9.txt'],
		])(
			'copies a listed file by the path that folder list %s returns',
			async (typeVersion, listedPath, copiedPath) => {
				const list = buildExecuteFunctions({
					parameters: { resource: 'folder', operation: 'list', path: '/My Folder' },
					typeVersion,
				});
				list.requestWithAuthentication.mockResolvedValue(webDavEncodedFolderListResponse);

				const [[listedFile]] = await executeNode(list.executeFunctions);

				expect(listedFile.json.path).toBe(listedPath);

				const copy = buildExecuteFunctions({
					parameters: {
						resource: 'file',
						operation: 'copy',
						path: listedFile.json.path as string,
						toPath: '/archive/a b.txt',
					},
				});
				copy.requestWithAuthentication.mockResolvedValue({ status: 'copied' });

				await executeNode(copy.executeFunctions);

				const { uri } = requestOptions(copy.requestWithAuthentication);
				expect(uri).toBe(webDavUri(copiedPath));
				expect(uri).not.toContain('%2520');
			},
		);

		it('copies a folder', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'folder',
					operation: 'copy',
					path: '/projects',
					toPath: '/archive/projects',
				},
			});
			requestWithAuthentication.mockResolvedValue({ status: 'copied' });

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'COPY',
				uri: `${webDavUri('/projects')}`,
				headers: { Destination: `${webDavUri('/archive/projects')}` },
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([[{ json: { status: 'copied' }, pairedItem: { item: 0 } }]]);
		});

		it('moves a folder', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'folder',
					operation: 'move',
					path: '/projects',
					toPath: '/archive/projects',
				},
			});
			requestWithAuthentication.mockResolvedValue({ status: 'moved' });

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'MOVE',
				uri: `${webDavUri('/projects')}`,
				headers: { Destination: `${webDavUri('/archive/projects')}` },
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([[{ json: { status: 'moved' }, pairedItem: { item: 0 } }]]);
		});

		it('deletes a folder', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'folder',
					operation: 'delete',
					path: '/projects',
				},
			});
			requestWithAuthentication.mockResolvedValue({ status: 'deleted' });

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'DELETE',
				uri: `${webDavUri('/projects')}`,
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([[{ json: { status: 'deleted' }, pairedItem: { item: 0 } }]]);
		});
	});

	describe('user', () => {
		it('creates a user', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'user',
					operation: 'create',
					userId: 'alice',
					email: 'alice@example.com',
					additionalFields: { displayName: 'Alice' },
				},
			});
			requestWithAuthentication.mockResolvedValue(ocsSuccessResponse);

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'POST',
				uri: `${baseUrl}/ocs/v1.php/cloud/users`,
				headers: {
					'OCS-APIRequest': true,
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				body: 'userid=alice&email=alice%40example.com&displayName=Alice',
			});
			expectOcsUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([
				[{ json: { id: '123', url: 'https://nc.example.com/s/abc' }, pairedItem: { item: 0 } }],
			]);
		});

		it('sends &, =, + and % in every create value unchanged', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'user',
					operation: 'create',
					userId: '1+1=2 & 100%',
					email: 'r=d+1%20&100%@example.com',
					additionalFields: { displayName: 'R&D = 100% + 1' },
				},
			});
			requestWithAuthentication.mockResolvedValue(ocsSuccessResponse);

			await executeNode(executeFunctions);

			const body = requestOptions(requestWithAuthentication).body as string;
			expect([...new URLSearchParams(body)]).toEqual([
				['userid', '1+1=2 & 100%'],
				['email', 'r=d+1%20&100%@example.com'],
				['displayName', 'R&D = 100% + 1'],
			]);
		});

		it('deletes a user', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'user',
					operation: 'delete',
					userId: 'alice',
				},
			});
			requestWithAuthentication.mockResolvedValue(ocsSuccessResponse);

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'DELETE',
				uri: `${baseUrl}/ocs/v1.php/cloud/users/alice`,
			});
			expectOcsUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([[{ json: { status: 'ok' }, pairedItem: { item: 0 } }]]);
		});

		it('gets a user', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'user',
					operation: 'get',
					userId: 'alice',
				},
			});
			requestWithAuthentication.mockResolvedValue(ocsUserResponse);

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'GET',
				uri: `${baseUrl}/ocs/v1.php/cloud/users/alice`,
			});
			expectOcsUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([
				[
					{
						json: { id: 'alice', email: 'alice@example.com', displayname: 'Alice' },
						pairedItem: { item: 0 },
					},
				],
			]);
		});

		it('gets all users without a limit', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'user',
					operation: 'getAll',
					returnAll: true,
					options: { search: 'a' },
				},
			});
			requestWithAuthentication.mockResolvedValue(ocsUserListResponse);

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'GET',
				uri: `${baseUrl}/ocs/v1.php/cloud/users`,
				qs: { search: 'a' },
			});
			expectOcsUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([
				[
					{ json: { id: 'alice' }, pairedItem: { item: 0 } },
					{ json: { id: 'bob' }, pairedItem: { item: 0 } },
				],
			]);
		});

		it('gets users with a limit', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'user',
					operation: 'getAll',
					returnAll: false,
					limit: 1,
					options: {},
				},
			});
			requestWithAuthentication.mockResolvedValue(ocsUserListResponse);

			await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'GET',
				uri: `${baseUrl}/ocs/v1.php/cloud/users`,
				qs: { limit: 1 },
			});
			expectOcsUri(requestOptions(requestWithAuthentication).uri);
		});

		it.each([
			{ name: 'one user', response: ocsSingleUserListResponse, ids: ['alice'] },
			{ name: 'no user', response: ocsEmptyUserListResponse, ids: [] },
		])('gets all users when $name matches', async ({ response, ids }) => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: { resource: 'user', operation: 'getAll', returnAll: true, options: {} },
			});
			requestWithAuthentication.mockResolvedValue(response);

			const result = await executeNode(executeFunctions);

			expect(result).toEqual([ids.map((id) => ({ json: { id }, pairedItem: { item: 0 } }))]);
		});

		it('updates a user', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'user',
					operation: 'update',
					userId: 'alice',
					updateFields: {
						field: {
							key: 'email',
							value: 'alice.updated@example.com',
						},
					},
				},
			});
			requestWithAuthentication.mockResolvedValue(ocsSuccessResponse);

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'PUT',
				uri: `${baseUrl}/ocs/v1.php/cloud/users/alice`,
				body: 'key=email&value=alice.updated%40example.com',
			});
			expectOcsUri(requestOptions(requestWithAuthentication).uri);
			expect(result).toEqual([[{ json: { status: 'ok' }, pairedItem: { item: 0 } }]]);
		});

		it('sends &, =, + and % in the update key and value unchanged', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'user',
					operation: 'update',
					userId: 'alice',
					updateFields: {
						field: {
							key: 'web=site+1&100%',
							value: 'https://example.com/?q=100%20+ R&D',
						},
					},
				},
			});
			requestWithAuthentication.mockResolvedValue(ocsSuccessResponse);

			await executeNode(executeFunctions);

			const body = requestOptions(requestWithAuthentication).body as string;
			expect([...new URLSearchParams(body)]).toEqual([
				['key', 'web=site+1&100%'],
				['value', 'https://example.com/?q=100%20+ R&D'],
			]);
		});

		it('sends +, & and % in a website value unchanged', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'user',
					operation: 'update',
					userId: 'alice',
					updateFields: { field: { key: 'website', value: 'https://example.com/R+D & 100%' } },
				},
			});
			requestWithAuthentication.mockResolvedValue(ocsSuccessResponse);

			await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication).body).toBe(
				'key=website&value=https%3A%2F%2Fexample.com%2FR%2BD+%26+100%25',
			);
		});
	});

	describe.each([
		{ resource: 'file', path: '/test.txt' },
		{ resource: 'folder', path: '/projects' },
	])('share: $resource', ({ resource, path }) => {
		it.each([
			{ shareType: 0, name: 'user', parameterName: 'user', shareWith: 'alice' },
			{ shareType: 1, name: 'group', parameterName: 'groupId', shareWith: 'engineering' },
			{ shareType: 3, name: 'public link', parameterName: undefined, shareWith: undefined },
			{ shareType: 4, name: 'email', parameterName: 'email', shareWith: 'alice@example.com' },
			{ shareType: 7, name: 'circle', parameterName: 'circleId', shareWith: 'circle-1' },
		])('creates a $name share', async ({ shareType, parameterName, shareWith }) => {
			const parameters: Record<string, ParameterValue> = {
				resource,
				operation: 'share',
				path,
				shareType,
				options: shareType === 3 ? { password: 'secret' } : {},
			};
			if (parameterName && shareWith) parameters[parameterName] = shareWith;
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({ parameters });
			requestWithAuthentication.mockResolvedValue(ocsSuccessResponse);

			const result = await executeNode(executeFunctions);

			const body = requestOptions(requestWithAuthentication).body as string;
			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'POST',
				uri: `${baseUrl}/ocs/v2.php/apps/files_sharing/api/v1/shares`,
			});
			expectOcsUri(requestOptions(requestWithAuthentication).uri);
			expect(body).toContain(`path=${encodeURIComponent(path)}`);
			expect(body).toContain(`shareType=${shareType}`);
			if (shareWith) expect(body).toContain(`shareWith=${encodeURIComponent(shareWith)}`);
			if (shareType === 3) expect(body).toContain('password=secret');
			expect(result).toEqual([
				[{ json: { id: '123', url: 'https://nc.example.com/s/abc' }, pairedItem: { item: 0 } }],
			]);
		});

		it('returns an internal link from the WebDAV file id', async () => {
			const { constructExecutionMetaData, executeFunctions, requestWithAuthentication } =
				buildExecuteFunctions({
					parameters: {
						resource,
						operation: 'share',
						path,
						shareType: 200,
						options: {},
					},
				});
			requestWithAuthentication.mockResolvedValue(webDavFilePropfindResponse);

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'PROPFIND',
				uri: `${webDavUrl}/${encodeURI(path)}`,
				headers: {
					Depth: '0',
					'Content-Type': 'application/xml',
				},
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(constructExecutionMetaData).toHaveBeenCalledWith(
				[{ json: { link: `${baseUrl}/f/55555` } }],
				{ itemData: { item: 0 } },
			);
			expect(result).toEqual([[{ json: { link: `${baseUrl}/f/55555` }, pairedItem: { item: 0 } }]]);
		});

		it('returns an internal link from folder PROPFIND with multiple responses', async () => {
			const { constructExecutionMetaData, executeFunctions, requestWithAuthentication } =
				buildExecuteFunctions({
					parameters: {
						resource: 'folder',
						operation: 'share',
						path: '/projects',
						shareType: 200,
						options: {},
					},
				});
			requestWithAuthentication.mockResolvedValue(webDavFolderPropfindResponse);

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'PROPFIND',
				uri: `${webDavUrl}//projects`,
				headers: {
					Depth: '0',
					'Content-Type': 'application/xml',
				},
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			// Should use the first response (folder) fileid, not the child file
			expect(constructExecutionMetaData).toHaveBeenCalledWith(
				[{ json: { link: `${baseUrl}/f/77777` } }],
				{ itemData: { item: 0 } },
			);
			expect(result).toEqual([[{ json: { link: `${baseUrl}/f/77777` }, pairedItem: { item: 0 } }]]);
		});

		it('returns an internal link for a dav/files WebDAV URL', async () => {
			const { executeFunctions, getCredentials, requestWithAuthentication } = buildExecuteFunctions(
				{
					parameters: {
						resource,
						operation: 'share',
						path,
						shareType: 200,
						options: {},
					},
				},
			);
			getCredentials.mockResolvedValue({ webDavUrl: `${baseUrl}/remote.php/dav/files/alice` });
			requestWithAuthentication.mockResolvedValue(webDavFilePropfindResponse);

			const result = await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication).uri).toBe(
				`${baseUrl}/remote.php/dav/files/alice/${encodeURI(path)}`,
			);
			expect(result).toEqual([[{ json: { link: `${baseUrl}/f/55555` }, pairedItem: { item: 0 } }]]);
		});

		it('throws when webDavUrl does not match the expected pattern for internal links', async () => {
			const { executeFunctions, getCredentials, requestWithAuthentication } = buildExecuteFunctions(
				{
					parameters: {
						resource,
						operation: 'share',
						path,
						shareType: 200,
						options: {},
					},
				},
			);
			// Override credential to a non-standard WebDAV URL
			getCredentials.mockResolvedValue({ webDavUrl: 'https://nc.example.com/dav' });
			requestWithAuthentication.mockResolvedValue(webDavFilePropfindResponse);

			const promise = executeNode(executeFunctions);
			await expect(promise).rejects.toThrow(NodeOperationError);
			await expect(promise).rejects.toThrow('must end with /remote.php/webdav');
		});
	});

	describe('errors', () => {
		it.each<{ name: string; parameters: Record<string, ParameterValue> }>([
			{
				name: 'user',
				parameters: {
					resource: 'user',
					operation: 'create',
					userId: 'alice',
					email: 'alice@example.com',
					additionalFields: {},
				},
			},
			{
				name: 'user list',
				parameters: { resource: 'user', operation: 'getAll', returnAll: true, options: {} },
			},
		])('shows the Nextcloud message when an OCS $name request fails', async ({ parameters }) => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({ parameters });
			requestWithAuthentication.mockResolvedValue(ocsErrorResponse);

			const promise = executeNode(executeFunctions);
			await expect(promise).rejects.toThrow(NodeApiError);
			await expect(promise).rejects.toMatchObject({
				message: 'User already exists',
				httpCode: null,
			});
		});

		it('shows the OCS status code when Nextcloud sends no message', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'user',
					operation: 'delete',
					userId: 'missing-user',
				},
			});
			requestWithAuthentication.mockResolvedValue(ocsEmptyMessageErrorResponse);

			await expect(executeNode(executeFunctions)).rejects.toThrow(
				'Nextcloud rejected the request (OCS status code 998)',
			);
		});

		describe('share request fails', () => {
			const parameters = {
				resource: 'file',
				operation: 'share',
				path: '/missing.txt',
				shareType: 3,
				options: {},
			};

			it.each([
				{
					name: 'a path that does not exist',
					statusCode: 404,
					body: ocsShareNotFoundResponse,
					message: 'Wrong path, file/folder does not exist',
				},
				{
					name: 'a message that contains EEXIST',
					statusCode: 403,
					body: ocsAlreadySharedResponse,
					message:
						'Sharing Preexisting conditions.pdf failed, because this item is already shared with the account bob',
				},
			])(
				'shows the Nextcloud message and keeps the HTTP code for $name',
				async ({ statusCode, body, message }) => {
					const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
						parameters,
					});
					requestWithAuthentication.mockRejectedValue(
						httpError(executeFunctions.getNode(), statusCode, body),
					);

					const promise = executeNode(executeFunctions);
					await expect(promise).rejects.toThrow(NodeApiError);
					await expect(promise).rejects.toMatchObject({
						message,
						httpCode: String(statusCode),
						description: undefined,
					});
				},
			);

			it.each([
				{ name: 'a 401', statusCode: 401, body: ocsUnauthorisedResponse },
				{ name: 'a 503', statusCode: 503, body: ocsMaintenanceResponse },
				{ name: 'an empty OCS message', statusCode: 404, body: ocsEmptyMessageErrorResponse },
				{ name: 'a body that is not OCS XML', statusCode: 404, body: '<html>Not Found</html>' },
				{ name: 'a body that is not XML', statusCode: 400, body: 'Bad Request' },
			])('keeps the n8n error for $name', async ({ statusCode, body }) => {
				const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
					parameters,
				});
				const error = httpError(executeFunctions.getNode(), statusCode, body);
				requestWithAuthentication.mockRejectedValue(error);

				await expect(executeNode(executeFunctions)).rejects.toBe(error);
			});

			it('keeps the n8n error when Nextcloud cannot be reached', async () => {
				const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
					parameters,
				});
				const error = new NodeApiError(
					executeFunctions.getNode(),
					new Error('connect ECONNREFUSED') as unknown as JsonObject,
				);
				requestWithAuthentication.mockRejectedValue(error);

				await expect(executeNode(executeFunctions)).rejects.toBe(error);
			});
		});

		it('propagates WebDAV request errors', async () => {
			const webDavError = new Error('404 Not Found');
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'file',
					operation: 'delete',
					path: '/missing.txt',
				},
			});
			requestWithAuthentication.mockRejectedValue(webDavError);

			await expect(executeNode(executeFunctions)).rejects.toThrow(webDavError);
		});

		it('throws NodeOperationError when an internal link PROPFIND response has no file id', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'file',
					operation: 'share',
					path: '/test.txt',
					shareType: 200,
					options: {},
				},
			});
			requestWithAuthentication.mockResolvedValue(webDavMissingFileIdResponse);

			const promise = executeNode(executeFunctions);
			await expect(promise).rejects.toThrow(NodeOperationError);
			await expect(promise).rejects.toThrow('oc:fileid not found');
		});

		it('throws NodeOperationError when an internal link PROPFIND response is not a string', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				parameters: {
					resource: 'file',
					operation: 'share',
					path: '/test.txt',
					shareType: 200,
					options: {},
				},
			});
			requestWithAuthentication.mockResolvedValue({});

			const promise = executeNode(executeFunctions);
			await expect(promise).rejects.toThrow(NodeOperationError);
			await expect(promise).rejects.toThrow('unexpected response type');
		});

		it('wraps request errors when continueOnFail is true', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				continueOnFail: true,
				parameters: {
					resource: 'folder',
					operation: 'delete',
					path: '/missing',
				},
			});
			requestWithAuthentication.mockRejectedValue(new Error('404 Not Found'));

			const result = await executeNode(executeFunctions);

			expect(result).toEqual([[{ json: { error: '404 Not Found' }, pairedItem: { item: 0 } }]]);
		});

		it('returns original items when a file download fails with continueOnFail', async () => {
			const inputItem = { json: {} };
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				continueOnFail: true,
				inputData: [inputItem],
				parameters: {
					resource: 'file',
					operation: 'download',
					path: '/large-file.mp4',
					binaryPropertyName: 'data',
				},
			});
			requestWithAuthentication.mockRejectedValue(new Error('Network timeout'));

			const result = await executeNode(executeFunctions);

			// Should return the original items (with error attached), not returnData
			expect(result).toEqual([
				[
					{
						json: { error: 'Network timeout' },
					},
				],
			]);
		});
	});

	describe('multi item execution', () => {
		it('keeps WebDAV endpoint usage scoped per item', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				inputData: [{ json: {} }, { json: {} }],
				parameters: [
					{
						resource: 'file',
						operation: 'share',
						path: '/test.txt',
						shareType: 200,
						options: {},
						binaryPropertyName: 'data',
					},
					{
						resource: 'file',
						operation: 'share',
						path: '/second.txt',
						shareType: 200,
						options: {},
					},
				],
			});
			requestWithAuthentication.mockResolvedValue(webDavFilePropfindResponse);

			await executeNode(executeFunctions);

			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'PROPFIND',
				uri: `${webDavUri('/test.txt')}`,
			});
			expectWebDavUri(requestOptions(requestWithAuthentication).uri);
			expect(requestOptions(requestWithAuthentication, 1)).toMatchObject({
				method: 'PROPFIND',
				uri: `${webDavUri('/second.txt')}`,
			});
			expectWebDavUri(requestOptions(requestWithAuthentication, 1).uri);
		});

		it('does not leak OCS headers from a regular share into a subsequent Internal Link request', async () => {
			const { executeFunctions, requestWithAuthentication } = buildExecuteFunctions({
				inputData: [{ json: {} }, { json: {} }],
				parameters: [
					{
						resource: 'file',
						operation: 'share',
						path: '/first.txt',
						shareType: 3, // public link share
						options: {},
					},
					{
						resource: 'file',
						operation: 'share',
						path: '/second.txt',
						shareType: 200, // internal link
						options: {},
					},
				],
			});
			requestWithAuthentication
				.mockResolvedValueOnce(ocsSuccessResponse)
				.mockResolvedValueOnce(webDavFilePropfindResponse);

			const result = await executeNode(executeFunctions);

			// First request: OCS endpoint with OCS-APIRequest header
			expect(requestOptions(requestWithAuthentication)).toMatchObject({
				method: 'POST',
				uri: expect.stringContaining('/ocs/v2.php/apps/files_sharing/api/v1/shares'), // fixed slash
				headers: { 'OCS-APIRequest': true },
			});
			expectOcsUri(requestOptions(requestWithAuthentication).uri);

			// Second request: WebDAV PROPFIND, must NOT have OCS headers
			expect(requestOptions(requestWithAuthentication, 1)).toMatchObject({
				method: 'PROPFIND',
				uri: `${webDavUri('/second.txt')}`,
				headers: {
					'Content-Type': 'application/xml',
					Depth: '0',
				},
			});
			expectWebDavUri(requestOptions(requestWithAuthentication, 1).uri);
			expect(requestOptions(requestWithAuthentication, 1).headers).not.toHaveProperty(
				'OCS-APIRequest',
			);

			// Results: first item gets OCS share data, second gets internal link
			expect(result[0][0].json).toHaveProperty('id');
			expect(result[0][1].json).toEqual({ link: `${baseUrl}/f/55555` });
		});
	});
});

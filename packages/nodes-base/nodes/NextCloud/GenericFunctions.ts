import { isRecord } from '@n8n/utils/is-record';
import { escapeXmlText } from '@n8n/utils/string/escape-xml';
import {
	NodeApiError,
	NodeOperationError,
	decodePathValue,
	getCredentialAllowedDomains,
	jsonParse,
	requestPath,
	requestUrl,
	sanitizeXmlName,
	toPathSegment,
	type Failure,
	type IExecuteFunctions,
	type IHookFunctions,
	type IHttpRequestMethods,
	type ILoadOptionsFunctions,
	type INode,
	type INodeParameterResourceLocator,
	type IPollFunctions,
	type IRequestOptions,
	type IDataObject,
	type IWebhookFunctions,
	type RequestPath,
} from 'n8n-workflow';
import { parseStringPromise } from 'xml2js';

import { WEBDAV_HREF_PREFIX, WEBDAV_URL_SUFFIX } from './constants';

export type NextCloudContext =
	| IHookFunctions
	| IExecuteFunctions
	| IPollFunctions
	| IWebhookFunctions
	| ILoadOptionsFunctions;

/** `webdav` uses the credential URL as entered. `dav` and `ocs` start at the server root. */
export type NextCloudEndpointMode = 'webdav' | 'dav' | 'ocs';

export function webDavPath(path: string): RequestPath {
	return path
		.split('/')
		.reduce(
			(parent, segment) =>
				segment === '' ? requestPath`${parent}/` : requestPath`${parent}/${segment}`,
			requestPath``,
		);
}

/** A path with a leading slash and no trailing or repeated slashes, like `/docs/notes.txt`. */
export function outputPath(path: string): string {
	return `/${path.split('/').filter(Boolean).join('/')}`;
}

export async function readMultistatus(xml: string): Promise<Array<Record<string, unknown>>> {
	const data: unknown = await parseStringPromise(xml, {
		explicitArray: false,
		tagNameProcessors: [sanitizeXmlName],
		attrNameProcessors: [sanitizeXmlName],
	});
	const multistatus = isRecord(data) ? data['d:multistatus'] : undefined;
	return isRecord(multistatus) ? [multistatus['d:response']].flat().filter(isRecord) : [];
}

export function readProps(response: Record<string, unknown> | undefined): Record<string, unknown> {
	const propstat = response ? [response['d:propstat']].flat()[0] : undefined;
	const prop = isRecord(propstat) ? propstat['d:prop'] : undefined;
	return isRecord(prop) ? prop : {};
}

// A prop that the request did not ask for is missing from the response, so its key is left out
const ITEM_PROPS: Record<string, string> = {
	'oc:fileid': 'fileId',
	'd:getlastmodified': 'lastModified',
	'd:getcontentlength': 'contentLength',
	'd:getcontenttype': 'contentType',
};

const ITEM_PROP_TAGS = [...Object.keys(ITEM_PROPS), 'nc:upload_time', 'd:getetag', 'd:resourcetype']
	.map((prop) => `<${prop}/>`)
	.join('');

/** Asks for every prop that `toWebDavItem` reads. */
export const ITEM_PROPFIND_BODY = `<?xml version="1.0"?>
<d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
  <d:prop>${ITEM_PROP_TAGS}</d:prop>
</d:propfind>`;

function hrefPath(response: Record<string, unknown>) {
	// Nextcloud never encodes "/" in an href, so decoding the full path adds no separator.
	return decodePathValue(String(response['d:href']).replace(WEBDAV_HREF_PREFIX, ''));
}

/** A file or folder from a multistatus response, with its path relative to the user's root. */
export function toWebDavItem(response: Record<string, unknown>): IDataObject {
	const props = readProps(response);
	const eTag = props['d:getetag'];
	const uploadTime = props['nc:upload_time'];

	return {
		path: outputPath(hrefPath(response)),
		...Object.fromEntries(
			Object.entries(ITEM_PROPS)
				.filter(([propName]) => typeof props[propName] === 'string')
				.map(([propName, key]): [string, string] => [key, String(props[propName])]),
		),
		// Nextcloud sends unix seconds, or 0 when it does not know the time. The format of
		// lastModified lets a date filter read it back.
		...(Number(uploadTime) > 0
			? { uploadTime: new Date(Number(uploadTime) * 1000).toUTCString() }
			: {}),
		type: props['d:resourcetype'] === '' ? 'file' : 'folder',
		eTag: typeof eTag === 'string' ? eTag.slice(1, -1) : undefined,
	};
}

export async function parseFolderList(xml: string, nodeVersion: number): Promise<IDataObject[]> {
	// The first response is the listed folder itself.
	return (await readMultistatus(xml)).slice(1).map((response) => {
		const item = toWebDavItem(response);
		if (nodeVersion >= 1.2) return item;
		const { fileId, uploadTime, ...shipped } = item;
		return { ...shipped, path: hrefPath(response) };
	});
}

export function nextCloudRootUrl(webDavUrl: string): string {
	return webDavUrl.replace(WEBDAV_URL_SUFFIX, '');
}

export function nextCloudCredentialType(this: NextCloudContext) {
	return this.getNodeParameter('authentication', 0) === 'accessToken'
		? 'nextCloudApi'
		: 'nextCloudOAuth2Api';
}

/**
 * Make an API request to NextCloud
 *
 */
export async function nextCloudApiRequest(
	this: NextCloudContext,
	method: IHttpRequestMethods,
	endpoint: RequestPath,
	body: object | string | Buffer,
	headers?: IDataObject,
	encoding?: null,
	query?: IDataObject,
	endpointMode: NextCloudEndpointMode = 'webdav',
	fullResponse = false,
) {
	const credentialType = nextCloudCredentialType.call(this);
	const credentials = await this.getCredentials<{ webDavUrl: string }>(credentialType);

	// Validate webDavUrl to catch credential corruption (empty, malformed, or no hostname etc.)
	const webDavUrl = credentials.webDavUrl ?? '';
	if (!URL.canParse(webDavUrl) || !/^https?:\/\//.test(webDavUrl)) {
		throw new NodeOperationError(
			this.getNode(),
			`Invalid WebDAV URL in credentials: "${webDavUrl}". The URL must start with https:// or http://. Please check your Nextcloud credentials.`,
		);
	}

	const options: Omit<IRequestOptions, 'uri' | 'url' | 'baseURL'> = {
		headers,
		method,
		body,
		qs: query ?? {},
		json: false,
	};

	if (encoding === null) {
		options.encoding = null;
	}

	if (fullResponse) {
		options.resolveWithFullResponse = true;
	}

	const allowedDomains = getCredentialAllowedDomains({
		node: this.getNode(),
		credentialData: credentials,
		credentialOwnedSurface: true,
		nodeEndpointUrl: webDavUrl,
	});

	if (allowedDomains) {
		options.allowedDomains = allowedDomains;
	}

	const root = nextCloudRootUrl(webDavUrl);
	const requestOptions = {
		...options,
		uri:
			endpointMode === 'webdav'
				? requestUrl`${webDavUrl}${endpoint}`
				: endpointMode === 'dav'
					? requestUrl`${root}/remote.php/dav/${endpoint}`
					: requestUrl`${root}/${endpoint}`,
	};

	const response = await this.helpers.requestWithAuthentication
		.call(this, credentialType, requestOptions)
		.catch(async (error: unknown) => {
			throw endpointMode === 'ocs' ? await withOcsMessage(this.getNode(), error) : error;
		});

	const responseBody: unknown = fullResponse && isRecord(response) ? response.body : response;
	if (typeof responseBody === 'string' && responseBody.includes('<b>Fatal error</b>')) {
		throw new NodeOperationError(
			this.getNode(),
			"NextCloud responded with a 'Fatal error', check description for more details",
			{
				description: `Server response:\n${responseBody}`,
			},
		);
	}

	return response;
}

// NodeApiError reads meta.status ("failure") as the HTTP code, so it gets only the message
export function ocsError(
	node: INode,
	meta: Record<string, unknown>,
	httpCode?: string,
): NodeApiError {
	const message =
		typeof meta.message === 'string' && meta.message !== ''
			? meta.message
			: `Nextcloud rejected the request (OCS status code ${String(meta.statuscode)})`;
	const error = new NodeApiError(node, { message }, { message, httpCode });
	// NodeApiError replaces a message that contains an error code, such as EEXIST in "Preexisting"
	error.message = message;
	return error;
}

async function readOcsMeta(xml: string): Promise<Record<string, unknown> | undefined> {
	const data: unknown = await parseStringPromise(xml, {
		explicitArray: false,
		tagNameProcessors: [sanitizeXmlName],
		attrNameProcessors: [sanitizeXmlName],
	}).catch(() => undefined);
	const ocs = isRecord(data) ? data.ocs : undefined;
	return isRecord(ocs) && isRecord(ocs.meta) ? ocs.meta : undefined;
}

// For a 401 or 5xx, the Nextcloud text is mostly fixed, so keep the n8n message
async function withOcsMessage(node: INode, error: unknown): Promise<unknown> {
	if (
		!(error instanceof NodeApiError) ||
		error.httpCode === '401' ||
		error.httpCode?.startsWith('5') ||
		!isRecord(error.cause)
	) {
		return error;
	}
	const body = error.cause.error;
	const meta = typeof body === 'string' ? await readOcsMeta(body) : undefined;
	if (typeof meta?.message !== 'string' || meta.message === '') return error;
	return ocsError(node, meta, error.httpCode ?? undefined);
}

export type ErrorOptions = { itemIndex?: number; failure?: Failure };

/** The server time from the Date header. A file at `folder` throws with `errorOptions`. */
export async function readFolder(
	this: NextCloudContext,
	folder: string,
	errorOptions: ErrorOptions = {},
): Promise<{ serverTime: number }> {
	const response: unknown = await nextCloudApiRequest.call(
		this,
		'PROPFIND',
		webDavPath(folder),
		ITEM_PROPFIND_BODY,
		{ 'Content-Type': 'application/xml', Depth: '0' },
		undefined,
		undefined,
		'webdav',
		true,
	);
	const body = isRecord(response) ? String(response.body) : '';
	const headers = isRecord(response) && isRecord(response.headers) ? response.headers : {};
	const [self] = await readMultistatus(body);
	if (self && toWebDavItem(self).type === 'file') {
		throw new NodeOperationError(this.getNode(), `"${folder}" is a file, not a folder`, {
			...errorOptions,
			description: 'Set "Folder" to the folder that holds the file.',
		});
	}
	return { serverTime: Math.floor(Date.parse(String(headers.date)) / 1000) };
}

async function fetchUserId(this: NextCloudContext): Promise<string> {
	const response: unknown = await nextCloudApiRequest.call(
		this,
		'GET',
		requestPath`ocs/v2.php/cloud/user`,
		'',
		{ 'OCS-APIRequest': true },
		undefined,
		{ format: 'json' },
		'ocs',
	);
	const body = typeof response === 'string' ? jsonParse(response, { fallbackValue: {} }) : {};
	const ocs = isRecord(body) ? body.ocs : undefined;
	const data = isRecord(ocs) ? ocs.data : undefined;
	const id = isRecord(data) ? data.id : undefined;
	if (typeof id !== 'string' || id === '') {
		throw new NodeOperationError(this.getNode(), 'Could not resolve the Nextcloud user ID', {
			description: 'Check that the WebDAV URL in the credential points to your Nextcloud server.',
		});
	}
	return id;
}

// One map per context, so a lookup goes away with the execution, picker request or poll trigger that made it
const userIdsByContext = new WeakMap<NextCloudContext, Map<string, Promise<string>>>();

/**
 * The uid in `remote.php/dav/files/<uid>`. The OAuth2 credential has no user, and the
 * Basic credential's user is a login name, which can differ from the uid.
 */
export async function nextCloudUserId(this: NextCloudContext): Promise<string> {
	const credentialType = nextCloudCredentialType.call(this);
	const { webDavUrl, user, oauthTokenData } = await this.getCredentials(credentialType);
	const token = isRecord(oauthTokenData) ? oauthTokenData.access_token : undefined;
	// The uid belongs to the signed-in account, so an edited credential needs a new lookup
	const key = JSON.stringify([credentialType, webDavUrl, user, token]);
	let cache = userIdsByContext.get(this);
	if (!cache) userIdsByContext.set(this, (cache = new Map()));
	let pending = cache.get(key);
	if (!pending) {
		pending = fetchUserId.call(this);
		cache.set(key, pending);
		// A failed lookup is not kept, so the next item asks Nextcloud again
		pending.catch(() => cache.delete(key));
	}
	return await pending;
}

export const FILES_ONLY = '<d:not><d:is-collection/></d:not>';

export function searchCondition(
	operator: 'eq' | 'like' | 'gt' | 'lt' | 'gte' | 'lte',
	prop: string,
	literal: string | number,
) {
	return `<d:${operator}><d:prop><${prop}/></d:prop><d:literal>${escapeXmlText(String(literal))}</d:literal></d:${operator}>`;
}

/**
 * Runs a WebDAV SEARCH in the user's folder at `folder`, newest first. Nextcloud ignores
 * the depth, so the search always includes the subfolders.
 */
export async function searchFiles(
	this: NextCloudContext,
	folder: string,
	where: string,
	limit?: number,
): Promise<IDataObject[]> {
	// Nextcloud reads a relative scope href as it is and never decodes it (SearchDAV
	// PathHelper::getPathFromUri), so the names stay raw. toPathSegment only rejects "." and "..".
	const scope = [await nextCloudUserId.call(this), ...folder.split('/').filter(Boolean)].map(
		(segment) => decodePathValue(toPathSegment(segment)),
	);
	const nresults =
		limit === undefined ? '' : `<d:limit><d:nresults>${limit}</d:nresults></d:limit>`;
	const body = `<?xml version="1.0" encoding="UTF-8"?>
<d:searchrequest xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">
  <d:basicsearch>
    <d:select>
      <d:prop>${ITEM_PROP_TAGS}</d:prop>
    </d:select>
    <d:from>
      <d:scope>
        <d:href>${escapeXmlText(['', 'files', ...scope].join('/'))}</d:href>
        <d:depth>infinity</d:depth>
      </d:scope>
    </d:from>
    <d:where>${where}</d:where>
    <d:orderby>
      <d:order><d:prop><d:getlastmodified/></d:prop><d:descending/></d:order>
    </d:orderby>
    ${nresults}
  </d:basicsearch>
</d:searchrequest>`;

	const response = await nextCloudApiRequest.call(
		this,
		'SEARCH',
		requestPath``,
		body,
		{ 'Content-Type': 'application/xml' },
		undefined,
		undefined,
		'dav',
	);
	return (await readMultistatus(response)).map(toWebDavItem);
}

/** The path starts at the credential URL. */
export async function readItem(this: NextCloudContext, path: string): Promise<IDataObject> {
	const [response] = await readMultistatus(
		await nextCloudApiRequest.call(this, 'PROPFIND', webDavPath(path), ITEM_PROPFIND_BODY, {
			'Content-Type': 'application/xml',
			Depth: '0',
		}),
	);
	if (!response) {
		throw new NodeOperationError(
			this.getNode(),
			`Nextcloud returned no item for "${outputPath(path)}"`,
		);
	}
	return toWebDavItem(response);
}

/** The file that a File resource locator points to, or undefined when no file has that path or ID. */
export async function findFile(
	this: NextCloudContext,
	file: INodeParameterResourceLocator,
	errorOptions: ErrorOptions,
): Promise<IDataObject | undefined> {
	const value = String(file.value ?? '');
	let item: IDataObject | undefined;

	if (file.mode === 'id') {
		const id = value.trim();
		// The resource locator does not check a value that comes from an expression
		if (!/^\d+$/.test(id)) {
			throw new NodeOperationError(this.getNode(), `"${id}" is not a valid file ID`, {
				...errorOptions,
				description: 'A file ID is a number, like the fileId field that Search returns.',
			});
		}
		[item] = await searchFiles.call(this, '/', searchCondition('eq', 'oc:fileid', id));
	} else {
		item = await readItem.call(this, value).catch((error) => {
			if (error instanceof NodeApiError && error.httpCode === '404') return undefined;
			throw error;
		});
	}

	if (item?.type === 'folder') {
		throw new NodeOperationError(
			this.getNode(),
			`"${String(item.path)}" is a folder, not a file`,
			errorOptions,
		);
	}
	return item;
}

export function missingFileMessage(file: INodeParameterResourceLocator): string {
	const value = String(file.value ?? '');
	return file.mode === 'id'
		? `No file has the ID ${value.trim()}`
		: `The file "${outputPath(value)}" does not exist`;
}

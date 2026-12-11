import type {
	IDataObject,
	IExecuteFunctions,
	IExecuteSingleFunctions,
	IHookFunctions,
	ILoadOptionsFunctions,
} from 'n8n-workflow';

export type QualysRequestContext =
	| IExecuteFunctions
	| IExecuteSingleFunctions
	| IHookFunctions
	| ILoadOptionsFunctions;

/** The VMDR platform API (`qualysapi` host). */
export type QualysPlane = 'fo';

export type QualysCredential = {
	pod?: string;
	baseUrl?: string;
	platformUrl?: string;
	clientId?: string;
	clientSecret?: string;
	/** `basicAuth` (username and password) or `apiClient`, from the node's Authentication field. */
	authType?: string;
	username?: string;
	password?: string;
	requestedWith?: string;
};

export type QualysApiRequestOptions = {
	plane: QualysPlane;
	/** Endpoint path, or an absolute URL when following a paging link. */
	endpoint: string;
	method?: 'GET' | 'POST';
	qs?: IDataObject;
	body?: IDataObject | string;
	/** Parse the response as XML rather than JSON. */
	xml?: boolean;
};

export type QualysApiResponse = {
	statusCode: number;
	headers: IDataObject;
	body: unknown;
};

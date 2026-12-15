import type {
	IAuthenticateRuleResponseCode,
	ICredentialTestRequest,
	INodeProperties,
} from 'n8n-workflow';

/**
 * Service path the credential test reads $metadata from. The Gateway catalog
 * answers 403 for a communication user on S/4HANA Cloud and the host root
 * proves nothing about a logon, so the test needs a service the user may read.
 */
export const TEST_SERVICE_PATH_FIELD: INodeProperties = {
	displayName: 'Test Service Path',
	name: 'testServicePath',
	type: 'string',
	default: '',
	required: true,
	placeholder: '/sap/opu/odata/sap/API_BUSINESS_PARTNER',
	description:
		'Path of an OData service the user may read; the credential test requests its $metadata. S/4HANA Cloud: a service of your communication arrangement, e.g. /sap/opu/odata/sap/API_BUSINESS_PARTNER. On premise: any active service, e.g. the catalog /sap/opu/odata/IWFND/CATALOGSERVICE;v=2. CAP: /odata/v4/&lt;service&gt;.',
};

/**
 * Declarative credential test: GET {host}{testServicePath}/$metadata with the
 * SAP client as query parameter. The credential's authenticate function (or the
 * OAuth2 flow) adds the logon. Any non-2xx answer fails the test.
 */
const rule = (value: number, message: string): IAuthenticateRuleResponseCode => ({
	type: 'responseCode',
	properties: { value, message: `HTTP ${value}: ${message}` },
});

const REDIRECT =
	'the test URL redirects to another URL. Redirects are not followed so that the logon never reaches another address; check the host and the test service path.';

/**
 * Messages per status. n8n reports only the reason phrase of a failed
 * declarative test; these name the status and what it means for SAP.
 */
const SAP_CREDENTIAL_TEST_RULES: IAuthenticateRuleResponseCode[] = [
	rule(400, 'the request was rejected. Check the test service path and the SAP client.'),
	rule(401, 'wrong user, password or API key.'),
	rule(
		403,
		'signed in, but the service is not in your communication arrangement (on premise: the user has no authorization for the service, S_SERVICE), or the test service path names a service that does not exist or is not active: SAP Gateway answers 403 "No service found" for it.',
	),
	rule(
		404,
		'service not found or not activated. Check the test service path and that the service is active (/IWFND/MAINT_SERVICE on premise).',
	),
	rule(429, 'too many requests. Try again later.'),
	rule(500, 'the SAP system failed to answer. Check the SAP error log (/IWFND/ERROR_LOG).'),
	rule(502, 'a gateway in front of SAP could not reach the system.'),
	rule(503, 'the SAP system or a gateway in front of it is unavailable.'),
	rule(504, 'a gateway in front of SAP timed out.'),
	...[301, 302, 303, 307, 308].map((status) => rule(status, REDIRECT)),
];

export const SAP_METADATA_CREDENTIAL_TEST: ICredentialTestRequest = {
	request: {
		baseURL: '={{ String($credentials.host ?? "").replace(/\\/+$/, "") }}',
		url: '={{ ("/" + String($credentials.testServicePath ?? "")).replace(/\\/{2,}/g, "/").replace(/\\/+$/, "") }}/$metadata{{ $credentials.sapClient ? "?sap-client=" + encodeURIComponent(String($credentials.sapClient)) : "" }}',
		method: 'GET',
		headers: { Accept: 'application/xml' },
		skipSslCertificateValidation: '={{ $credentials.ignoreSSLIssues === true }}',
		// Same as every node request: the logon must not follow a redirect
		disableFollowRedirect: true,
	},
	rules: SAP_CREDENTIAL_TEST_RULES,
};

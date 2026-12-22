import type { INode } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import { ERROR_MESSAGES } from '../constants';
import type { IErrorContext } from '../types';
import type { ISapErrorMessage } from './HttpStatus';
import { normalizeHttpError, toSafeErrorPayload } from './HttpStatus';
import { sanitizeErrorMessage } from './SecurityUtils';

/**
 * NodeApiError of a failed SAP request with the status and SAP diagnostics
 * attached for Continue on Fail
 */
interface IExtendedError extends NodeApiError {
	httpStatusCode?: number;
	sapErrorCode?: string;
	sapMessages?: ISapErrorMessage[];
}

/** Descriptions carry hints and further SAP messages; messages stay short */
const MAX_DESCRIPTION_LENGTH = 4000;

/**
 * The SAP messages masked with the API key header configured on the
 * credential, as the error message and description are: a gateway may repeat
 * the header in the error body, and Continue on Fail copies the list into
 * the output item
 */
function maskSapMessages(
	sapMessages: ISapErrorMessage[],
	apiKeyHeader: string | undefined,
): ISapErrorMessage[] {
	return sapMessages.map((entry) => ({
		...entry,
		code: sanitizeErrorMessage(entry.code, undefined, apiKeyHeader),
		message: sanitizeErrorMessage(entry.message, undefined, apiKeyHeader),
		target:
			entry.target === null ? null : sanitizeErrorMessage(entry.target, undefined, apiKeyHeader),
	}));
}

/**
 * Create the NodeApiError of a failed SAP request: the SAP message as the
 * message, the status hint as the description, status code and SAP
 * diagnostics attached for Continue on Fail. Input problems are not raised
 * here; they throw NodeOperationError at the validation site.
 */
function createErrorWithStatusCode(
	node: INode,
	message: string,
	statusCode: number | undefined,
	options: { description?: string; itemIndex?: number; apiKeyHeader?: string },
	sapErrorCode?: string,
	sapMessages?: ISapErrorMessage[],
): never {
	const safeMessage = sanitizeErrorMessage(message, undefined, options.apiKeyHeader);
	const safeDescription = options.description
		? sanitizeErrorMessage(options.description, MAX_DESCRIPTION_LENGTH, options.apiKeyHeader)
		: undefined;
	// The message is passed explicitly: n8n would otherwise replace it with
	// its generic HTTP status title when the error carries httpCode
	const error = new NodeApiError(
		node,
		{ message: safeMessage, ...(safeDescription ? { description: safeDescription } : {}) },
		{
			message: safeMessage,
			description: safeDescription,
			httpCode: statusCode ? String(statusCode) : undefined,
			itemIndex: options.itemIndex,
		},
	) as IExtendedError;
	if (statusCode) {
		error.httpStatusCode = statusCode;
	}
	if (sapErrorCode) {
		error.sapErrorCode = sanitizeErrorMessage(sapErrorCode, undefined, options.apiKeyHeader);
	}
	if (sapMessages) {
		error.sapMessages = maskSapMessages(sapMessages, options.apiKeyHeader);
	}
	throw error;
}

/**
 * The messages after the main one, for the error description; the
 * main message is already in the error title
 */
function formatFurtherMessages(messages: ISapErrorMessage[] | undefined): string {
	const further = (messages ?? []).slice(1);
	if (further.length === 0) return '';
	const lines = further.map((entry) => {
		const labels = [entry.severity, entry.target].filter(Boolean).join(', ');
		return `- ${entry.code || 'SAP'}${labels ? ` (${labels})` : ''}: ${entry.message}`;
	});
	return `\n\nFurther SAP messages:\n${lines.join('\n')}`;
}

interface IStatusFailure {
	title: string;
	hints: string;
}

/**
 * Title and hints by HTTP status. With a SAP error code only the hints are
 * used; the title then names the code. None of these hints mention
 * function imports: the node adds those for function import and action calls.
 */
function statusFailure(
	statusCode: number | undefined,
	context: IErrorContext,
	withServerMessage: (title: string) => string,
	badRequestTitle: string,
): IStatusFailure | undefined {
	switch (statusCode) {
		case 400:
			return {
				title: withServerMessage(badRequestTitle),
				hints:
					"\n\nCommon causes:\n- Invalid $filter syntax (check quotes and operators)\n- Type mismatch in filter values\n- Malformed entity key format\n- Invalid field names in $select or $expand\n\nExample correct syntax:\n- Filter: Status eq 'A' and Amount gt 100\n- Entity key (in the URL) ProductID='123' or ProductID='123',CompanyCode='0001'",
			};
		case 401:
			return {
				title: withServerMessage(ERROR_MESSAGES.AUTH_FAILED),
				hints:
					'\n\nAuthentication failed.\n\nHow to fix:\n1. Go to n8n Settings → Credentials\n2. Open your SAP credential and verify:\n   - Username is correct (case-sensitive)\n   - Password is correct\n   - SAP Client (Mandant) number is correct\n\n3. Test in SAP:\n   - Try logging into SAP GUI with same credentials\n   - Check if user is locked (SU01)\n   - Verify user has authorization for this service',
			};
		case 403:
			return {
				title: withServerMessage('Access Forbidden - Missing SAP Authorizations'),
				hints:
					'\n\nYour SAP user does not have permission to access this resource.\n\nCommon causes:\n- Missing authorization objects (S_SERVICE, S_ICF)\n- Service is not activated for your user role\n- Custom Z-services require specific custom authorizations\n\nHow to fix:\n1. Check authorization trace in SAP (transaction: ST01)\n2. Request access from SAP Administrator\n3. Verify service is activated in /IWFND/MAINT_SERVICE\n4. Test in SAP Gateway Client (/IWFND/GW_CLIENT)\n\nNote: Connection Test may succeed while data access fails if you only have metadata permissions.',
			};
		case 404: {
			const entityKeyMatch = context.resource?.match(/\(([^)]+)\)/);
			const entityKey = entityKeyMatch ? entityKeyMatch[1] : null;
			const entitySetMatch = context.resource?.match(/^([^(]+)/);
			const entitySetName = entitySetMatch ? entitySetMatch[1] : context.resource;
			if (entityKey) {
				return {
					title: withServerMessage('Entity Not Found'),
					hints: `\n\nThe entity with key ${entityKey} does not exist in ${entitySetName}.\n\nPossible causes:\n- The entity was deleted\n- The key value is incorrect\n- Key format mismatch (check quotes for string keys)\n\nVerify the entity exists in SAP system.`,
				};
			}
			return {
				title: withServerMessage('Resource Not Found'),
				hints:
					'\n\nThe requested resource does not exist.\n\nFor Entity Sets:\n- Verify entity set name spelling\n- Check service is deployed and active\n- Try Custom mode with exact name from /IWFND/GW_CLIENT',
			};
		}
		case 405:
			return {
				title: withServerMessage('HTTP Method Not Allowed'),
				hints:
					'\n\nThe HTTP method is not supported for this resource.\n\nCheck which methods the service allows for it in $metadata or in the SAP Gateway Client (/IWFND/GW_CLIENT).',
			};
		case 412:
			return {
				title: withServerMessage('ETag Mismatch'),
				hints:
					'\n\nThe entity changed since its ETag was read, so SAP rejected the change.\n\nHow to fix:\n- Read the entity again and pass its current ETag in Options > ETag\n- Or set Options > ETag to * to overwrite without the check',
			};
		case 428:
			return {
				title: withServerMessage('ETag Required'),
				hints:
					'\n\nThe service accepts this change only with an ETag.\n\nHow to fix:\n- Set Options > ETag to the ETag from a Get of the entity (V2 __metadata.etag, V4 @odata.etag)\n- Or set Options > ETag to * to overwrite without the check',
			};
		case 429:
			return {
				title: withServerMessage(ERROR_MESSAGES.RATE_LIMIT_EXCEEDED),
				hints:
					'\n\nToo many requests. Please wait before retrying.\n\nConsider:\n- Reducing Batch Size or Limit for Get Many\n- Spacing out workflow runs that hit the same service\n\nThe node retries 429 automatically with backoff.',
			};
		case 500:
			return {
				title: withServerMessage('SAP Internal Server Error'),
				hints:
					'\n\nThe SAP server encountered an internal error.\n\nCheck:\n- SAP Gateway error logs (/IWFND/ERROR_LOG)\n- ABAP short dumps (transaction: ST22)\n- Gateway logs for detailed error messages\n\nThis often indicates a backend issue in SAP system.',
			};
		case 502:
			return {
				title: withServerMessage('Bad Gateway'),
				hints:
					'\n\nSAP Gateway could not reach the backend system.\n\nCheck:\n- Backend connection in SAP Gateway (transaction: /IWFND/GW_CLIENT)\n- RFC destinations are configured correctly\n- Backend system is running and accessible',
			};
		case 503:
		case 504:
			return {
				title: withServerMessage('Service Temporarily Unavailable'),
				hints:
					'\n\nThe SAP service is temporarily unavailable or timed out.\n\nConsider:\n- 503 and 504 are retried automatically for reads; writes are retried on 429 only, so a failed write was not repeated\n- Checking SAP system availability\n- For large datasets, use smaller batch sizes or fewer expanded navigation properties',
			};
		default:
			return undefined;
	}
}

/**
 * Centralized error handling for SAP OData Node
 */
export class ODataErrorHandler {
	/**
	 * Handle API errors with context
	 */
	static handleApiError(error: unknown, node: INode, context: IErrorContext = {}): never {
		const failure = normalizeHttpError(error);
		const sanitizedMessage = failure.message;
		const statusCode = failure.statusCode ?? context.statusCode;
		const sapCode = failure.sapErrorCode;
		const sapMessage = failure.sapMessage ?? failure.upstreamMessage ?? failure.description;
		const sapMessages = failure.sapMessages;
		const innererror = { type: failure.sapErrorType };
		// Continue on Fail exposes the message, not the description. Include
		// recognized server diagnostics there, without serializing raw bodies.
		const withServerMessage = (title: string): string => {
			const serverMessage = failure.sapMessage ?? failure.upstreamMessage;
			const upstreamCode = !failure.sapMessage && !sapCode ? failure.upstreamErrorCode : undefined;
			return `${title}${serverMessage ? `: ${serverMessage}` : ''}${upstreamCode ? ` (${upstreamCode})` : ''}`;
		};

		// Build error description
		let description = '';
		if (context.operation) {
			description += `Operation: ${context.operation}\n`;
		}
		if (context.resource) {
			description += `Resource: ${context.resource}\n`;
		}
		if (statusCode) {
			description += `Status Code: ${statusCode}\n`;
		}
		if (sapCode) {
			description += `SAP Error Code: ${sapCode}\n`;
		}
		if (!sapCode && failure.upstreamErrorCode) {
			description += `Server Error Code: ${failure.upstreamErrorCode}\n`;
		}
		if (sapMessage) {
			description += `${failure.upstreamMessage && !failure.sapMessage ? 'Server Message' : 'SAP Message'}: ${sapMessage}\n`;
		}
		if (innererror?.type) {
			description += `Error Type: ${innererror.type}\n`;
		}
		if (failure.csrfTokenMissing) {
			// Neutral: a service that issues no token may still reject for other
			// reasons; the marker only records how the write was sent
			description +=
				'CSRF token fetch: the service issued none; the write was sent with X-Requested-With\n';
		}
		const furtherMessages = formatFurtherMessages(sapMessages);
		const fail = (
			title: string,
			status: number | undefined,
			details: string,
			code?: string,
		): never =>
			createErrorWithStatusCode(
				node,
				title,
				status,
				{
					description: `${description}${details}${furtherMessages}`,
					itemIndex: context.itemIndex,
					apiKeyHeader: context.apiKeyHeader,
				},
				code,
				sapMessages,
			);

		// A write rejected after the CSRF token fetch failed: name the fetch
		// before SAP codes or authorization hints can point elsewhere
		if (statusCode === 403 && failure.csrfFetchFailure) {
			fail(
				withServerMessage('Write Rejected - CSRF token fetch failed'),
				403,
				`CSRF token fetch: ${failure.csrfFetchFailure}\n\nThe write request was sent without a valid CSRF token because fetching one from the service root failed.\n\nHow to fix:\n1. Send GET with the header X-CSRF-Token set to Fetch to the service root (ending with /) in the SAP Gateway Client (/IWFND/GW_CLIENT)\n2. A 3xx status means the service root redirects; redirects are not followed so that credentials never reach another URL. Check the credential host and the service path\n3. A 401 or 403 means the user cannot read the service document; check the service authorizations (S_SERVICE)`,
				sapCode,
			);
		}

		// A write SAP rejected for CSRF reasons: the Required marker repeated
		// after renewal, or a plain-text CSRF rejection. Not an
		// authorization problem, so no S_SERVICE hints.
		if (statusCode === 403 && failure.csrfRejected) {
			fail(
				withServerMessage('Write Rejected - CSRF validation failed'),
				403,
				'\n\nSAP rejected the write at the CSRF check, not for missing authorizations.\n\nHow to fix:\n1. Check the CSRF behaviour of the service in the SAP Gateway Client (/IWFND/GW_CLIENT): send GET with the header X-CSRF-Token set to Fetch to the service root (ending with /) and look for an x-csrf-token response header\n2. Services that issue no token are called with the header "X-Requested-With: X" on writes; if the service expects another value, set it in the Custom Headers option of the node\n3. A token the service did issue is renewed once; if the renewed token is rejected again, check the SAP session settings (cookies, sap-client) of the service',
				sapCode,
			);
		}

		const badRequestTitle =
			failure.sapMessage || failure.upstreamMessage || failure.upstreamErrorCode
				? 'Bad Request'
				: `Bad Request: ${sapMessage || sanitizedMessage || 'Invalid OData syntax'}`;
		const byStatus = statusFailure(statusCode, context, withServerMessage, badRequestTitle);

		// With a SAP error code the title names the code and the SAP text
		//; the hints follow the HTTP status. Codes of the Gateway
		// framework (/IWBEP/…) are no function import errors; only BAPI_ERROR
		// keeps the function title and hints.
		if (sapCode) {
			const isBapiError = sapCode.includes('BAPI_ERROR');
			let hints = '';
			if (isBapiError) {
				hints +=
					'\n\nCheck SAP Gateway transaction /IWFND/MAINT_SERVICE for available functions and their status.\n\nCommon causes:\n- Function not activated in SAP Gateway\n- Missing authorization for function module\n- Incorrect function import name';
			}
			if (sapCode.includes('TYPE_MISMATCH') || innererror?.type === 'Type Mismatch') {
				hints +=
					"\n\nThe data type provided does not match the expected type in SAP.\n\nCommon fixes:\n- Check field types in $metadata\n- Ensure numbers are not quoted as strings\n- Verify date/time format (e.g., datetime'2024-01-15T10:30:00')\n- Check GUID format (e.g., guid'xxx-xxx-xxx')";
			}
			if (innererror?.type === 'Mandatory Parameter Missing' || sapCode.includes('MANDATORY')) {
				hints +=
					'\n\nA required field is missing from your request.\n\nCheck:\n- Review $metadata for mandatory fields (Nullable="false")\n- Ensure all key fields are provided\n- Verify entity structure matches OData service definition';
			}
			if (byStatus) {
				hints += byStatus.hints;
			} else if (!hints) {
				hints =
					'\n\nThis is a SAP-specific error. Check SAP Gateway error logs:\n- Transaction: /IWFND/ERROR_LOG\n- Transaction: /IWFND/GW_CLIENT (for testing)\n\nError details may provide more context in SAP system logs.';
			}
			fail(
				isBapiError
					? `SAP Function Error: ${sapMessage || 'BAPI not available'}`
					: `SAP Error (${sapCode}): ${sapMessage || sanitizedMessage}`,
				statusCode,
				hints,
				sapCode,
			);
		}

		// Handle connection/network errors, only without an HTTP status: a status
		// is the answer of a server and gets its hint below. n8n's message for a
		// 504 is "Gateway timed out - perhaps try again later?", and a 504 can
		// carry ETIMEDOUT; both must get the 504 hint, not the timeout one
		const errorMessage = sanitizedMessage.toLowerCase();
		const noStatus = statusCode === undefined;
		if (
			noStatus &&
			(failure.networkCode === 'ECONNREFUSED' ||
				errorMessage.includes('econnrefused') ||
				errorMessage.includes('connection refused'))
		) {
			fail(
				'Connection Refused - Cannot reach SAP system',
				statusCode,
				'\n\nThe SAP system refused the connection.\n\nHow to fix:\n1. Verify the Host URL in your credential settings\n2. Check if SAP system is running\n3. Verify firewall allows connection to SAP port (443, 8000, 8001)\n\nTest connectivity:\n- Try accessing the SAP URL in a browser\n- Check with your network administrator',
			);
		}

		if (
			noStatus &&
			(failure.networkCode === 'ETIMEDOUT' ||
				errorMessage.includes('etimedout') ||
				errorMessage.includes('timeout') ||
				errorMessage.includes('timed out'))
		) {
			fail(
				'Connection Timeout - SAP system not responding',
				statusCode,
				'\n\nThe request timed out waiting for SAP response.\n\nHow to fix:\n1. Check SAP system availability\n2. Reduce Batch Size or the number of expanded navigation properties\n3. Check network latency to SAP system',
			);
		}

		if (
			noStatus &&
			(failure.networkCode === 'ENOTFOUND' ||
				errorMessage.includes('enotfound') ||
				errorMessage.includes('getaddrinfo'))
		) {
			fail(
				'Host Not Found - Invalid SAP hostname',
				statusCode,
				'\n\nCannot resolve the SAP hostname.\n\nHow to fix:\n1. Check the Host URL in your credential settings\n2. Verify the hostname is correct and accessible\n3. Check DNS configuration\n4. Try using IP address instead of hostname',
			);
		}

		if (byStatus) {
			fail(byStatus.title, statusCode, byStatus.hints);
		}

		// Generic error - also attach status code if available
		// Only whitelisted fields are forwarded; the raw error carries the
		// request config including credentials
		const apiError = new NodeApiError(
			node,
			{
				...toSafeErrorPayload(failure),
				message: sanitizeErrorMessage(
					withServerMessage(sanitizedMessage),
					undefined,
					context.apiKeyHeader,
				),
				description: sanitizeErrorMessage(
					`${description}${furtherMessages}`,
					MAX_DESCRIPTION_LENGTH,
					context.apiKeyHeader,
				),
			},
			{
				// n8n otherwise replaces the supplied body message with its own
				// generic HTTP-status title (for example for 409).
				message:
					failure.sapMessage || failure.upstreamMessage || failure.upstreamErrorCode
						? sanitizeErrorMessage(
								withServerMessage(sanitizedMessage),
								undefined,
								context.apiKeyHeader,
							)
						: undefined,
				itemIndex: context.itemIndex,
			},
		);
		// Extra fields for callers that inspect the error; Object.assign keeps the error instance and needs no cast
		throw Object.assign(apiError, {
			...(statusCode ? { httpStatusCode: statusCode } : {}),
			...(sapMessages ? { sapMessages: maskSapMessages(sapMessages, context.apiKeyHeader) } : {}),
		});
	}

	/**
	 * Handle validation errors
	 */
	static handleValidationError(message: string, node: INode, itemIndex?: number): never {
		throw new NodeOperationError(node, message, {
			itemIndex,
		});
	}
}

import type { INode, NodeApiError } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { ODataErrorHandler } from '../helpers/ErrorHandler';
import { buildSecureUrl, validateEntityKey, sanitizeErrorMessage } from '../helpers/SecurityUtils';

const mockNode = {
	id: 'test-node-id',
	name: 'SAP OData',
	type: 'n8n-nodes-sap-odata.sapOData',
	typeVersion: 1,
	position: [0, 0] as [number, number],
	parameters: {},
} as INode;

describe('SecurityUtils', () => {
	describe('buildSecureUrl', () => {
		it('should build URL from host, service path and resource', () => {
			const url = buildSecureUrl(
				'https://sap.example.com',
				'/sap/opu/odata/sap/API/',
				'ProductSet',
				mockNode,
			);
			expect(url).toBe('https://sap.example.com/sap/opu/odata/sap/API/ProductSet');
		});

		it('should handle trailing slashes and double slashes', () => {
			const url = buildSecureUrl('https://sap.example.com/', '/sap/opu/', '/Products', mockNode);
			const path = new URL(url).pathname;
			expect(path).not.toContain('//');
		});

		it('should reject non-http protocols', () => {
			expect(() => buildSecureUrl('ftp://sap.example.com', '/sap/', 'Products', mockNode)).toThrow(
				NodeOperationError,
			);
		});

		it('should strip path traversal sequences', () => {
			const url = buildSecureUrl('https://sap.example.com', '../etc/passwd', 'Products', mockNode);
			expect(url).not.toContain('..');
		});

		it('should throw NodeOperationError for invalid URLs', () => {
			expect(() => buildSecureUrl('not-a-url', '/sap/', 'Products', mockNode)).toThrow(
				NodeOperationError,
			);
		});
	});

	describe('validateEntityKey', () => {
		it('should accept simple string keys', () => {
			expect(() => validateEntityKey("'0500000001'", mockNode)).not.toThrow();
		});

		it('should accept numeric keys', () => {
			expect(() => validateEntityKey('123', mockNode)).not.toThrow();
		});

		it('should accept composite keys', () => {
			expect(() => validateEntityKey("OrderID='100',ItemID='10'", mockNode)).not.toThrow();
		});

		it('should accept GUID keys', () => {
			expect(() =>
				validateEntityKey("guid'12345678-1234-1234-1234-123456789abc'", mockNode),
			).not.toThrow();
		});
	});

	describe('sanitizeErrorMessage', () => {
		it('should remove sensitive patterns from error messages', () => {
			const result = sanitizeErrorMessage('Error connecting to https://user:password@sap.com/api');
			expect(result).not.toContain('password');
		});

		it('should handle empty strings', () => {
			expect(sanitizeErrorMessage('')).toBe('');
		});

		it('should handle messages without sensitive data', () => {
			const msg = 'Entity not found';
			expect(sanitizeErrorMessage(msg)).toBe(msg);
		});
	});
});

describe('ODataErrorHandler', () => {
	describe('handleApiError', () => {
		// The hint must match the retry rule in ApiClient: reads retry on
		// 502, 503 and 504, writes on 429 only
		it.each([503, 504])('should state the read and write retry rule for %i', (status) => {
			const error = Object.assign(new Error(`Request failed with status code ${status}`), {
				httpCode: String(status),
			});
			let description = '';
			try {
				ODataErrorHandler.handleApiError(error, mockNode, {
					operation: 'PATCH',
					resource: 'ProductSet',
				});
			} catch (thrown) {
				description = String((thrown as NodeApiError).description);
			}
			expect(description).toContain(
				'503 and 504 are retried automatically for reads; writes are retried on 429 only, so a failed write was not repeated',
			);
			expect(description).not.toContain('PUT and DELETE');
		});

		const thrownBy = (
			error: Error,
			context: Parameters<typeof ODataErrorHandler.handleApiError>[2],
		) => {
			try {
				ODataErrorHandler.handleApiError(error, mockNode, context);
			} catch (thrown) {
				return thrown as NodeApiError;
			}
			throw new Error('handleApiError did not throw');
		};

		it.each([
			[412, 'ETag Mismatch'],
			[428, 'ETag Required'],
		])('points a %i on a write to Options > ETag', (status, title) => {
			const error = Object.assign(new Error(`Request failed with status code ${status}`), {
				httpCode: String(status),
			});
			const thrown = thrownBy(error, { operation: 'PATCH', resource: "Customers('C1')" });
			expect(thrown.message).toContain(title);
			expect(String(thrown.description)).toContain('Options > ETag');
		});

		it('names the missing entity when its key property ends in Key', () => {
			const error = Object.assign(new Error('Request failed with status code 404'), {
				httpCode: '404',
			});
			const thrown = thrownBy(error, { operation: 'GET', resource: "ProductSet(ProductKey='A1')" });
			expect(thrown.description).toContain(
				"The entity with key ProductKey='A1' does not exist in ProductSet",
			);
		});

		it('masks the API key header name configured on the credential', () => {
			const error = new Error('Gateway rejected MyGatewayKey: leak-me');
			expect(thrownBy(error, {}).message).toContain('MyGatewayKey: leak-me');
			expect(thrownBy(error, { apiKeyHeader: 'MyGatewayKey' }).message).toContain(
				'MyGatewayKey: [REDACTED]',
			);
		});

		it("gives a 504 with n8n's timeout message the 504 hint, not the connection timeout", () => {
			const error = Object.assign(new Error('Gateway timed out - perhaps try again later?'), {
				httpCode: '504',
			});
			const thrown = thrownBy(error, { operation: 'GET', resource: 'ProductSet' });
			expect(thrown.message).toContain('Service Temporarily Unavailable');
			expect(thrown.message).not.toContain('Connection Timeout');
			expect(thrown.description).toContain('503 and 504 are retried automatically for reads');
		});

		it('still reads a timeout from the message when no HTTP status came back', () => {
			const error = new Error('Request timed out after 300000ms');
			const thrown = thrownBy(error, { operation: 'GET', resource: 'ProductSet' });
			expect(thrown.message).toContain('Connection Timeout');
		});

		it('names the SAP text of an XML 403 for a wrong or inactive service', () => {
			const error = Object.assign(new Error('Request failed with status code 403'), {
				httpCode: '403',
				response: {
					status: 403,
					data: '<?xml version="1.0" encoding="utf-8"?><error xmlns="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"><code>/IWFND/MED/170</code><message xml:lang="en">No service found for namespace \'\', name \'ZFOO_SRV\', version \'0001\'</message></error>',
				},
			});
			const thrown = thrownBy(error, { operation: 'GET', resource: '/$metadata' });
			expect(thrown.message).toContain('No service found');
			expect(thrown.message).not.toContain('Missing SAP Authorizations');
		});
	});
});

// An HTTP status is the answer of a server: a network code on the same error
// does not turn it into a connection problem
describe('network codes next to an HTTP status', () => {
	const thrownBy = (error: Error): NodeApiError => {
		try {
			ODataErrorHandler.handleApiError(error, mockNode, { operation: 'GET', resource: 'X' });
		} catch (thrown) {
			return thrown as NodeApiError;
		}
		throw new Error('handleApiError did not throw');
	};

	it('gives a 504 that carries ETIMEDOUT the 504 hint', () => {
		const error = Object.assign(new Error('Gateway timed out'), {
			httpCode: '504',
			code: 'ETIMEDOUT',
		});
		expect(thrownBy(error).message).toContain('Service Temporarily Unavailable');
	});

	it('gives a 503 that carries ECONNREFUSED the 503 hint', () => {
		const error = Object.assign(new Error('Service unavailable'), {
			httpCode: '503',
			code: 'ECONNREFUSED',
		});
		expect(thrownBy(error).message).toContain('Service Temporarily Unavailable');
	});

	it.each([
		['ETIMEDOUT', 'Connection Timeout'],
		['ECONNREFUSED', 'Connection Refused'],
		['ENOTFOUND', 'Host Not Found'],
	])('still names %s without a status', (code, title) => {
		const error = Object.assign(new Error(`connect ${code}`), { code });
		expect(thrownBy(error).message).toContain(title);
	});
});

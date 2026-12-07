import { UserError } from '@n8n/errors';

import {
	assertHeaderByteStrings,
	CREDENTIAL_HEADER_CHARACTER_MESSAGE,
	ensureUrlPathSuffix,
	rethrowCredentialHeaderTypeError,
} from '../request';

describe('ensureUrlPathSuffix', () => {
	it('appends the suffix when the path is missing it', () => {
		expect(ensureUrlPathSuffix('https://dashscope-intl.aliyuncs.com', '/compatible-mode/v1')).toBe(
			'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
		);
	});

	it('returns the base URL unchanged, not a re-serialized equivalent, when the suffix is already present', () => {
		// The default HTTPS port is dropped when a URL is re-serialized via `new URL(...).toString()`,
		// so this distinguishes an early return of `baseURL` from returning `url.toString()`.
		const baseURL = 'https://example.com:443/compatible-mode/v1';

		expect(ensureUrlPathSuffix(baseURL, '/compatible-mode/v1')).toBe(baseURL);
	});

	it('strips a trailing stripSuffix before appending the suffix', () => {
		expect(
			ensureUrlPathSuffix('https://api.minimax.io/v1', '/anthropic/v1', { stripSuffix: '/v1' }),
		).toBe('https://api.minimax.io/anthropic/v1');
	});

	it('appends the suffix without stripping when stripSuffix does not match the path end', () => {
		expect(ensureUrlPathSuffix('https://x.com/foo', '/anthropic/v1', { stripSuffix: '/v1' })).toBe(
			'https://x.com/foo/anthropic/v1',
		);
	});

	it('throws on an invalid URL, matching the underlying URL constructor', () => {
		expect(() => ensureUrlPathSuffix('not-a-url', '/v1')).toThrow();
	});
});

describe('assertHeaderByteStrings', () => {
	it('accepts Latin-1 header names and values, including code unit 255', () => {
		expect(() =>
			assertHeaderByteStrings({ Authorization: 'Bearer key\u00ff', 'X-Name': 'value' }),
		).not.toThrow();
		expect(() =>
			assertHeaderByteStrings([
				['Authorization', 'Bearer key'],
				['X-Name', 'value'],
			]),
		).not.toThrow();
		expect(() =>
			assertHeaderByteStrings(new Headers({ Authorization: 'Bearer key' })),
		).not.toThrow();
	});

	it.each([
		['a trailing narrow no-break space', { Authorization: 'sk-test\u202f' }],
		['a word joiner', { 'x-api-key': '\u2060key' }],
		['a non-Latin letter in the value', { 'api-key': 'key\u044f' }],
		['a non-Latin letter in the name', { 'X-\u044f': 'value' }],
		['code unit 256', { Authorization: 'key\u0100' }],
	])('rejects %s', (_label, headers) => {
		expect(() => assertHeaderByteStrings(headers)).toThrow(UserError);
		try {
			assertHeaderByteStrings(headers);
		} catch (error) {
			expect(error).toMatchObject({
				message: CREDENTIAL_HEADER_CHARACTER_MESSAGE,
				shouldReport: false,
			});
		}
	});

	it('rejects a non-Latin-1 value stored on a Headers-like object', () => {
		const headers = {
			forEach(visit: (value: string, name: string) => void) {
				visit('sk-test\u202f', 'Authorization');
			},
		};

		expect(() => assertHeaderByteStrings(headers as unknown as Headers)).toThrow(UserError);
	});

	it('ignores an undefined header value', () => {
		expect(() => assertHeaderByteStrings({ 'X-Empty': undefined })).not.toThrow();
	});
});

describe('rethrowCredentialHeaderTypeError', () => {
	it('replaces undici ByteString TypeError with a non-reportable user error', () => {
		const error = new TypeError(
			'Cannot convert argument to a ByteString because the character at index 7 has a value of 8239 which is greater than 255.',
		);

		expect(() => rethrowCredentialHeaderTypeError(error)).toThrow(UserError);
		try {
			rethrowCredentialHeaderTypeError(error);
		} catch (caught) {
			expect(caught).toMatchObject({
				message: CREDENTIAL_HEADER_CHARACTER_MESSAGE,
				shouldReport: false,
			});
		}
	});

	it('leaves other errors unchanged', () => {
		const error = new TypeError('fetch failed');

		expect(() => rethrowCredentialHeaderTypeError(error)).not.toThrow();
	});
});

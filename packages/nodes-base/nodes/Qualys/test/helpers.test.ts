import type { INodeProperties } from 'n8n-workflow';

import { properties } from '../actions/description';
import { getCollectionEntries } from '../actions/shared/collections';
import {
	extractRecords,
	flattenDetections,
	resolveRecordLimit,
	takeRecordsFromPage,
} from '../actions/shared/records';
import { describeTokenFailure } from '../transport/token';
import {
	REDACTED,
	buildBaseUrl,
	derivePlatformUrl,
	redactSecretsInText,
	resolveHosts,
	sanitizeForError,
} from '../transport';
import { resolveGateway } from '../transport/hosts';

describe('Qualys hosts', () => {
	it('should resolve both hosts from a known platform', () => {
		expect(resolveHosts({ pod: 'eu2' })).toEqual({
			gateway: 'https://gateway.qg2.apps.qualys.eu',
			platform: 'https://qualysapi.qg2.apps.qualys.eu',
		});
	});

	it('should assume HTTPS for a bare custom host', () => {
		expect(buildBaseUrl('gateway.example.com/')).toBe('https://gateway.example.com');
	});

	it('should refuse a custom URL that does not use HTTPS', () => {
		expect(() => buildBaseUrl('http://gateway.example.com')).toThrow('must use HTTPS');
		expect(() =>
			resolveHosts({ pod: 'custom', platformUrl: 'http://qualysapi.example.com' }),
		).toThrow('must use HTTPS');
	});

	it('should derive the platform host from a custom gateway, whatever its case', () => {
		expect(derivePlatformUrl('GATEWAY.QG1.APPS.QUALYS.COM')).toBe('https://qualysapi.qualys.com');
		expect(derivePlatformUrl('gateway.qg9.apps.qualys.com')).toBe(
			'https://qualysapi.qg9.apps.qualys.com',
		);
	});

	it('should ask for the platform URL when it cannot be derived', () => {
		expect(() => derivePlatformUrl('api.example.com')).toThrow('Enter the Platform API Base URL');
		expect(() => resolveHosts({ pod: 'custom' })).toThrow('Platform API Base URL');
	});

	it('should use a custom platform URL without a gateway', () => {
		expect(resolveHosts({ pod: 'custom', platformUrl: 'qualysapi.example.com' })).toEqual({
			gateway: '',
			platform: 'https://qualysapi.example.com',
		});
	});

	it('should resolve the token gateway without the platform URL', () => {
		expect(resolveGateway({ pod: 'custom', baseUrl: 'api.example.com' })).toBe(
			'https://api.example.com',
		);
	});
});

describe('Qualys error redaction', () => {
	it('should mask credentials in free text', () => {
		const text = redactSecretsInText(
			'Authorization: Bearer abc.def body client_secret=s3cret&password=pw token=eyJa.eyJb.c',
		);

		expect(text).not.toContain('abc.def');
		expect(text).not.toContain('s3cret');
		expect(text).not.toContain('pw');
		expect(text).toContain(`client_secret=${REDACTED}`);
	});

	it('should keep a shared object that is not circular', () => {
		const shared = { code: 'X' };
		const cyclic: Record<string, unknown> = { name: 'loop' };
		cyclic.self = cyclic;

		expect(sanitizeForError({ a: shared, b: shared, cyclic })).toEqual({
			a: { code: 'X' },
			b: { code: 'X' },
			cyclic: { name: 'loop', self: '[circular]' },
		});
	});

	it('should mask the client secret in a token endpoint failure', () => {
		expect(describeTokenFailure('Rejected secret top-secret', 401, 'top-secret')).toBe(
			`Rejected secret ${REDACTED}`,
		);
		expect(describeTokenFailure('', 503)).toBe('HTTP 503');
		expect(describeTokenFailure('x'.repeat(600), 400)).toHaveLength(501);
	});
});

describe('Qualys records', () => {
	it('should read records at the declared path, and nothing when the path is missing', () => {
		const body = { OUT: { HOST_LIST: { HOST: { ID: 1 } } }, data: [{ ID: 2 }] };

		expect(extractRecords(body, 'OUT.HOST_LIST.HOST')).toEqual([{ ID: 1 }]);
		expect(extractRecords(body, 'OUT.MISSING')).toEqual([]);
	});

	it('should emit one item per detection with the host fields', () => {
		const hosts = [
			{ ID: 1, DETECTION_LIST: { DETECTION: [{ QID: 10 }, { QID: 11 }] } },
			{ ID: 2, DETECTION_LIST: { DETECTION: { QID: 12 } } },
			{ ID: 3 },
		];

		expect(flattenDetections(hosts)).toEqual([
			{ ID: 1, QID: 10 },
			{ ID: 1, QID: 11 },
			{ ID: 2, QID: 12 },
			{ ID: 3 },
		]);
	});

	it('should apply the limit across pages', () => {
		expect(resolveRecordLimit(0, false)).toBeNull();
		expect(resolveRecordLimit(5, true)).toBe(Number.POSITIVE_INFINITY);

		const first = takeRecordsFromPage([1, 2, 3], 5);
		expect(first).toEqual({ records: [1, 2, 3], nextCount: 2 });
		expect(takeRecordsFromPage([4, 5, 6], first.nextCount)).toEqual({
			records: [4, 5],
			nextCount: 0,
		});
	});
});

describe('Qualys collections', () => {
	const rows = [{ name: 'Param', value: '1' }];

	it.each([
		['an array', { extraParameters: rows }],
		['a nested object', { extraParameters: { extraParameters: rows } }],
		['an object with another key', { extraParameters: { other: rows } }],
	])('should read the entries from %s', (_shape, value) => {
		expect(getCollectionEntries(value, 'extraParameters')).toEqual(rows);
	});

	it('should return no entries when the collection is empty', () => {
		expect(getCollectionEntries({}, 'extraParameters')).toEqual([]);
		expect(getCollectionEntries(undefined, 'extraParameters')).toEqual([]);
	});
});

describe('Qualys node description', () => {
	it('should default every operation dropdown to an operation it offers', () => {
		const dropdowns = properties.filter(
			(property: INodeProperties) => property.name === 'operation',
		);

		expect(dropdowns.length).toBeGreaterThan(0);
		for (const dropdown of dropdowns) {
			const values = (dropdown.options ?? []).map((option) =>
				'value' in option ? option.value : undefined,
			);
			expect(values).toContain(dropdown.default);
		}
	});
});

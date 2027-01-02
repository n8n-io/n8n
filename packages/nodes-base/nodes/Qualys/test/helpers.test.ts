import { OPERATIONS } from '../actions/operations';
import { buildParameters, resolveBatchSize, validateParameters } from '../actions/query';
import { extractRecords, flattenDetections } from '../actions/records';
import { Qualys } from '../Qualys.node';
import { redactSecrets } from '../transport/errors';
import {
	buildBaseUrl,
	derivePlatformUrl,
	resolveGateway,
	resolvePlatform,
} from '../transport/hosts';
import { describeTokenFailure } from '../transport/token';

describe('Qualys hosts', () => {
	it('should resolve both hosts from a known platform', () => {
		expect(resolveGateway({ pod: 'eu2' })).toBe('https://gateway.qg2.apps.qualys.eu');
		expect(resolvePlatform({ pod: 'eu2' })).toBe('https://qualysapi.qg2.apps.qualys.eu');
	});

	it('should assume HTTPS for a bare custom host', () => {
		expect(buildBaseUrl('gateway.example.com/')).toBe('https://gateway.example.com');
	});

	it('should refuse a custom URL that does not use HTTPS', () => {
		expect(() => buildBaseUrl('http://gateway.example.com')).toThrow('must use HTTPS');
		expect(() =>
			resolvePlatform({ pod: 'custom', platformUrl: 'http://qualysapi.example.com' }),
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
		expect(() => resolvePlatform({ pod: 'custom' })).toThrow('Platform API Base URL');
	});

	it('should use a custom platform URL without a gateway', () => {
		expect(resolvePlatform({ pod: 'custom', platformUrl: 'qualysapi.example.com' })).toBe(
			'https://qualysapi.example.com',
		);
	});

	it('should resolve the token gateway without the platform URL', () => {
		expect(resolveGateway({ pod: 'custom', baseUrl: 'api.example.com' })).toBe(
			'https://api.example.com',
		);
	});
});

describe('Qualys error redaction', () => {
	it('should mask credentials in free text', () => {
		expect(
			redactSecrets('Bearer abc.def client_secret=s3cret&password=pw token=x eyJa.eyJb.c'),
		).toBe(
			'Bearer [redacted] client_secret=[redacted]&password=[redacted] token=[redacted] [redacted]',
		);
		expect(redactSecrets('x'.repeat(3000))).toHaveLength(2001);
	});

	it('should describe a rejected token request without the client secret', () => {
		expect(describeTokenFailure('Rejected top-secret', 401, 'top-secret')).toBe(
			'Rejected [redacted]',
		);
		expect(describeTokenFailure({ message: 'No access' }, 401, '')).toBe('No access');
		expect(describeTokenFailure('', 503, 'top-secret')).toBe('HTTP 503');
	});
});

describe('Qualys query', () => {
	it.each([
		{ batchSize: 1000, limit: 50, expected: 50 },
		{ batchSize: 10, limit: 50, expected: 10 },
		{ batchSize: 0, limit: 50, expected: 50 },
		{ batchSize: 1000, limit: Number.POSITIVE_INFINITY, expected: 1000 },
		{ batchSize: 0, limit: Number.POSITIVE_INFINITY, expected: 0 },
	])(
		'should request $expected records for Batch Size $batchSize and Limit $limit',
		({ batchSize, limit, expected }) => {
			expect(resolveBatchSize(batchSize, limit)).toBe(expected);
		},
	);

	it('should drop empty fields, convert booleans and add extra parameters', () => {
		expect(
			buildParameters({
				ids: '',
				ips: '10.0.0.1',
				show_tags: true,
				show_igs: false,
				extraParameters: { extraParameters: [{ name: 'Param', value: '1' }, { name: '' }] },
			}),
		).toEqual({ ips: '10.0.0.1', show_tags: 1, show_igs: 0, Param: '1' });
	});

	it('should report parameters that Qualys does not accept together', () => {
		expect(validateParameters({ ag_ids: '1', ag_titles: 'A' })).toContain('does not accept');
		expect(validateParameters({ qds_min: '5' })).toContain('"show_qds"');
		expect(validateParameters({ ag_ids: '1' })).toBeUndefined();
	});
});

describe('Qualys records', () => {
	it('should read records at the declared path, and nothing when the path is missing', () => {
		const body = { OUT: { HOST_LIST: { HOST: [{ ID: 1 }] } } };

		expect(extractRecords(body, { recordPath: 'OUT.HOST_LIST.HOST' })).toEqual([{ ID: 1 }]);
		expect(extractRecords(body, { recordPath: 'OUT.MISSING' })).toEqual([]);
	});

	it.each([
		{ idSet: { ID: 7 }, ids: [7] },
		{ idSet: { ID: [1, 9], ID_RANGE: ['3-5'] }, ids: [1, 3, 4, 5, 9] },
		{ idSet: { ID_RANGE: ['3-4', '8-9'] }, ids: [3, 4, 8, 9] },
		{ idSet: null, ids: [] },
	])('should emit one item per ID in the ID set $idSet', ({ idSet, ids }) => {
		const records = extractRecords(
			{ OUT: { ID_SET: idSet } },
			{ recordPath: 'OUT.HOST_LIST.HOST', idSetPath: 'OUT.ID_SET' },
		);

		expect(records).toEqual(ids.map((ID) => ({ ID })));
	});

	it('should emit one item per detection with the host fields', () => {
		const hosts = [
			{ ID: 1, DETECTION_LIST: { DETECTION: [{ QID: 10 }, { QID: 11 }] } },
			{ ID: 2, DETECTION_LIST: null },
			{ ID: 3 },
		];

		expect(flattenDetections(hosts)).toEqual([
			{ ID: 1, QID: 10 },
			{ ID: 1, QID: 11 },
			{ ID: 2 },
			{ ID: 3 },
		]);
	});
});

describe('Qualys node description', () => {
	it('should have an endpoint and an Additional Fields collection for each operation', () => {
		const { properties } = new Qualys().description;
		const operations = properties.find(({ name }) => name === 'operation')?.options ?? [];

		expect(operations.map((option) => 'value' in option && option.value)).toEqual(
			Object.keys(OPERATIONS),
		);
		for (const [operation, { optionsProperty }] of Object.entries(OPERATIONS)) {
			const collection = properties.find(({ name }) => name === optionsProperty);
			expect(collection?.displayOptions?.show?.operation).toEqual([operation]);
		}
	});
});

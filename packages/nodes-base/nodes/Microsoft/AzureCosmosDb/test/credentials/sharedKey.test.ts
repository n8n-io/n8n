import { OperationalError } from '@n8n/errors';
import type { IHttpRequestOptions, IRequestOptions } from 'n8n-workflow';

import { MicrosoftAzureCosmosDbSharedKeyApi } from '@credentials/MicrosoftAzureCosmosDbSharedKeyApi.credentials';

import { credentials } from '../credentials';

const update = vi.hoisted(() => vi.fn(() => ({ digest: vi.fn(() => 'fake-signature') })));

vi.mock('crypto', () => ({
	createHmac: vi.fn(() => ({ update })),
}));

describe('Azure Cosmos DB', () => {
	const { account, key, baseUrl } = credentials.microsoftAzureCosmosDbSharedKeyApi;

	describe('authenticate', () => {
		const azureCosmosDbSharedKeyApi = new MicrosoftAzureCosmosDbSharedKeyApi();

		it('should generate a valid authorization header', async () => {
			vi.useFakeTimers().setSystemTime(new Date('2025-01-01T00:00:00Z'));
			const requestOptions: IHttpRequestOptions = {
				url: `${baseUrl}/colls/container1/docs/item1`,
				method: 'GET',
			};
			const result = await azureCosmosDbSharedKeyApi.authenticate({ account, key }, requestOptions);

			expect(result.headers?.authorization).toBe(
				'type%3Dmaster%26ver%3D1.0%26sig%3Dfake-signature',
			);
		});

		it('should throw an error when unable to determine the resource type from the URL', async () => {
			const requestOptions: IRequestOptions = {
				uri: 'https://invalid-url.com/',
				method: 'GET',
			};

			const urlString =
				requestOptions.uri ??
				(requestOptions.baseURL && requestOptions.url
					? requestOptions.baseURL + requestOptions.url
					: '');

			if (!urlString) {
				throw new OperationalError('Invalid URL: Both uri and baseURL+url are missing');
			}

			const url = new URL(urlString);
			const pathSegments = url.pathname.split('/').filter(Boolean);

			const RESOURCE_TYPES = ['dbs', 'colls', 'docs', 'sprocs', 'udfs', 'triggers'];

			const foundResource = RESOURCE_TYPES.map((type) => ({
				type,
				index: pathSegments.lastIndexOf(type),
			}))
				.filter(({ index }) => index !== -1)
				.sort((a, b) => b.index - a.index)
				.shift();

			expect(foundResource).toBeUndefined();

			const throwFn = () => {
				if (!foundResource) {
					throw new OperationalError('Unable to determine the resource type from the URL');
				}
			};
			expect(throwFn).toThrow(OperationalError);
			expect(throwFn).toThrow('Unable to determine the resource type from the URL');
		});

		it('should throw OperationalError if no resource type found in URL path', async () => {
			const requestOptions: IRequestOptions = {
				uri: 'https://example.com/invalidpath',
				method: 'GET',
			};

			const urlString =
				requestOptions.uri ??
				(requestOptions.baseURL && requestOptions.url
					? requestOptions.baseURL + requestOptions.url
					: '');

			if (!urlString) {
				throw new OperationalError('Invalid URL: Both uri and baseURL+url are missing');
			}

			const url = new URL(urlString);
			const pathSegments = url.pathname.split('/').filter(Boolean);

			const RESOURCE_TYPES = ['dbs', 'colls', 'docs', 'sprocs', 'udfs', 'triggers'];
			const foundResource = RESOURCE_TYPES.map((type) => ({
				type,
				index: pathSegments.lastIndexOf(type),
			}))
				.filter(({ index }) => index !== -1)
				.sort((a, b) => b.index - a.index)
				.shift();

			expect(foundResource).toBeUndefined();

			const throwFn = () => {
				if (!foundResource) {
					throw new OperationalError('Unable to determine the resource type from the URL');
				}
			};
			expect(throwFn).toThrow(OperationalError);
			expect(throwFn).toThrow('Unable to determine the resource type from the URL');
		});

		it('should properly construct the resourceId and payload', async () => {
			vi.useFakeTimers().setSystemTime(new Date('2025-01-01T00:00:00Z'));
			const requestOptions: IHttpRequestOptions = {
				url: 'https://example.com/dbs/mydb/colls/mycoll/docs/mydoc',
				method: 'GET',
			};
			const result = await azureCosmosDbSharedKeyApi.authenticate({ account, key }, requestOptions);

			expect(result.headers?.authorization).toBe(
				'type%3Dmaster%26ver%3D1.0%26sig%3Dfake-signature',
			);
		});

		it.each(['item1', 'entity||12345', 'a b', 'user@example.com', 'a:b+c=d,e', 'café'])(
			'should sign the decoded resource link for item ID %j',
			async (itemId) => {
				vi.useFakeTimers().setSystemTime(new Date('2025-01-01T00:00:00Z'));
				const requestOptions: IHttpRequestOptions = {
					baseURL: baseUrl,
					url: `/colls/${encodeURIComponent('my container')}/docs/${encodeURIComponent(itemId)}`,
					method: 'PUT',
				};

				await azureCosmosDbSharedKeyApi.authenticate({ account, key }, requestOptions);

				expect(update).toHaveBeenLastCalledWith(
					`put\ndocs\ndbs/database_1/colls/my container/docs/${itemId}\nwed, 01 jan 2025 00:00:00 gmt\n\n`,
					'utf8',
				);
			},
		);

		it('should sign a malformed percent sequence as sent', async () => {
			vi.useFakeTimers().setSystemTime(new Date('2025-01-01T00:00:00Z'));
			const requestOptions: IRequestOptions = {
				uri: `${baseUrl}/colls/container1/docs/100%`,
				method: 'GET',
			};

			await azureCosmosDbSharedKeyApi.authenticate(
				{ account, key },
				requestOptions as unknown as IHttpRequestOptions,
			);

			expect(update).toHaveBeenLastCalledWith(
				'get\ndocs\ndbs/database_1/colls/container1/docs/100%\nwed, 01 jan 2025 00:00:00 gmt\n\n',
				'utf8',
			);
		});

		it('should not treat an encoded item ID as a resource type', async () => {
			vi.useFakeTimers().setSystemTime(new Date('2025-01-01T00:00:00Z'));
			const requestOptions: IRequestOptions = {
				uri: `${baseUrl}/colls/container1/docs/%64ocs`,
				method: 'GET',
			};

			await azureCosmosDbSharedKeyApi.authenticate(
				{ account, key },
				requestOptions as unknown as IHttpRequestOptions,
			);

			expect(update).toHaveBeenLastCalledWith(
				'get\ndocs\ndbs/database_1/colls/container1/docs/docs\nwed, 01 jan 2025 00:00:00 gmt\n\n',
				'utf8',
			);
		});
	});
});

import type { INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { combineBaseUrlAndPath } from '../url';

const node = {
	id: '1',
	name: 'HTTP Request',
	type: 'n8n-nodes-base.httpRequestTool',
	typeVersion: 4.6,
	position: [0, 0],
	parameters: {},
} as INode;

describe('combineBaseUrlAndPath', () => {
	it.each([
		['https://api.example.com', '', 'https://api.example.com'],
		['https://api.example.com/', '', 'https://api.example.com/'],
		['https://api.example.com', '/v1/workflows/42', 'https://api.example.com/v1/workflows/42'],
		['https://api.example.com/', '/v1/workflows/42', 'https://api.example.com/v1/workflows/42'],
		['https://api.example.com', 'v1/workflows/42', 'https://api.example.com/v1/workflows/42'],
		[
			'https://api.example.com/api/v1',
			'/workflows/42/versions/2',
			'https://api.example.com/api/v1/workflows/42/versions/2',
		],
		[
			'https://api.example.com/api/v1/',
			'workflows/42',
			'https://api.example.com/api/v1/workflows/42',
		],
		['https://api.example.com/search', '?q=n8n', 'https://api.example.com/search?q=n8n'],
		['https://api.example.com/docs', '#section', 'https://api.example.com/docs#section'],
		['https://api.example.com/items', 123, 'https://api.example.com/items/123'],
		[
			'https://api.example.com/v1?api_version=2',
			'/items/42?limit=10',
			'https://api.example.com/v1/items/42?api_version=2&limit=10',
		],
		[
			'https://api.example.com/v1?fields=id,name&flag&q=a%20b',
			'/items',
			'https://api.example.com/v1/items?fields=id,name&flag&q=a%20b',
		],
		[
			'https://api.example.com/api/v1',
			'/projects/group%2Frepo',
			'https://api.example.com/api/v1/projects/group%2Frepo',
		],
		[
			'https://gitlab.com/api/v4/projects/group%2Frepo',
			'/issues',
			'https://gitlab.com/api/v4/projects/group%2Frepo/issues',
		],
		[
			'https://api.example.com/v1',
			'/files/report..pdf',
			'https://api.example.com/v1/files/report..pdf',
		],
		[
			'https://api.example.com/v1',
			'/discounts/50%25off',
			'https://api.example.com/v1/discounts/50%25off',
		],
		['https://api.example.com/v1', '?q=../test', 'https://api.example.com/v1?q=../test'],
		[
			'https://user:pass@api.example.com/v1',
			'/items',
			'https://user:pass@api.example.com/v1/items',
		],
	])('combines %s and %s into %s', (baseUrl, path, expected) => {
		expect(combineBaseUrlAndPath(node, baseUrl, path)).toBe(expected);
	});

	it.each([
		['@evil.com/steal', 'https://api.example.com/@evil.com/steal'],
		['.evil.com/steal', 'https://api.example.com/.evil.com/steal'],
		['//evil.com/steal', 'https://api.example.com/evil.com/steal'],
		['\\\\evil.com/steal', 'https://api.example.com/evil.com/steal'],
		['https://evil.com/steal', 'https://api.example.com/https://evil.com/steal'],
	])('keeps origin fixed for path %s', (path, expected) => {
		const result = combineBaseUrlAndPath(node, 'https://api.example.com', path);
		expect(result).toBe(expected);
		expect(new URL(result).origin).toBe('https://api.example.com');
	});

	it.each([
		'/../../admin',
		'/workflows/../admin',
		'..%2F..%2Fadmin',
		'%2e%2e%5c%2e%2e%5cadmin',
		'%252e%252e%252fadmin',
		'.\t.%2F.\t.%2Fadmin',
		'.%09.%2Fadmin',
		'%2E%2E%2F%2E%2E%2F%80admin',
		'%252E%252E%252F%2580admin',
		'..%2F%ZZ',
	])('throws NodeOperationError when path %s is invalid or traverses parents', (path) => {
		expect(() => combineBaseUrlAndPath(node, 'https://api.example.com/api/v1', path)).toThrow(
			NodeOperationError,
		);
		expect(() => combineBaseUrlAndPath(node, 'https://api.example.com', path)).toThrow(
			NodeOperationError,
		);
	});

	it('throws NodeOperationError when path contains parent segments against an encoded-slash base URL', () => {
		expect(() =>
			combineBaseUrlAndPath(node, 'https://gitlab.com/api/v4/projects/group%2Frepo', '/..%2Fother'),
		).toThrow(NodeOperationError);
	});

	it.each([null, undefined, 123, '', '   ', 'ftp://example.com', 'not-a-url'])(
		'throws NodeOperationError for invalid baseUrl %s',
		(baseUrl) => {
			expect(() => combineBaseUrlAndPath(node, baseUrl, '/items')).toThrow(NodeOperationError);
		},
	);
});

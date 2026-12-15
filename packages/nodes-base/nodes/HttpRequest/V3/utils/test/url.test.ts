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

	it('throws NodeOperationError when path traverses above the base path prefix', () => {
		expect(() =>
			combineBaseUrlAndPath(node, 'https://api.example.com/api/v1', '/../../admin'),
		).toThrow(NodeOperationError);
	});

	it.each([null, undefined, 123, '', '   ', 'ftp://example.com', 'not-a-url'])(
		'throws NodeOperationError for invalid baseUrl %s',
		(baseUrl) => {
			expect(() => combineBaseUrlAndPath(node, baseUrl, '/items')).toThrow(NodeOperationError);
		},
	);
});

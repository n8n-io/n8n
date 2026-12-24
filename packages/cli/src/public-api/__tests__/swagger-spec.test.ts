import fs from 'node:fs';
import path from 'node:path';
import type { OpenAPIV3 } from 'openapi-types';
import yaml from 'yaml';

import {
	copyEndpointUrlPlugin,
	createSwaggerDocument,
	GITBOOK_DISPLAY_NAME_FIELD,
	GITBOOK_PARENT_TAG_FIELD,
	stripGitBookParentTags,
} from '../swagger-spec';

vi.unmock('node:fs');

describe('createSwaggerDocument', () => {
	it('uses the API path relative to the docs origin and keeps the configurable server', () => {
		const specPath = path.resolve(__dirname, '..', 'v1', 'openapi.yml');
		const spec = yaml.parse(fs.readFileSync(specPath, 'utf8')) as OpenAPIV3.Document;

		const document = createSwaggerDocument(spec, '/team/', 'public', 'v1');

		expect(document.servers).toMatchObject([
			{ url: '/team/public/v1' },
			{ url: '{url}/api/v1', variables: { url: { default: 'https://example.com' } } },
		]);
	});
});

describe('copyEndpointUrlPlugin', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('copies the selected server URL and keeps path parameters intact', () => {
		vi.stubGlobal('window', { location: { origin: 'https://n8n.example.org' } });
		let selected = '/team/public/v1';
		const render = copyEndpointUrlPlugin().wrapComponents.CopyToClipboardBtn('button', {
			React: { createElement: (_, props) => props },
			oas3Selectors: {
				selectedServer: () => selected,
				serverEffectiveValue: (server) => server.replace('{url}', 'https://other.example.org'),
			},
		});
		const props = { textToCopy: '/workflows/{workflowId}' };

		expect(render(props)).toMatchObject({
			textToCopy: 'https://n8n.example.org/team/public/v1/workflows/{workflowId}',
		});
		selected = '{url}/api/v1';
		expect(render(props)).toMatchObject({
			textToCopy: 'https://other.example.org/api/v1/workflows/{workflowId}',
		});
	});
});

describe('stripGitBookParentTags', () => {
	test('removes parent tags and keeps child tags, keeping the input unchanged', () => {
		const inputSpecTags = [
			{ name: 'Audit', [GITBOOK_PARENT_TAG_FIELD]: 'InstanceOperations', description: 'Audit' },
			{
				name: 'InstanceOperations',
				[GITBOOK_DISPLAY_NAME_FIELD]: 'Instance operations',
				description: 'Ops',
			},
			{ name: 'Tags', [GITBOOK_PARENT_TAG_FIELD]: 'BuildAndRun', description: 'Tags' },
		];
		const inputSpec = {
			tags: inputSpecTags,
		};

		const originalTags = structuredClone(inputSpecTags);

		const spec = stripGitBookParentTags(inputSpec);

		expect(spec.tags).toEqual([
			{ name: 'Audit', description: 'Audit' },
			{ name: 'Tags', description: 'Tags' },
		]);

		expect(inputSpec.tags).toEqual(originalTags);
	});

	test('keeps the other keys of the spec', () => {
		const spec = stripGitBookParentTags({
			openapi: '3.0.0',
			paths: { '/workflows': {} },
			tags: [
				{ name: 'Workflow', [GITBOOK_PARENT_TAG_FIELD]: 'BuildAndRun' },
				{ name: 'BuildAndRun' },
			],
		});

		expect(spec.openapi).toBe('3.0.0');
		expect(spec.paths).toEqual({ '/workflows': {} });
	});

	test('the built-in openapi.yml has no parent tags and no GitBook parent fields', () => {
		const specPath = path.resolve(__dirname, '..', 'v1', 'openapi.yml');
		const openapiSpec = yaml.parse(fs.readFileSync(specPath, 'utf8')) as {
			tags: Record<string, unknown>[];
		};
		const parentTagNames = new Set(
			openapiSpec.tags
				.map((tag) => tag[GITBOOK_PARENT_TAG_FIELD])
				.filter((name): name is string => typeof name === 'string'),
		);

		const spec = stripGitBookParentTags(openapiSpec);
		const tags = Array.isArray(spec.tags) ? spec.tags : [];

		expect(parentTagNames.size).toBeGreaterThan(0);
		expect(tags.length).toBeGreaterThan(0);
		for (const tag of tags) {
			expect(tag).not.toHaveProperty(GITBOOK_PARENT_TAG_FIELD);
		}
		expect(tags.map((tag) => tag.name).filter((name) => parentTagNames.has(name))).toEqual([]);
	});
});

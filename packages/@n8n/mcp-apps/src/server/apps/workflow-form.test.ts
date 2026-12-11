import { describe, expect, it, vi } from 'vitest';

import { registerWorkflowFormApp } from './workflow-form';
import { RESOURCE_MIME_TYPE, WORKFLOW_FORM_APP_URI } from '../constants';

vi.mock('../resource-loader', () => ({
	loadAppHtml: vi.fn(async (fileName: string) => `<html data-file="${fileName}"></html>`),
}));

describe('registerWorkflowFormApp', () => {
	it('serves the form app HTML with no extra CSP domains', async () => {
		const registerResource = vi.fn();
		registerWorkflowFormApp({ registerResource });

		expect(registerResource).toHaveBeenCalledTimes(1);
		const [name, uri, metadata, read] = registerResource.mock.calls[0] as [
			string,
			string,
			{ mimeType: string; _meta: unknown },
			() => Promise<{ contents: Array<{ uri: string; text: string; _meta: unknown }> }>,
		];
		expect(name).toBe('workflow-form');
		expect(uri).toBe(WORKFLOW_FORM_APP_URI);
		expect(metadata.mimeType).toBe(RESOURCE_MIME_TYPE);
		expect(metadata._meta).toEqual({
			ui: { csp: { resourceDomains: [], connectDomains: [] }, prefersBorder: false },
		});

		const { contents } = await read();
		expect(contents).toHaveLength(1);
		expect(contents[0].uri).toBe(WORKFLOW_FORM_APP_URI);
		expect(contents[0].text).toContain('workflow-form.html');
		expect(contents[0]._meta).toEqual({
			ui: { csp: { resourceDomains: [], connectDomains: [] }, prefersBorder: false },
		});
	});
});

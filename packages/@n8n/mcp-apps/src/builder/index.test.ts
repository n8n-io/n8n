import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';

import { buildMcpAppHtml } from './index';

describe('buildMcpAppHtml', () => {
	it('puts the policy and host script before the unchanged body fragment', () => {
		const fragment =
			'<style>p { margin: 0 }</style><p>$&</p><script>window.mcpApp.onResult(render)</script>';
		const html = buildMcpAppHtml({ id: 'sales', html: fragment });
		const page = new DOMParser().parseFromString(html, 'text/html');
		const policy = page.head.querySelector('meta[http-equiv="Content-Security-Policy"]');
		const script = page.head.querySelector('script');

		expect(policy?.getAttribute('content')?.split('; ')).toEqual(
			expect.arrayContaining([
				"default-src 'none'",
				"script-src 'unsafe-inline'",
				"style-src 'unsafe-inline'",
				"connect-src 'none'",
				"frame-src 'none'",
				"base-uri 'none'",
				"form-action 'none'",
				'img-src data:',
			]),
		);
		expect(policy?.compareDocumentPosition(script!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
		expect(script?.textContent).toContain('mcpApp');
		expect(() => new Script(script!.textContent)).not.toThrow();
		expect(html).toContain(`<body>${fragment}</body>`);
		// The bridge reads its app ID from here.
		expect(page.querySelector('meta[name="n8n-mcp-app"]')?.getAttribute('content')).toBe('sales');
	});

	it('lets the app load images only from its domains', () => {
		const html = buildMcpAppHtml({
			id: 'sales',
			html: '',
			imageDomains: ['a.example.com', 'b.io'],
		});
		const page = new DOMParser().parseFromString(html, 'text/html');
		const policy = page.querySelector('meta[http-equiv="Content-Security-Policy"]');
		expect(policy?.getAttribute('content')?.split('; ')).toEqual(
			expect.arrayContaining([
				"connect-src 'none'",
				'img-src data: https://a.example.com https://b.io',
			]),
		);
	});
});

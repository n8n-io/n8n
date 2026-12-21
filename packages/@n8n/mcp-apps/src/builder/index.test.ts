import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';

import { buildMcpAppHtml } from './index';

describe('buildMcpAppHtml', () => {
	it('puts the policy and host script before the unchanged body fragment', () => {
		const fragment =
			'<style>p { margin: 0 }</style><p>$&</p><script>window.mcpApp.onResult(render)</script>';
		const html = buildMcpAppHtml(fragment);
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
			]),
		);
		expect(policy?.compareDocumentPosition(script!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
		expect(script?.textContent).toContain('mcpApp');
		expect(() => new Script(script!.textContent)).not.toThrow();
		expect(html).toContain(`<body>${fragment}</body>`);
	});
});

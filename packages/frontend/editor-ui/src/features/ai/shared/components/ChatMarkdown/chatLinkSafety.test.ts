import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { chatLinkSafetyPlugin } from './chatLinkSafety';

function render(content: string) {
	return new MarkdownIt({ linkify: true }).use(chatLinkSafetyPlugin).render(content);
}

describe('chatLinkSafetyPlugin', () => {
	it.each(['See refund-policy.md for details', 'Open example.com now', 'Open www.example.com'])(
		'does not link an address without a scheme: %s',
		(content) => {
			expect(render(content)).not.toContain('<a');
		},
	);

	it('links an address with a scheme', () => {
		expect(render('See https://example.com')).toContain('href="https://example.com"');
	});

	it.each([
		'[Policy](handbook/policy.txt)',
		'[Policy](policy.md)',
		'[Policy](./policy.md)',
		'[Policy](../policy.md)',
		'[Policy](unknown:policy)',
	])('renders %s as its text without a link', (content) => {
		expect(render(content)).toBe('<p>Policy</p>\n');
	});

	it('keeps the formatting inside an unwrapped link', () => {
		expect(render('[**Policy**](policy.md) and more')).toBe(
			'<p><strong>Policy</strong> and more</p>\n',
		);
	});

	it.each([
		['[Site](https://example.com)', 'href="https://example.com"'],
		['[Site](http://example.com)', 'href="http://example.com"'],
		['[Mail](mailto:a@example.com)', 'href="mailto:a@example.com"'],
		['[Call](tel:123)', 'href="tel:123"'],
		['[Flow](/workflow/abc)', 'href="/workflow/abc"'],
		['[Build](#agent-build)', 'href="#agent-build"'],
		['[Flow](n8n-resource://workflow/abc)', 'href="n8n-resource://workflow/abc"'],
	])('keeps the link %s', (content, expected) => {
		const html = render(content);
		expect(html).toContain(expected);
		expect(html).toMatch(/>[A-Za-z]+<\/a>/);
	});
});

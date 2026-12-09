import type MarkdownIt from 'markdown-it';
import type { StateCore, Token } from 'markdown-it';

/**
 * Addresses that work from any chat page. The sanitizer clears a bare relative
 * address, and the browser resolves `./` and `../` against the current page.
 */
const WORKING_HREF = /^(https?:|mailto:|tel:|ftp:\/\/|n8n-resource:\/\/|#|\/)/i;

function unwrapBrokenLinks(children: Token[]): Token[] {
	// Stryker disable next-line BooleanLiteral: every link_close follows a link_open that sets it
	let keepLink = true;
	return children.filter((token) => {
		if (token.type === 'link_open') keepLink = WORKING_HREF.test(String(token.attrGet('href')));
		if (token.type === 'link_open' || token.type === 'link_close') return keepLink;
		return true;
	});
}

/**
 * Models write file names such as `refund-policy.md`. Fuzzy linkify reads them
 * as web domains, and a relative link to a file has no page to open.
 */
export function chatLinkSafetyPlugin(md: MarkdownIt) {
	md.linkify.set({ fuzzyLink: false });
	// Stryker disable next-line StringLiteral: the rule name has no effect on the output
	md.core.ruler.push('chat_unwrap_broken_links', (state: StateCore) => {
		for (const token of state.tokens) {
			if (token.children) token.children = unwrapBrokenLinks(token.children);
		}
	});
}

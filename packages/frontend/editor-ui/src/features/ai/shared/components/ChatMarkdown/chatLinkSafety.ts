import type MarkdownIt from 'markdown-it';
import type { StateCore, Token } from 'markdown-it';
import { cssFilter, safeAttrValue } from 'xss';

/** The sanitizer keeps these, but the browser cannot open them from a chat page. */
const UNREACHABLE_HREF = /^(\.\.?\/|data:)/;
/** Case-sensitive, as the `ChatMarkdown` rewrite that resolves these links. */
const RESOURCE_HREF = /^n8n-resource:\/\//;

function isWorkingHref(href: string, keepResourceLinks: boolean): boolean {
	if (keepResourceLinks && RESOURCE_HREF.test(href)) return true;
	// The same check that N8nMarkdown applies to every link address
	// Stryker disable next-line StringLiteral: xss checks `href` the same way for every tag
	return safeAttrValue('a', 'href', href, cssFilter) !== '' && !UNREACHABLE_HREF.test(href);
}

function unwrapBrokenLinks(children: Token[], keepResourceLinks: boolean): Token[] {
	// Stryker disable next-line BooleanLiteral: every link_close follows a link_open that sets it
	let keepLink = true;
	return children.filter((token) => {
		if (token.type === 'link_open') {
			keepLink = isWorkingHref(String(token.attrGet('href')), keepResourceLinks);
		}
		if (token.type === 'link_open' || token.type === 'link_close') return keepLink;
		return true;
	});
}

/**
 * Models write file names such as `refund-policy.md`. Fuzzy linkify reads them
 * as web domains, and a relative link to a file has no page to open.
 */
export function createChatLinkSafetyPlugin({
	keepResourceLinks = false,
}: {
	/** Set it only where `ChatMarkdown` resolves `n8n-resource://` links. The sanitizer clears them anywhere else. */
	keepResourceLinks?: boolean;
} = {}) {
	return (md: MarkdownIt) => {
		md.linkify.set({ fuzzyLink: false });
		// Stryker disable next-line StringLiteral: the rule name has no effect on the output
		md.core.ruler.push('chat_unwrap_broken_links', (state: StateCore) => {
			for (const token of state.tokens) {
				if (token.children) token.children = unwrapBrokenLinks(token.children, keepResourceLinks);
			}
		});
	};
}

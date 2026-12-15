import { convertMarkdownToHtml } from '../../markdownToHtml';

describe('convertMarkdownToHtml', () => {
	it('generates default heading IDs and converts ellipses', () => {
		const html = convertMarkdownToHtml(
			'# Example Domain\n\n[More information...](https://example.com)',
		);

		expect(html).toBe(
			'<h1 id="exampledomain">Example Domain</h1>\n<p><a href="https://example.com">More information…</a></p>',
		);
	});

	it('wraps output in a complete HTML document when completeHTMLDocument is true', () => {
		const html = convertMarkdownToHtml('# Hello', { completeHTMLDocument: true });

		expect(html).toBe(
			'<!DOCTYPE HTML>\n<html>\n<head>\n<meta charset="utf-8">\n</head>\n<body>\n<h1 id="hello">Hello</h1>\n</body>\n</html>',
		);
	});

	it('adds rel="noopener noreferrer" and target="_blank" to links when openLinksInNewWindow is true', () => {
		const html = convertMarkdownToHtml('[Docs](https://docs.n8n.io)', {
			openLinksInNewWindow: true,
		});

		expect(html).toBe(
			'<p><a href="https://docs.n8n.io" rel="noopener noreferrer" target="_blank">Docs</a></p>',
		);
	});

	it('links www hosts but leaves bare domains and code alone when automatic linking is enabled', () => {
		const input = 'www.example.com/path and example.com and `www.example.com`';
		expect(convertMarkdownToHtml(input)).toBe(
			'<p>www.example.com/path and example.com and <code>www.example.com</code></p>',
		);
		expect(convertMarkdownToHtml(input, { simplifiedAutoLink: true })).toBe(
			'<p><a href="http://www.example.com/path">www.example.com/path</a> and example.com and <code>www.example.com</code></p>',
		);
	});

	it.each([
		['https://example.com/path', 'https://example.com/path'],
		['www.example.com', 'http://www.example.com'],
	])('only excludes trailing punctuation from %s when requested', (url, href) => {
		expect(convertMarkdownToHtml(`Visit ${url}! today`, { simplifiedAutoLink: true })).toBe(
			`<p>Visit <a href="${href}!">${url}!</a> today</p>`,
		);
		expect(
			convertMarkdownToHtml(`Visit ${url}! today`, {
				simplifiedAutoLink: true,
				excludeTrailingPunctuationFromURLs: true,
			}),
		).toBe(`<p>Visit <a href="${href}">${url}</a>! today</p>`);
	});

	it('excludes only the final punctuation mark as Showdown did', () => {
		const html = convertMarkdownToHtml('See https://example.com/path?!', {
			simplifiedAutoLink: true,
			excludeTrailingPunctuationFromURLs: true,
		});
		expect(html).toBe(
			'<p>See <a href="https://example.com/path?">https://example.com/path?</a>!</p>',
		);
	});

	it('preserves underscores in automatic links and email addresses', () => {
		const input = 'www.example.com/a_b_c and a_b_c@example.com';
		const paragraph =
			'<p><a href="http://www.example.com/a_b_c">www.example.com/a_b_c</a> and <a href="mailto:a_b_c@example.com">a_b_c@example.com</a></p>';
		expect(
			convertMarkdownToHtml(`${input}\n\n${input}`, {
				simplifiedAutoLink: true,
				encodeEmails: false,
			}),
		).toBe(`${paragraph}\n${paragraph}`);
	});

	it.each([false, true])(
		'keeps paired underscores inside automatic links with literalMidWordUnderscores=%s',
		(literalMidWordUnderscores) => {
			const html = convertMarkdownToHtml(
				'see www.example.com/_foo_ and mail _a_@example.com then _ok_',
				{
					simplifiedAutoLink: true,
					encodeEmails: false,
					literalMidWordUnderscores,
				},
			);
			expect(html).toBe(
				'<p>see <a href="http://www.example.com/_foo_">www.example.com/_foo_</a> and mail <a href="mailto:_a_@example.com">_a_@example.com</a> then <em>ok</em></p>',
			);
		},
	);

	it.each([false, true])(
		'preserves Showdown URL endings with literalMidWordUnderscores=%s',
		(literalMidWordUnderscores) => {
			const options = { simplifiedAutoLink: true, literalMidWordUnderscores };
			expect(convertMarkdownToHtml('_see www.example.com/docs_', options)).toBe(
				'<p>_see <a href="http://www.example.com/docs_">www.example.com/docs_</a></p>',
			);
			expect(convertMarkdownToHtml('__x www.example.com/guide__', options)).toBe(
				'<p>__x <a href="http://www.example.com/guide__">www.example.com/guide__</a></p>',
			);
		},
	);

	it('keeps punctuation outside explicit links and email autolinks', () => {
		const html = convertMarkdownToHtml('[Docs](https://example.com)! <user@example.com>.', {
			simplifiedAutoLink: true,
			openLinksInNewWindow: true,
		});
		expect(html).toContain('target="_blank">Docs</a>!');
		expect(html).toContain('rel="noopener noreferrer" target="_blank">&#117;');
		expect(html.endsWith('</a>.</p>')).toBe(true);
		expect(html).not.toContain('user@example.com');
	});

	it('escapes backslash-escaped HTML tags when backslashEscapesHTMLTags is true', () => {
		const html = convertMarkdownToHtml('\\<div>foo\\</div>', {
			backslashEscapesHTMLTags: true,
		});

		expect(html).toBe('<p>&lt;div&gt;foo&lt;/div&gt;</p>');
	});

	it('supports customized, GitHub-compatible, prefixed, raw, and omitted header IDs', () => {
		expect(convertMarkdownToHtml('# Hello World {#custom-id}', { customizedHeaderId: true })).toBe(
			'<h1 id="custom-id">Hello World</h1>',
		);

		expect(convertMarkdownToHtml('# Hello World!', { ghCompatibleHeaderId: true })).toBe(
			'<h1 id="hello-world">Hello World!</h1>',
		);

		expect(
			convertMarkdownToHtml('# Title', { prefixHeaderId: 'sec-', rawPrefixHeaderId: true }),
		).toBe('<h1 id="sec-title">Title</h1>');

		expect(convertMarkdownToHtml("# It's Me", { rawHeaderId: true })).toBe(
			'<h1 id="its-me">It\'s Me</h1>',
		);

		expect(convertMarkdownToHtml('# Title', { noHeaderId: true })).toBe('<h1>Title</h1>');
	});

	it('shifts heading levels according to headerLevelStart', () => {
		expect(convertMarkdownToHtml('# Heading', { headerLevelStart: 3 })).toBe(
			'<h3 id="heading">Heading</h3>',
		);
	});

	it('respects requireSpaceBeforeHeadingText', () => {
		expect(convertMarkdownToHtml('#NoSpace', { requireSpaceBeforeHeadingText: false })).toBe(
			'<h1 id="nospace">NoSpace</h1>',
		);
		expect(convertMarkdownToHtml('#NoSpace', { requireSpaceBeforeHeadingText: true })).toBe(
			'<p>#NoSpace</p>',
		);
	});

	it('renders emojis when emoji is true', () => {
		expect(convertMarkdownToHtml('Hello :smile:', { emoji: true })).toBe('<p>Hello 😄</p>');
		expect(convertMarkdownToHtml('Hello :smile:', { emoji: false })).toBe('<p>Hello :smile:</p>');
	});

	it('encodes mailto links when encodeEmails is true and leaves them plain when false', () => {
		const encoded = convertMarkdownToHtml('<user@example.com>', { encodeEmails: true });
		expect(encoded).toContain('href="&#109;&#97;&#105;&#108;&#116;&#111;&#58;');
		expect(encoded).not.toContain('user@example.com');

		const plain = convertMarkdownToHtml('<user@example.com>', { encodeEmails: false });
		expect(plain).toBe('<p><a href="mailto:user@example.com">user@example.com</a></p>');
	});

	it('controls fenced code blocks via ghCodeBlocks', () => {
		const enabled = convertMarkdownToHtml('```js\nconst x = 1;\n```', { ghCodeBlocks: true });
		expect(enabled).toContain('<pre><code class="language-js">');

		const disabled = convertMarkdownToHtml('```js\nconst x = 1;\n```', { ghCodeBlocks: false });
		expect(disabled).not.toContain('<pre>');
	});

	it('links GitHub mentions using ghMentions and ghMentionsLink', () => {
		const html = convertMarkdownToHtml('Thanks @alice and @bob-1', {
			ghMentions: true,
			ghMentionsLink: 'https://example.org/users/{u}',
		});

		expect(html).toBe(
			'<p>Thanks <a href="https://example.org/users/alice">@alice</a> and <a href="https://example.org/users/bob-1">@bob-1</a></p>',
		);
	});

	it('renders task lists when tasklists is true', () => {
		const html = convertMarkdownToHtml('- [x] Done\n- [ ] Todo', { tasklists: true });

		expect(html).toContain('<li class="task-list-item"');
		expect(html).toContain('type="checkbox" disabled');
		expect(html).toContain(' checked> Done');
		expect(html).toContain('> Todo');
	});

	it('keeps mid-word asterisks literal when literalMidWordAsterisks is true', () => {
		expect(convertMarkdownToHtml('a*b*c', { literalMidWordAsterisks: true })).toBe('<p>a*b*c</p>');
	});

	it('allows mid-word underscore emphasis unless the literal option is enabled', () => {
		const input = 'foo_bar_baz with__bold__in `_code_`';
		expect(convertMarkdownToHtml(input)).toBe(
			'<p>foo<em>bar</em>baz with<strong>bold</strong>in <code>_code_</code></p>',
		);
		expect(convertMarkdownToHtml(input, { literalMidWordUnderscores: true })).toBe(
			'<p>foo_bar_baz with__bold__in <code>_code_</code></p>',
		);
	});

	it.each(['  ', '   '])(
		'requires four spaces for sublists unless relaxed (indent: %j)',
		(indent) => {
			const input = `- parent\n${indent}- child`;
			expect(convertMarkdownToHtml(input)).toBe('<ul>\n<li>parent</li>\n<li>child</li>\n</ul>');
			expect(
				convertMarkdownToHtml(input, { disableForced4SpacesIndentedSublists: true }),
			).toContain('<li>parent\n<ul>\n<li>child</li>');
		},
	);

	it('keeps four-space sublists nested and preserves indentation inside fenced code', () => {
		expect(convertMarkdownToHtml('- parent\n    - child')).toContain(
			'<li>parent\n<ul>\n<li>child</li>',
		);
		expect(convertMarkdownToHtml('```\n- parent\n  - child\n```')).toBe(
			'<pre><code>- parent\n  - child\n</code></pre>',
		);
	});

	it('applies the four-space rule to ordered lists and deeper levels', () => {
		expect(convertMarkdownToHtml('1. parent\n   2. sibling')).toBe(
			'<ol>\n<li>parent</li>\n<li>sibling</li>\n</ol>',
		);
		expect(
			convertMarkdownToHtml('1. parent\n  1. child', {
				disableForced4SpacesIndentedSublists: true,
			}),
		).toContain('<li>parent\n<ol>\n<li>child</li>');
		expect(convertMarkdownToHtml('- parent\n    - child\n      - sibling')).toContain(
			'<li>child</li>\n<li>sibling</li>',
		);
	});

	it('leaves list-like text inside raw HTML alone', () => {
		const input = '<div>\n  - child\n</div>';
		expect(convertMarkdownToHtml(input)).toBe(input);
	});

	it('parses image dimensions when parseImgDimensions is true', () => {
		const html = convertMarkdownToHtml('![alt](https://example.com/a.png =100x200)', {
			parseImgDimensions: true,
		});

		expect(html).toBe(
			'<p><img src="https://example.com/a.png" alt="alt" width="100" height="200"></p>',
		);
	});

	it('converts single newlines to <br> when simpleLineBreaks is true', () => {
		expect(convertMarkdownToHtml('line1\nline2', { simpleLineBreaks: true })).toBe(
			'<p>line1<br>\nline2</p>',
		);
	});

	it('controls strikethrough and tables support', () => {
		expect(convertMarkdownToHtml('~~old~~', { strikethrough: true })).toBe('<p><s>old</s></p>');
		expect(convertMarkdownToHtml('~~old~~', { strikethrough: false })).toBe('<p>~~old~~</p>');

		const mdTable = '| Name | Value |\n| --- | --- |\n| a | 1 |';
		expect(convertMarkdownToHtml(mdTable, { tables: false })).not.toContain('<table>');

		const renderedTable = convertMarkdownToHtml(mdTable, { tables: true, tablesHeaderId: true });
		expect(renderedTable).toContain('<th id="name">Name</th>');
		expect(renderedTable).toContain('<th id="value">Value</th>');
	});

	it('escapes special characters in table header IDs when tablesHeaderId is true', () => {
		const mdTable = '| A" onmouseover="x | B |\n| --- | --- |\n| 1 | 2 |';
		const rendered = convertMarkdownToHtml(mdTable, {
			tables: true,
			tablesHeaderId: true,
			rawHeaderId: true,
		});

		expect(rendered).not.toContain('onmouseover="x"');
		expect(rendered).toContain('<th id="a-onmouseover=x">');
	});

	it('completes quickly on deeply nested unclosed brackets', () => {
		const input = '['.repeat(200) + 'text';
		const start = performance.now();
		const html = convertMarkdownToHtml(input);
		const elapsedMs = performance.now() - start;

		expect(html).toContain('text');
		expect(elapsedMs).toBeLessThan(200);
	});

	it('deduplicates repeated heading IDs and applies boolean/non-raw prefixes', () => {
		expect(convertMarkdownToHtml('# Same\n\n# Same')).toBe(
			'<h1 id="same">Same</h1>\n<h1 id="same-1">Same</h1>',
		);
		expect(convertMarkdownToHtml('# Intro', { prefixHeaderId: true })).toBe(
			'<h1 id="sectionintro">Intro</h1>',
		);
		expect(convertMarkdownToHtml('# Intro', { prefixHeaderId: 'My Prefix ' })).toBe(
			'<h1 id="myprefixintro">Intro</h1>',
		);
	});

	it('leaves code spans and fenced code blocks untouched during preprocessing', () => {
		const inlineCode = convertMarkdownToHtml('Keep `a*b*c` and a*b*c', {
			literalMidWordAsterisks: true,
		});
		expect(inlineCode).toBe('<p>Keep <code>a*b*c</code> and a*b*c</p>');

		const fenced = convertMarkdownToHtml('```\n#NotAHeading\n```', {
			requireSpaceBeforeHeadingText: false,
		});
		expect(fenced).toBe('<pre><code>#NotAHeading\n</code></pre>');
	});

	it('supports wildcard image dimensions and smartIndentationFix', () => {
		expect(
			convertMarkdownToHtml('![w](https://example.com/a.png =100x*)', {
				parseImgDimensions: true,
			}),
		).toBe('<p><img src="https://example.com/a.png" alt="w" width="100"></p>');
		expect(
			convertMarkdownToHtml('![h](https://example.com/a.png =*x200)', {
				parseImgDimensions: true,
			}),
		).toBe('<p><img src="https://example.com/a.png" alt="h" height="200"></p>');

		expect(convertMarkdownToHtml('  indented text', { smartIndentationFix: true })).toBe(
			'<p>indented text</p>',
		);
	});

	it('groups adjacent quoted paragraphs unless splitAdjacentBlockquotes is enabled', () => {
		const input = '> first\n\n> second';
		expect(convertMarkdownToHtml(input)).toBe(
			'<blockquote>\n<p>first</p>\n<p>second</p>\n</blockquote>',
		);
		expect(convertMarkdownToHtml(input, { splitAdjacentBlockquotes: true })).toBe(
			'<blockquote>\n<p>first</p>\n</blockquote>\n<blockquote>\n<p>second</p>\n</blockquote>',
		);
	});

	it('excludes trailing parentheses from autolinked URLs and respects openLinksInNewWindow with encoded emails', () => {
		const trimmed = convertMarkdownToHtml('See https://example.com/foo)', {
			simplifiedAutoLink: true,
			excludeTrailingPunctuationFromURLs: true,
		});
		expect(trimmed).toBe(
			'<p>See <a href="https://example.com/foo">https://example.com/foo</a>)</p>',
		);

		const mailtoBlank = convertMarkdownToHtml('[me](mailto:user@example.com "Mail me")', {
			encodeEmails: true,
			openLinksInNewWindow: true,
		});
		expect(mailtoBlank).toContain('title="Mail me"');
		expect(mailtoBlank).toContain('rel="noopener noreferrer"');
		expect(mailtoBlank).toContain('target="_blank"');
	});

	it('preserves underscores in default heading IDs, skips HTML blocks and fenced blockquotes, and keeps emoticons/bare domains/escaped mentions plain', () => {
		expect(convertMarkdownToHtml('# my_title')).toBe('<h1 id="my_title">my_title</h1>');

		expect(convertMarkdownToHtml('<pre>\n#include <x>\n</pre>')).toBe(
			'<pre>\n#include <x>\n</pre>',
		);

		const fencedQuotes = convertMarkdownToHtml('```\n> a\n\n> b\n```', {
			splitAdjacentBlockquotes: true,
		});
		expect(fencedQuotes).toBe('<pre><code>&gt; a\n\n&gt; b\n</code></pre>');

		expect(convertMarkdownToHtml('Thanks :) and :smile:', { emoji: true })).toBe(
			'<p>Thanks :) and 😄</p>',
		);

		expect(convertMarkdownToHtml('see example.com', { simplifiedAutoLink: true })).toBe(
			'<p>see example.com</p>',
		);

		expect(convertMarkdownToHtml('Hello \\@alice and @bob', { ghMentions: true })).toBe(
			'<p>Hello @alice and <a href="https://github.com/bob">@bob</a></p>',
		);

		expect(
			convertMarkdownToHtml('![sized](https://example.com/a.png =80%x5em)', {
				parseImgDimensions: true,
			}),
		).toBe('<p><img src="https://example.com/a.png" alt="sized" width="80%" height="5em"></p>');
	});
});

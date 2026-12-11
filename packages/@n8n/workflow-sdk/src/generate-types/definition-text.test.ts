import {
	cleanText,
	commentLines,
	formatConditions,
	formatDefault,
	includesText,
	quote,
	repeatsName,
} from './definition-text';

describe('definition-text', () => {
	describe('cleanText', () => {
		it('decodes HTML entities and removes formatting tags', () => {
			expect(
				cleanText('Cast &lt;code&gt;"false"&lt;/code&gt; or <code>0</code> to <b>false</b>'),
			).toBe('Cast "false" or 0 to false');
			expect(cleanText('Tom &amp; Jerry&#39;s&nbsp;list &#x2014; done')).toBe(
				"Tom & Jerry's list — done",
			);
		});

		it('keeps a tag that is content, not formatting', () => {
			expect(cleanText('Use `Authorization: Bearer <token>` with Array<string>')).toBe(
				'Use `Authorization: Bearer <token>` with Array<string>',
			);
			expect(cleanText('<patterns>\n<pattern title="a">x</pattern>\n</patterns>')).toBe(
				'<patterns>\n<pattern title="a">x</pattern>\n</patterns>',
			);
		});

		it('keeps the URL of a link, unless it points at the general n8n documentation', () => {
			expect(
				cleanText('See <a href="https://api.slack.com/scopes" target="_blank">scopes</a>.'),
			).toBe('See scopes (https://api.slack.com/scopes).');
			expect(
				cleanText("Use an <a href='https://docs.n8n.io/code/expressions/'>expression</a>."),
			).toBe('Use an expression.');
			expect(cleanText('<a href="https://example.com/x">https://example.com/x</a>')).toBe(
				'https://example.com/x',
			);
		});

		it('removes a link text that says nothing without its target', () => {
			expect(
				cleanText('Runs in a sandbox. <a href="https://docs.n8n.io/code/builtin/">Learn more</a>.'),
			).toBe('Runs in a sandbox.');
			expect(cleanText('Next page URL. <a href="https://docs.n8n.io/x">More info</a>')).toBe(
				'Next page URL.',
			);
		});

		it('removes the sentence about the dynamic list of the editor', () => {
			expect(
				cleanText(
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
				),
			).toBe('');
			expect(
				cleanText('The labels. Choose from the list, or specify IDs using an expression.'),
			).toBe('The labels.');
		});

		it('keeps line breaks and code indentation, and drops empty lines', () => {
			expect(cleanText('Rules:<br>one\n\n  indented: code  \n last')).toBe(
				'Rules: one\n  indented: code\nlast',
			);
		});
	});

	describe('repeatsName', () => {
		it.each([
			['Subject', 'subject'],
			['Email Type', 'emailType'],
			['Options', 'options'],
			['Additional Fields', 'additionalFields'],
			['Options to set', 'options'],
			['Value', 'stringValue'],
			['Attachment Binary', 'attachmentsBinary'],
			['To', 'sendTo'],
			['Title Link', 'title_link'],
			['', 'anything'],
		])('is true for %j on %s', (label, name) => {
			expect(repeatsName(label, name)).toBe(true);
		});

		it.each([
			['Fields to Set', 'assignments'],
			['Prompt (User Message)', 'text'],
			['The request method to use', 'method'],
			['JavaScript Code', 'jsCode'],
		])('is false for %j on %s', (label, name) => {
			expect(repeatsName(label, name)).toBe(false);
		});
	});

	describe('includesText', () => {
		it('ignores case, spacing and a final period', () => {
			expect(includesText('The model  to use. Keep the default.', 'the model to use.')).toBe(true);
			expect(includesText('The model to use', 'The model to use.')).toBe(true);
			expect(includesText('The model', 'The model to use')).toBe(false);
		});
	});

	describe('formatDefault', () => {
		it('formats a value, and leaves out an empty or multi-line one', () => {
			expect(formatDefault('GET')).toBe('GET');
			expect(formatDefault(0)).toBe('0');
			expect(formatDefault(false)).toBe('false');
			expect(formatDefault({ mode: 'list' })).toBe('{"mode":"list"}');
			expect(formatDefault('')).toBeUndefined();
			expect(formatDefault(null)).toBeUndefined();
			expect(formatDefault(undefined)).toBeUndefined();
			expect(formatDefault('line 1\nline 2')).toBeUndefined();
		});
	});

	describe('formatConditions', () => {
		it('writes each key with the values that it matches', () => {
			expect(
				formatConditions({ mode: ['list', 'id'], sendBody: [true], '/resource': ['file'] }),
			).toBe('mode=list|id, sendBody=true, /resource=file');
		});

		it('writes a value that is not a plain word as JSON', () => {
			expect(
				formatConditions({
					a: ['true', '', 'two words', 'a|b'],
					b: [1, null, { _cnd: { gte: 2 } }],
				}),
			).toBe('a="true"|""|"two words"|"a|b", b=1|null|{"_cnd":{"gte":2}}');
		});
	});

	describe('commentLines', () => {
		it('packs the parts into one line', () => {
			expect(commentLines(['The method', undefined, '', '@default GET'], '\t')).toEqual([
				'\t// The method @default GET',
			]);
		});

		it('returns no line when there is no text', () => {
			expect(commentLines([undefined, ' '], '')).toEqual([]);
		});

		it('continues a part that has line breaks on the next lines', () => {
			expect(commentLines(['@builderHint Rules:\n- one\n\n- two', '@default x'], '')).toEqual([
				'// @builderHint Rules:',
				'// - one',
				'// - two @default x',
			]);
		});

		it('gives a part that starts and ends with a line break lines of its own', () => {
			expect(commentLines(['Hint', '\n<patterns>\ncode\n</patterns>\n', '@default x'], '')).toEqual(
				['// Hint', '// <patterns>', '// code', '// </patterns>', '// @default x'],
			);
		});
	});

	describe('quote', () => {
		it('escapes the characters that end or break a string literal', () => {
			expect(quote("it's")).toBe("'it\\'s'");
			expect(quote('a\\b\nc')).toBe("'a\\\\b\\nc'");
		});
	});
});

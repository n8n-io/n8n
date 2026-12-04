/** Use design-system colors at runtime so the site theme controls the palette. */
export const n8nTheme = {
	name: 'n8n-brand',
	type: 'light' as const,
	colors: {
		'editor.background': 'var(--background--surface)',
		'editor.foreground': 'var(--text-color)',
	},
	tokenColors: [
		{
			scope: ['comment', 'punctuation.definition.comment'],
			settings: { foreground: 'var(--code-comment)', fontStyle: 'italic' },
		},
		{
			scope: ['keyword', 'storage', 'storage.type', 'storage.modifier'],
			settings: { foreground: 'var(--code-keyword)' },
		},
		{
			scope: ['string', 'constant.other.symbol', 'markup.inline.raw'],
			settings: { foreground: 'var(--code-string)' },
		},
		{
			scope: ['constant.numeric', 'constant.language', 'constant.character', 'support.constant'],
			settings: { foreground: 'var(--code-constant)' },
		},
		{
			scope: [
				'entity.name.function',
				'support.function',
				'entity.name.type',
				'support.type',
				'entity.name.class',
			],
			settings: { foreground: 'var(--code-function)' },
		},
		{ scope: ['entity.name.tag'], settings: { foreground: 'var(--code-keyword)' } },
		{
			scope: [
				'entity.other.attribute-name',
				'support.type.property-name',
				'variable.other.property',
			],
			settings: { foreground: 'var(--code-property)' },
		},
		{
			scope: ['punctuation', 'keyword.operator'],
			settings: { foreground: 'var(--text-color--subtle)' },
		},
		{
			scope: ['invalid'],
			settings: { foreground: 'var(--text-color--danger)', fontStyle: 'underline' },
		},
	],
};

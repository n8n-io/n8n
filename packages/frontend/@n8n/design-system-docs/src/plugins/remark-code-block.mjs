/// <reference types="remark-mdx" />

/** Render fenced MDX code with the shared code block component. */
export default function remarkCodeBlock() {
	/** @param {import('mdast').Root} tree */
	return function transform(tree) {
		let hasCode = false;

		/** @param {import('mdast').Parent} node */
		function visit(node) {
			node.children = node.children.map((child) => {
				if (child.type !== 'code') {
					if ('children' in child) visit(child);
					return child;
				}
				hasCode = true;
				/** @type {import('mdast').RootContent} */
				const codeBlock = {
					type: 'mdxJsxFlowElement',
					name: 'DocsCodeBlock',
					attributes: [
						{ type: 'mdxJsxAttribute', name: 'code', value: child.value },
						{ type: 'mdxJsxAttribute', name: 'lang', value: child.lang || 'text' },
					],
					children: [],
				};
				return codeBlock;
			});
		}

		visit(tree);
		if (!hasCode) return;
		const source = '/src/components/docs/CodeBlockWrapper.astro';
		tree.children.unshift({
			type: 'mdxjsEsm',
			value: `import DocsCodeBlock from "${source}";`,
			data: {
				estree: {
					type: 'Program',
					sourceType: 'module',
					body: [
						{
							type: 'ImportDeclaration',
							attributes: [],
							specifiers: [
								{
									type: 'ImportDefaultSpecifier',
									local: { type: 'Identifier', name: 'DocsCodeBlock' },
								},
							],
							source: { type: 'Literal', value: source },
						},
					],
				},
			},
		});
	};
}

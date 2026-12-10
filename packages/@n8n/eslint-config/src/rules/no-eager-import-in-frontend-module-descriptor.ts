import { ESLintUtils, type TSESTree } from '@typescript-eslint/utils';

/** A Vue single-file component, with or without a Vite query such as `?raw`. */
const VUE_FILE = /\.vue(\?.*)?$/;

/** A store file of the module: `./x.store`, `./stores/x`, `../stores/x.store.ts`. */
const OWN_STORE = /^\.{1,2}\/(.*\/)?(stores\/.+|[^/]+\.store(\.ts)?)$/;

type ImportOrReExport =
	| TSESTree.ImportDeclaration
	| TSESTree.ExportNamedDeclaration
	| TSESTree.ExportAllDeclaration;

/** A declaration that TypeScript erases loads no code. */
const isTypeOnly = (node: ImportOrReExport) => {
	if (node.type === 'ImportDeclaration') {
		if (node.importKind === 'type') return true;

		return (
			node.specifiers.length > 0 &&
			node.specifiers.every(
				(specifier) => specifier.type === 'ImportSpecifier' && specifier.importKind === 'type',
			)
		);
	}

	if (node.exportKind === 'type') return true;
	if (node.type === 'ExportAllDeclaration') return false;

	return (
		node.specifiers.length > 0 &&
		node.specifiers.every((specifier) => specifier.exportKind === 'type')
	);
};

export const NoEagerImportInFrontendModuleDescriptorRule = ESLintUtils.RuleCreator.withoutDocs({
	meta: {
		type: 'problem',
		docs: {
			description:
				'A frontend module descriptor (`<name>.module.ts`) must not statically import a Vue component or a store of its module. The shell imports each descriptor at boot, so a static import puts that code in the entry bundle.',
		},
		messages: {
			lazyComponent:
				"Load this component lazily: `const View = async () => await import('{{ source }}')`. A static import puts the component in the entry bundle of the editor.",
			lazyStore:
				"Import this store inside the guard or the handler that reads it: `await import('{{ source }}')`. A static import puts the store in the entry bundle of the editor.",
		},
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		const check = (node: ImportOrReExport) => {
			const source = node.source?.value;
			if (typeof source !== 'string' || isTypeOnly(node)) return;

			if (VUE_FILE.test(source)) {
				context.report({ node, messageId: 'lazyComponent', data: { source } });
			} else if (OWN_STORE.test(source)) {
				context.report({ node, messageId: 'lazyStore', data: { source } });
			}
		};

		return {
			ImportDeclaration: check,
			ExportNamedDeclaration: check,
			ExportAllDeclaration: check,
		};
	},
});

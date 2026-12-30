import { readFileSync } from 'node:fs';
import { ESLintUtils, TSESTree } from '@typescript-eslint/utils';
import { NodeTypes, parse } from '@vue/compiler-dom';
import type { ElementNode, RootNode, SourceLocation, TemplateChildNode } from '@vue/compiler-dom';

import { removedComponentBans, type RemovedComponentBan } from './removed-component-bans.js';

const banByName = new Map<string, RemovedComponentBan>();
const banByTemplateName = new Map<string, RemovedComponentBan>();

for (const ban of removedComponentBans) {
	banByName.set(ban.name, ban);
	for (const tag of ban.templateNames) {
		banByTemplateName.set(tag, ban);
	}
}

const isElement = (node: TemplateChildNode): node is ElementNode => node.type === NodeTypes.ELEMENT;

const getModuleName = (node: TSESTree.Identifier | TSESTree.StringLiteral): string =>
	node.type === TSESTree.AST_NODE_TYPES.Identifier ? node.name : node.value;

const unwrapTypeExpression = (node: TSESTree.Node): TSESTree.Node =>
	node.type === TSESTree.AST_NODE_TYPES.TSAsExpression ||
	node.type === TSESTree.AST_NODE_TYPES.TSSatisfiesExpression
		? unwrapTypeExpression(node.expression)
		: node;

const getPropertyKeyName = (node: TSESTree.Property): string | undefined => {
	if (node.computed) return undefined;
	if (node.key.type === TSESTree.AST_NODE_TYPES.Identifier) return node.key.name;
	if (node.key.type === TSESTree.AST_NODE_TYPES.Literal && typeof node.key.value === 'string') {
		return node.key.value;
	}
	return undefined;
};

const parseSfc = (source: string) => parse(source, { parseMode: 'sfc', onError: () => {} });

const mentionsRemovedTemplateTag = (source: string) =>
	[...banByTemplateName.keys()].some((name) => source.includes(name));

type TemplateMatch = {
	tag: string;
	ban: RemovedComponentBan;
	loc: SourceLocation;
};

const findRemovedTemplateTags = (root: RootNode): TemplateMatch[] => {
	const found: TemplateMatch[] = [];

	const visit = (node: ElementNode) => {
		const ban = banByTemplateName.get(node.tag);
		if (ban !== undefined) {
			found.push({ tag: node.tag, ban, loc: node.loc });
		}

		for (const child of node.children) {
			if (isElement(child)) visit(child);
		}
	};

	const template = root.children.find(
		(node): node is ElementNode => isElement(node) && node.tag === 'template',
	);
	for (const child of template?.children ?? []) {
		if (isElement(child)) visit(child);
	}

	return found;
};

/** Exported for tests. */
export const findRemovedTemplateTagsInSource = (source: string) =>
	mentionsRemovedTemplateTag(source) ? findRemovedTemplateTags(parseSfc(source)) : [];

const isFirstScriptBlock = (root: RootNode, scriptText: string) => {
	const firstScript = root.children.find(
		(node): node is ElementNode => isElement(node) && node.tag === 'script',
	);
	return firstScript?.innerLoc?.source.trim() === scriptText.trim();
};

export const NoRemovedComponentsRule = ESLintUtils.RuleCreator.withoutDocs({
	meta: {
		type: 'problem',
		docs: {
			description: 'Disallow removed design-system component names and aliases.',
		},
		messages: {
			noRemovedComponent:
				'Do not use `{{name}}`. Use `{{replacement}}` from `@n8n/design-system` instead.',
			noRemovedComponentAt:
				'Do not use `{{name}}`. Use `{{replacement}}` from `@n8n/design-system` instead. (at <template>:{{line}}:{{column}})',
		},
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		const report = (node: TSESTree.Node, name: string, ban: RemovedComponentBan) => {
			context.report({
				node,
				messageId: 'noRemovedComponent',
				data: { name, replacement: ban.replacement },
			});
		};

		const checkStubArray = (expression: TSESTree.Node) => {
			const unwrapped = unwrapTypeExpression(expression);
			if (unwrapped.type !== TSESTree.AST_NODE_TYPES.ArrayExpression) return;

			for (const element of unwrapped.elements) {
				if (
					element?.type === TSESTree.AST_NODE_TYPES.Literal &&
					typeof element.value === 'string'
				) {
					const elementBan = banByName.get(element.value) ?? banByTemplateName.get(element.value);
					if (elementBan !== undefined) {
						report(element, element.value, elementBan);
					}
				}
			}
		};

		return {
			ImportDeclaration(node) {
				for (const specifier of node.specifiers) {
					if (specifier.type === TSESTree.AST_NODE_TYPES.ImportSpecifier) {
						const importedName = getModuleName(specifier.imported);
						const importedBan = banByName.get(importedName);
						if (importedBan !== undefined) {
							report(specifier, importedName, importedBan);
							continue;
						}
						const localBan = banByName.get(specifier.local.name);
						if (localBan !== undefined) {
							report(specifier, specifier.local.name, localBan);
						}
						continue;
					}
					if (
						specifier.type === TSESTree.AST_NODE_TYPES.ImportDefaultSpecifier ||
						specifier.type === TSESTree.AST_NODE_TYPES.ImportNamespaceSpecifier
					) {
						const localBan = banByName.get(specifier.local.name);
						if (localBan !== undefined) {
							report(specifier, specifier.local.name, localBan);
						}
					}
				}
			},
			ExportAllDeclaration(node) {
				if (node.exported === null) return;
				const exportedName = getModuleName(node.exported);
				const exportedBan = banByName.get(exportedName);
				if (exportedBan !== undefined) {
					report(node.exported, exportedName, exportedBan);
				}
			},
			ExportNamedDeclaration(node) {
				for (const specifier of node.specifiers) {
					const localName = getModuleName(specifier.local);
					const localBan = banByName.get(localName);
					if (localBan !== undefined) {
						report(specifier, localName, localBan);
						continue;
					}
					const exportedName = getModuleName(specifier.exported);
					const exportedBan = banByName.get(exportedName);
					if (exportedBan !== undefined) {
						report(specifier, exportedName, exportedBan);
					}
				}
			},
			VariableDeclarator(node) {
				if (node.id.type !== TSESTree.AST_NODE_TYPES.Identifier) return;
				const ban = banByName.get(node.id.name);
				if (ban !== undefined) {
					report(node.id, node.id.name, ban);
				}
				if (node.id.name === 'stubs' && node.init !== null) {
					checkStubArray(node.init);
				}
			},
			Property(node) {
				const keyName = getPropertyKeyName(node);
				if (keyName === undefined) return;

				if (!node.shorthand) {
					const keyBan = banByName.get(keyName);
					if (keyBan !== undefined) {
						report(node.key, keyName, keyBan);
					}
				}

				if (
					keyName === 'name' &&
					node.value.type === TSESTree.AST_NODE_TYPES.Literal &&
					typeof node.value.value === 'string'
				) {
					const valueBan = banByName.get(node.value.value);
					if (valueBan !== undefined) {
						report(node.value, node.value.value, valueBan);
					}
				}

				if (keyName === 'stubs') {
					checkStubArray(node.value);
				}
			},
			Program(program) {
				if (!context.filename.endsWith('.vue')) return;

				const parserServices: Record<string, unknown> = context.sourceCode.parserServices ?? {};
				if (typeof parserServices.defineTemplateBodyVisitor === 'function') {
					for (const { tag, ban, loc } of findRemovedTemplateTagsInSource(
						context.sourceCode.text,
					)) {
						context.report({
							loc: {
								start: { line: loc.start.line, column: loc.start.column - 1 },
								end: { line: loc.end.line, column: loc.end.column - 1 },
							},
							messageId: 'noRemovedComponent',
							data: { name: tag, replacement: ban.replacement },
						});
					}
					return;
				}

				const sfc = readFileSync(context.physicalFilename, 'utf8');
				if (!mentionsRemovedTemplateTag(sfc)) return;
				const root = parseSfc(sfc);
				if (!isFirstScriptBlock(root, context.sourceCode.text)) return;

				for (const { tag, ban, loc } of findRemovedTemplateTags(root)) {
					context.report({
						node: program,
						messageId: 'noRemovedComponentAt',
						data: {
							name: tag,
							replacement: ban.replacement,
							line: loc.start.line,
							column: loc.start.column,
						},
					});
				}
			},
		};
	},
});

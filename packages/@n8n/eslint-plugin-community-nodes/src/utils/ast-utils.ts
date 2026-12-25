import type { TSESTree } from '@typescript-eslint/utils';
import { AST_NODE_TYPES, ASTUtils } from '@typescript-eslint/utils';
import { distance } from 'fastest-levenshtein';

function implementsInterface(node: TSESTree.ClassDeclaration, interfaceName: string): boolean {
	return (
		node.implements?.some(
			(impl) =>
				impl.type === AST_NODE_TYPES.TSClassImplements &&
				impl.expression.type === AST_NODE_TYPES.Identifier &&
				impl.expression.name === interfaceName,
		) ?? false
	);
}

export function isNodeTypeClass(node: TSESTree.ClassDeclaration): boolean {
	if (implementsInterface(node, 'INodeType')) {
		return true;
	}

	if (node.superClass?.type === AST_NODE_TYPES.Identifier && node.superClass.name === 'Node') {
		return true;
	}

	return false;
}

export function isCredentialTypeClass(node: TSESTree.ClassDeclaration): boolean {
	return implementsInterface(node, 'ICredentialType');
}

/** Matches this plugin's convention for identifying trigger nodes: class name ends with `Trigger`. */
export function isTriggerNodeClass(node: TSESTree.ClassDeclaration): boolean {
	return node.id?.name.endsWith('Trigger') ?? false;
}

export function hasTriggerGroup(descriptionValue: TSESTree.ObjectExpression): boolean {
	const groupArray = findArrayLiteralProperty(descriptionValue, 'group');
	return (
		groupArray?.elements.some(
			(element) => element?.type === AST_NODE_TYPES.Literal && element.value === 'trigger',
		) ?? false
	);
}

/**
 * `group` is the authoritative signal for "is this a trigger node" (also catches e.g. Cron,
 * Webhook, versioned `*TriggerV1` classes); the name suffix is kept as a fallback for dynamic
 * `group` values.
 */
export function isTriggerNode(
	node: TSESTree.ClassDeclaration,
	descriptionValue: TSESTree.ObjectExpression,
): boolean {
	return hasTriggerGroup(descriptionValue) || isTriggerNodeClass(node);
}

/** `NodeConnectionTypes`, or `n8n_workflow_1.NodeConnectionTypes` as CommonJS compiles it */
function isNodeConnectionTypes(node: TSESTree.Expression): boolean {
	const name =
		node.type === AST_NODE_TYPES.MemberExpression && !node.computed ? node.property : node;
	return name.type === AST_NODE_TYPES.Identifier && name.name === 'NodeConnectionTypes';
}

/**
 * Returns whether a connection entry is `main`, or null when it is only known at
 * runtime. The entry can be a string, `NodeConnectionTypes.X`, or `{ type: … }`.
 */
export function isMainConnection(element: TSESTree.Node | null | undefined): boolean | null {
	const connection =
		element?.type === AST_NODE_TYPES.ObjectExpression
			? (findStaticProperty(element, 'type')?.value ?? null)
			: (element ?? null);
	const value = getStringLiteralValue(connection);
	if (value !== null) return value === 'main';

	if (
		connection?.type === AST_NODE_TYPES.MemberExpression &&
		isNodeConnectionTypes(connection.object)
	) {
		const key =
			!connection.computed && connection.property.type === AST_NODE_TYPES.Identifier
				? connection.property.name
				: getStringLiteralValue(connection.property);
		if (key !== null) return key === 'Main';
	}
	return null;
}

export function isAiOnlyNode(descriptionValue: TSESTree.ObjectExpression): boolean {
	const outputs = findArrayLiteralProperty(descriptionValue, 'outputs');
	const inputs = findArrayLiteralProperty(descriptionValue, 'inputs');
	if (!outputs || inputs?.elements.length !== 0) return false;

	return outputs.elements.some((element) => isMainConnection(element) === false);
}

/**
 * Returns the name a property key stands for, or null when it is only known at
 * runtime. `delete`, `'delete'` and `['delete']` all name the same property, so
 * how the key is written must not decide whether a rule sees it.
 */
export function getPropertyKeyName(
	property: TSESTree.Property | TSESTree.PropertyDefinition | TSESTree.MethodDefinition,
): string | null {
	const { key } = property;

	if (key.type === AST_NODE_TYPES.Literal) {
		return key.value === null ? null : String(key.value);
	}

	// A computed key still names one property when it is a template without
	// substitutions; written plainly, an identifier is the name itself.
	if (key.type === AST_NODE_TYPES.TemplateLiteral) {
		return key.expressions.length === 0 ? (key.quasis[0]?.value.cooked ?? null) : null;
	}

	if (key.type === AST_NODE_TYPES.Identifier) {
		return property.computed ? null : key.name;
	}

	return null;
}

export function findClassProperty(
	node: TSESTree.ClassDeclaration,
	propertyName: string,
): TSESTree.PropertyDefinition | null {
	const property = node.body.body.find(
		(member) =>
			member.type === AST_NODE_TYPES.PropertyDefinition &&
			getPropertyKeyName(member) === propertyName,
	);
	return property?.type === AST_NODE_TYPES.PropertyDefinition ? property : null;
}

/**
 * Returns the expression behind TypeScript assertions and non-null assertions.
 */
export function unwrapExpression(node: TSESTree.Node | null): TSESTree.Node | null {
	let current = node;
	while (
		current?.type === AST_NODE_TYPES.TSAsExpression ||
		current?.type === AST_NODE_TYPES.TSSatisfiesExpression ||
		current?.type === AST_NODE_TYPES.TSTypeAssertion ||
		current?.type === AST_NODE_TYPES.TSNonNullExpression
	) {
		current = current.expression;
	}

	return current;
}

function asObjectExpression(node: TSESTree.Node | null): TSESTree.ObjectExpression | null {
	const current = unwrapExpression(node);
	return current?.type === AST_NODE_TYPES.ObjectExpression ? current : null;
}

function findConstructorAssignedDescription(
	node: TSESTree.ClassDeclaration,
): TSESTree.ObjectExpression | null {
	const constructor = node.body.body.find(
		(member) => member.type === AST_NODE_TYPES.MethodDefinition && member.kind === 'constructor',
	);
	if (constructor?.type !== AST_NODE_TYPES.MethodDefinition) {
		return null;
	}

	for (const statement of constructor.value.body?.body ?? []) {
		if (statement.type !== AST_NODE_TYPES.ExpressionStatement) continue;

		const { expression } = statement;
		if (
			expression.type === AST_NODE_TYPES.AssignmentExpression &&
			expression.operator === '=' &&
			expression.left.type === AST_NODE_TYPES.MemberExpression &&
			expression.left.object.type === AST_NODE_TYPES.ThisExpression &&
			expression.left.property.type === AST_NODE_TYPES.Identifier &&
			expression.left.property.name === 'description'
		) {
			const description = asObjectExpression(expression.right);
			if (description) {
				return description;
			}
		}
	}

	return null;
}

/**
 * Returns the `description` object literal of a node class. Versioned nodes
 * follow the layout in the node-building docs and assign `this.description` in
 * their constructor, so look there when the class property has no initializer.
 */
export function findNodeDescriptionObject(
	node: TSESTree.ClassDeclaration,
): TSESTree.ObjectExpression | null {
	const property = findClassProperty(node, 'description');
	const propertyValue = asObjectExpression(property?.value ?? null);
	if (propertyValue) {
		return propertyValue;
	}

	return findConstructorAssignedDescription(node);
}

export function findObjectProperty(
	obj: TSESTree.ObjectExpression,
	propertyName: string,
): TSESTree.Property | null {
	const property = obj.properties.find(
		(prop) => prop.type === AST_NODE_TYPES.Property && getPropertyKeyName(prop) === propertyName,
	);
	return property?.type === AST_NODE_TYPES.Property ? property : null;
}

/**
 * Returns the property that sets `name` last, null when no property sets it, or
 * undefined when a later spread or computed key could replace it.
 */
export function findStaticProperty(
	object: TSESTree.ObjectExpression,
	name: string,
): TSESTree.Property | null | undefined {
	for (const property of [...object.properties].reverse()) {
		if (property.type !== AST_NODE_TYPES.Property) return undefined;
		const key = getPropertyKeyName(property);
		if (key === null) return undefined;
		if (key === name) return property;
	}
	return null;
}

export function getLiteralValue(node: TSESTree.Node | null): string | boolean | number | null {
	if (node?.type === AST_NODE_TYPES.Literal) {
		return node.value as string | boolean | number | null;
	}
	return null;
}

export function getStringLiteralValue(node: TSESTree.Node | null): string | null {
	const value = getLiteralValue(node);
	return typeof value === 'string' ? value : null;
}

export function getModulePath(node: TSESTree.Node | null): string | null {
	const stringValue = getStringLiteralValue(node);
	if (stringValue) {
		return stringValue;
	}

	if (
		node?.type === AST_NODE_TYPES.TemplateLiteral &&
		node.expressions.length === 0 &&
		node.quasis.length === 1
	) {
		return node.quasis[0]?.value.cooked ?? null;
	}

	return null;
}

export function getBooleanLiteralValue(node: TSESTree.Node | null): boolean | null {
	const value = getLiteralValue(node);
	return typeof value === 'boolean' ? value : null;
}

export function findJsonProperty(
	obj: TSESTree.ObjectExpression,
	propertyName: string,
): TSESTree.Property | null {
	// JSON.parse keeps the last of duplicate keys, so that is the value n8n sees
	for (const prop of [...obj.properties].reverse()) {
		if (
			prop.type === AST_NODE_TYPES.Property &&
			prop.key.type === AST_NODE_TYPES.Literal &&
			prop.key.value === propertyName
		) {
			return prop;
		}
	}
	return null;
}

export function findArrayLiteralProperty(
	obj: TSESTree.ObjectExpression,
	propertyName: string,
): TSESTree.ArrayExpression | null {
	const property = findObjectProperty(obj, propertyName);
	if (property?.value.type === AST_NODE_TYPES.ArrayExpression) {
		return property.value;
	}
	return null;
}

function isNodePropertiesArrayType(type: TSESTree.TypeNode | undefined): boolean {
	const isNodeProperties = (element: TSESTree.TypeNode | undefined) =>
		element?.type === AST_NODE_TYPES.TSTypeReference &&
		element.typeName.type === AST_NODE_TYPES.Identifier &&
		element.typeName.name === 'INodeProperties';

	if (type?.type === AST_NODE_TYPES.TSArrayType) {
		return isNodeProperties(type.elementType);
	}
	return (
		type?.type === AST_NODE_TYPES.TSTypeReference &&
		type.typeName.type === AST_NODE_TYPES.Identifier &&
		type.typeName.name === 'Array' &&
		isNodeProperties(type.typeArguments?.params[0])
	);
}

/**
 * Returns the array literal of a variable typed as `INodeProperties[]`, so
 * that rules also check node properties defined outside a node class
 */
export function findNodePropertiesArray(
	declarator: TSESTree.VariableDeclarator,
): TSESTree.ArrayExpression | null {
	let isTyped = isNodePropertiesArrayType(declarator.id.typeAnnotation?.typeAnnotation);
	let current: TSESTree.Node | null = declarator.init;
	while (
		current?.type === AST_NODE_TYPES.TSAsExpression ||
		current?.type === AST_NODE_TYPES.TSSatisfiesExpression
	) {
		isTyped ||= isNodePropertiesArrayType(current.typeAnnotation);
		current = current.expression;
	}
	return isTyped && current?.type === AST_NODE_TYPES.ArrayExpression ? current : null;
}

export function hasArrayLiteralValue(
	node: TSESTree.PropertyDefinition,
	searchValue: string,
): boolean {
	if (node.value?.type !== AST_NODE_TYPES.ArrayExpression) return false;

	return node.value.elements.some(
		(element) =>
			element?.type === AST_NODE_TYPES.Literal &&
			typeof element.value === 'string' &&
			element.value === searchValue,
	);
}

export function getTopLevelObjectInJson(
	node: TSESTree.ObjectExpression,
): TSESTree.ObjectExpression | null {
	// In a JSON file parsed as JS, the root object is the sole expression of
	// the program, so its parent is an ExpressionStatement. Anything else
	// (Property, ArrayExpression, etc.) is nested and must not be treated as
	// the package root.
	if (node.parent?.type !== AST_NODE_TYPES.ExpressionStatement) {
		return null;
	}
	return node;
}

export function isFileType(filename: string, extension: string): boolean {
	return filename.endsWith(extension);
}

export function isDirectRequireCall(node: TSESTree.CallExpression): boolean {
	return (
		node.callee.type === AST_NODE_TYPES.Identifier &&
		node.callee.name === 'require' &&
		node.arguments.length > 0
	);
}

export function isRequireMemberCall(node: TSESTree.CallExpression): boolean {
	return (
		node.callee.type === AST_NODE_TYPES.MemberExpression &&
		node.callee.object.type === AST_NODE_TYPES.Identifier &&
		node.callee.object.name === 'require' &&
		node.arguments.length > 0
	);
}

export function extractCredentialInfoFromArray(
	element: TSESTree.ArrayExpression['elements'][number],
): { name: string; testedBy?: string; node: TSESTree.Node } | null {
	if (!element) return null;

	const stringValue = getStringLiteralValue(element);
	if (stringValue) {
		return { name: stringValue, node: element };
	}

	if (element.type === AST_NODE_TYPES.ObjectExpression) {
		const nameProperty = findObjectProperty(element, 'name');
		const testedByProperty = findObjectProperty(element, 'testedBy');

		if (nameProperty) {
			const nameValue = getStringLiteralValue(nameProperty.value);
			const testedByValue = testedByProperty
				? getStringLiteralValue(testedByProperty.value)
				: undefined;

			if (nameValue) {
				return {
					name: nameValue,
					testedBy: testedByValue ?? undefined,
					node: nameProperty.value,
				};
			}
		}
	}

	return null;
}

export function extractCredentialNameFromArray(
	element: TSESTree.ArrayExpression['elements'][number],
): { name: string; node: TSESTree.Node } | null {
	const info = extractCredentialInfoFromArray(element);
	return info ? { name: info.name, node: info.node } : null;
}

/** Matches the `this.helpers` MemberExpression (the object part of `this.helpers.foo`). */
export function isThisHelpersAccess(node: TSESTree.MemberExpression): boolean {
	return (
		node.object?.type === AST_NODE_TYPES.MemberExpression &&
		node.object.object?.type === AST_NODE_TYPES.ThisExpression &&
		node.object.property?.type === AST_NODE_TYPES.Identifier &&
		node.object.property.name === 'helpers'
	);
}

/** Execution context interfaces from `n8n-workflow` that expose a `helpers` object. */
export const EXECUTION_CONTEXT_TYPES = new Set([
	'IAllExecuteFunctions',
	'ICredentialTestFunctions',
	'IExecuteFunctions',
	'IExecutePaginationFunctions',
	'IExecuteSingleFunctions',
	'IHookFunctions',
	'ILoadOptionsFunctions',
	'IPollFunctions',
	'ISupplyDataFunctions',
	'ITriggerFunctions',
	'IWebhookFunctions',
]);

/**
 * Matches `<receiver>.helpers.<method>` for any receiver, and a bare `helpers.<method>` left by
 * destructuring. Deliberately does not identify the receiver: the rule runs without type
 * information, so callers gate this on the file importing an execution context type instead.
 */
export function isHelpersAccess(node: TSESTree.MemberExpression): boolean {
	if (node.object.type === AST_NODE_TYPES.Identifier) {
		return node.object.name === 'helpers';
	}

	return (
		node.object.type === AST_NODE_TYPES.MemberExpression &&
		node.object.property.type === AST_NODE_TYPES.Identifier &&
		node.object.property.name === 'helpers'
	);
}

/**
 * Matches `$execution.<property>` and member chains that end in `$execution`, such as
 * `this.getWorkflowDataProxy(0).$execution.<property>`.
 */
export function isExecutionAccess(node: TSESTree.MemberExpression): boolean {
	if (node.object.type === AST_NODE_TYPES.Identifier) {
		return node.object.name === '$execution';
	}

	return (
		node.object.type === AST_NODE_TYPES.MemberExpression &&
		ASTUtils.getPropertyName(node.object) === '$execution'
	);
}

/** Matches a call expression of the form `this.methodName(...)`. */
export function isThisMethodCall(node: TSESTree.CallExpression, method: string): boolean {
	return (
		node.callee.type === AST_NODE_TYPES.MemberExpression &&
		node.callee.object.type === AST_NODE_TYPES.ThisExpression &&
		node.callee.property.type === AST_NODE_TYPES.Identifier &&
		node.callee.property.name === method
	);
}

/** Matches a call expression of the form `this.helpers.methodName(...)`. */
export function isThisHelpersMethodCall(node: TSESTree.CallExpression, method: string): boolean {
	return (
		node.callee.type === AST_NODE_TYPES.MemberExpression &&
		node.callee.property.type === AST_NODE_TYPES.Identifier &&
		node.callee.property.name === method &&
		isThisHelpersAccess(node.callee)
	);
}

export function findSimilarStrings(
	target: string,
	candidates: Set<string>,
	maxDistance: number = 3,
	maxResults: number = 3,
): string[] {
	const matches: Array<{ name: string; distance: number }> = [];

	for (const candidate of candidates) {
		const levenshteinDistance = distance(target.toLowerCase(), candidate.toLowerCase());

		if (levenshteinDistance <= maxDistance) {
			matches.push({ name: candidate, distance: levenshteinDistance });
		}
	}

	return matches
		.sort((a, b) => a.distance - b.distance)
		.slice(0, maxResults)
		.map((match) => match.name);
}

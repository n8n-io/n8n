import type { TSESTree } from '@typescript-eslint/utils';
import { AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { NodePropertyTypes } from 'n8n-workflow';

import {
	isNodeTypeClass,
	isTriggerNode,
	findNodeDescriptionObject,
	findArrayLiteralProperty,
	findObjectProperty,
	getBooleanLiteralValue,
	getPropertyKeyName,
	getStringLiteralValue,
	isFileType,
	createRule,
} from '../utils/index.js';

/**
 * The containers that hold non-required fields. Exempt, because they are the
 * place this rule moves fields into. The rule does not check the container
 * name: `additionalFields`, `options`, `updateFields` and `filters` are all
 * usual names.
 *
 * `satisfies NodePropertyTypes[]` keeps these lists tied to the property types
 * `n8n-workflow` declares, so a renamed or removed type fails the typecheck
 * instead of silently turning an exemption off.
 */
const CONTAINER_TYPES = new Set<string>([
	'collection',
	'fixedCollection',
] satisfies NodePropertyTypes[]);

/** Types that show information, position a UI slot, or hold no user input. */
const NON_INPUT_TYPES = new Set<string>([
	'notice',
	'callout',
	'hidden',
	'curlImport',
	'credentials',
] satisfies NodePropertyTypes[]);

/**
 * Selectors that decide which other fields n8n shows. They belong at the top
 * level even when they are not required, so the user picks what to do first.
 */
const SELECTOR_FIELD_NAMES = new Set(['resource', 'operation', 'authentication']);

/**
 * Standard top-level controls from the n8n node UI guidelines, paired with the
 * property types they are valid for. Matching both name and type prevents the
 * exemption from hiding unrelated optional fields that reuse the same name.
 */
const STANDARD_TOP_LEVEL_CONTROLS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
	['simplify', new Set<string>(['boolean'] satisfies NodePropertyTypes[])],
	['simple', new Set<string>(['boolean'] satisfies NodePropertyTypes[])],
	['returnAll', new Set<string>(['boolean'] satisfies NodePropertyTypes[])],
	['limit', new Set<string>(['number'] satisfies NodePropertyTypes[])],
	['mode', new Set<string>(['options'] satisfies NodePropertyTypes[])],
]);

/** Primary event selectors on trigger nodes, equivalent to `resource` and `operation`. */
const TRIGGER_SELECTOR_NAMES = new Set(['event', 'events', 'triggerOn']);
const TRIGGER_SELECTOR_TYPES = new Set<string>([
	'options',
	'multiOptions',
] satisfies NodePropertyTypes[]);

export const NonRequiredFieldsInCollectionRule = createRule({
	name: 'non-required-fields-in-collection',
	meta: {
		type: 'suggestion',
		docs: {
			description:
				'Enforce that non-required node fields live in an "Additional Options" or "Additional Fields" collection',
		},
		messages: {
			nonRequiredFieldAtTopLevel:
				'"{{ field }}" is not marked as required. Set "required: true" if users must fill it in, or move it into an "Additional Options" or "Additional Fields" collection.',
		},
		schema: [],
	},
	defaultOptions: [],
	create(context) {
		if (!isFileType(context.filename, '.node.ts')) {
			return {};
		}

		const isRequired = (property: TSESTree.ObjectExpression): boolean => {
			const requiredProperty = findObjectProperty(property, 'required');
			if (!requiredProperty) {
				return false;
			}

			// A non-literal value (e.g. a variable) is unknowable at lint time, so
			// treat the field as required rather than report a guess.
			return getBooleanLiteralValue(requiredProperty.value) !== false;
		};

		const isNodeSetting = (property: TSESTree.ObjectExpression): boolean => {
			const settingProperty = findObjectProperty(property, 'isNodeSetting');
			return settingProperty ? getBooleanLiteralValue(settingProperty.value) === true : false;
		};

		const isExemptField = (name: string, type: string | null, isTrigger: boolean): boolean => {
			if (SELECTOR_FIELD_NAMES.has(name)) {
				return true;
			}

			if (type && (CONTAINER_TYPES.has(type) || NON_INPUT_TYPES.has(type))) {
				return true;
			}

			if (type && STANDARD_TOP_LEVEL_CONTROLS.get(name)?.has(type)) {
				return true;
			}

			if (
				isTrigger &&
				type &&
				TRIGGER_SELECTOR_NAMES.has(name) &&
				TRIGGER_SELECTOR_TYPES.has(type)
			) {
				return true;
			}

			return false;
		};

		const checkProperties = (
			propertiesArray: TSESTree.ArrayExpression,
			isTrigger: boolean,
		): void => {
			for (const element of propertiesArray.elements) {
				if (element?.type !== AST_NODE_TYPES.ObjectExpression) {
					continue;
				}

				const nameProperty = findObjectProperty(element, 'name');
				const name = nameProperty ? getStringLiteralValue(nameProperty.value) : null;
				if (!name) {
					continue;
				}

				const typeProperty = findObjectProperty(element, 'type');
				const type = typeProperty ? getStringLiteralValue(typeProperty.value) : null;
				if (isNodeSetting(element) || isExemptField(name, type, isTrigger)) {
					continue;
				}

				if (isRequired(element)) {
					continue;
				}

				context.report({
					node: element,
					messageId: 'nonRequiredFieldAtTopLevel',
					data: { field: name },
				});
			}
		};

		const isTrigger = (
			node: TSESTree.ClassDeclaration,
			description: TSESTree.ObjectExpression,
		): boolean => {
			if (isTriggerNode(node, description)) {
				return true;
			}

			// Versioned triggers often spread `...baseDescription` (which carries
			// `group: ['trigger']`), so also check trigger-only signals on the class.
			const pollingProperty = findObjectProperty(description, 'polling');
			if (pollingProperty && getBooleanLiteralValue(pollingProperty.value) === true) {
				return true;
			}

			return node.body.body.some((member) => {
				if (member.type !== AST_NODE_TYPES.MethodDefinition) {
					return false;
				}
				const methodName = getPropertyKeyName(member);
				return methodName === 'poll' || methodName === 'trigger';
			});
		};

		return {
			ClassDeclaration(node) {
				if (!isNodeTypeClass(node)) {
					return;
				}

				const description = findNodeDescriptionObject(node);
				if (!description) {
					return;
				}

				const propertiesArray = findArrayLiteralProperty(description, 'properties');
				if (!propertiesArray) {
					return;
				}

				checkProperties(propertiesArray, isTrigger(node, description));
			},
		};
	},
});

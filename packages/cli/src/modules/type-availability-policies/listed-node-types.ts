import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

import { GatewayActionsFlagGate } from '@/services/gateway-actions-flag-gate';
import { NodeTypes } from '@/node-types';

import { HiddenNodeTypes } from './hidden-node-types';
import { policedNodeBaseName } from './package-resolver';
import type { PolicyRule } from './policy-rule.types';

type ListedType = { readonly name: string; readonly matchedRuleId: string | null };

/** Picks the types an admin page lists, from what one scope's policy alone decides for each type. */
export type ListTypes = <T extends ListedType>(types: T[], rules: readonly PolicyRule[]) => T[];

/**
 * The node types that a policy page lists. Two kinds of type get no row unless a rule of their own
 * decides them, because the admin must see that rule to undo it:
 * - a tool variant (generated, or a tool node that follows a base node) has the access of its base;
 * - a hidden type is not something an admin picks.
 *
 * `matchedRuleId` must come from one scope's policy alone, and `rules` from the same read.
 */
export function listedNodeTypes<T extends ListedType>(
	types: readonly T[],
	options: {
		/** The base node type that a `name` rule also matches a type by (`policedNodeBaseName`). */
		baseNameOf: (name: string) => string;
		hiddenTypes: ReadonlySet<string>;
		rules: readonly PolicyRule[];
	},
): T[] {
	const matchedRuleIdByName = new Map(types.map((type) => [type.name, type.matchedRuleId]));
	const nameRuleIds = new Set(
		options.rules.flatMap((rule) => (rule.selector.kind === 'name' ? [rule.id] : [])),
	);

	return types.filter((type) => {
		const baseName = options.baseNameOf(type.name);
		if (baseName !== type.name && type.matchedRuleId === matchedRuleIdByName.get(baseName)) {
			return false;
		}

		return (
			!options.hiddenTypes.has(type.name) ||
			(type.matchedRuleId !== null && nameRuleIds.has(type.matchedRuleId))
		);
	});
}

@Service()
export class ListedNodeTypes {
	constructor(
		private readonly nodeTypes: NodeTypes,
		private readonly hiddenNodeTypes: HiddenNodeTypes,
		private readonly gatewayActions: GatewayActionsFlagGate,
	) {}

	async filter(user: User): Promise<ListTypes> {
		const hiddenTypes = await this.hiddenNodeTypes.get(await this.gatewayActions.isEnabled(user));

		return (types, rules) =>
			listedNodeTypes(types, {
				baseNameOf: (name) => policedNodeBaseName(this.nodeTypes, name),
				hiddenTypes,
				rules,
			});
	}
}

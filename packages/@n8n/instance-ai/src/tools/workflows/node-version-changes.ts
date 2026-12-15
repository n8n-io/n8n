import type {
	InstanceAiNodeVersionChange,
	InstanceAiNodeVersionChangesResult,
	InstanceAiNodeVersionOutcome,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { DEFAULT_PLACEHOLDER, redactText } from '@n8n/utils/redaction/redact-text';
import { isSensitiveKey } from '@n8n/utils/redaction/sensitive-key';
import type { NodeJSON, WorkflowJSON } from '@n8n/workflow-sdk';
import {
	NodeHelpers,
	isResourceLocatorValue,
	type INode,
	type INodeParameters,
} from 'n8n-workflow';
import { isDeepStrictEqual } from 'node:util';

import { counterpartFinder } from './workflow-node-diff';
import type { InstanceAiContext } from '../../types';

/** Tells the model how to reply when the save result has the list. */
export const NODE_VERSION_CHANGES_NOTE =
	'The chat shows `nodeVersionChanges` under the save step. Do not repeat this list in the reply. Do not contradict it. Name only the `setAside` rows, by their `label`, because their old values did not carry over and the user must check them. Do not quote their values. When a node has `outcomesOmitted`, the list does not show all its changes. Tell the user to open that node and check its settings.';

const MAX_TEXT_LENGTH = 120;
/** Outcomes of one save, over all nodes. The save result goes to the model. */
const MAX_OUTCOMES = 50;
/** Bounds the cost of the secret scan of one value. */
const MAX_SCAN_LENGTH = 16_000;
/**
 * Scan budget of one save, in characters. Bounds the scan time of one save. The function checks
 * it before each row, so the last row can pass it by 2 values of `MAX_SCAN_LENGTH`.
 */
const MAX_SCAN_TOTAL = 100_000;

type ParameterPath = Array<string | number>;

const isParameters = (value: unknown): value is INodeParameters => isRecord(value);

// An empty value gives the user nothing to set again.
const isBlank = (value: unknown): boolean =>
	value === '' ||
	value === null ||
	value === undefined ||
	(isResourceLocatorValue(value)
		? isBlank(value.value)
		: typeof value === 'object' && Object.keys(value).length === 0);

/** A resource locator shows as its value. The mode and the cached name do not show. */
const unwrapLocator = (value: unknown): unknown =>
	isResourceLocatorValue(value) ? value.value : value;

/** Cuts a text at `limit`. The cut does not leave the first half of a surrogate pair. */
const cut = (text: string, limit: number) => text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');

const shorten = (text: string) =>
	text.length <= MAX_TEXT_LENGTH ? text : `${cut(text, MAX_TEXT_LENGTH)}...`;

/** Reads each segment as one key, because a parameter name can contain a dot. */
function valueAtPath(root: unknown, path: ParameterPath): unknown {
	let current = root;
	for (const segment of path) {
		// Stryker disable next-line ConditionalExpression,LogicalOperator: a name reads only the length of a list, and the new version has no list at a name of the path
		if (Array.isArray(current) && typeof segment === 'number') {
			const items: unknown[] = current;
			current = items[segment];
		} else if (isRecord(current) && Object.hasOwn(current, segment)) {
			current = current[segment];
		} else {
			return undefined;
		}
	}
	return current;
}

/** A list row that holds a secret, for example the `X-API-Key` row of a header list. */
const isSensitiveRow = (row: unknown) =>
	isRecord(row) &&
	// Stryker disable next-line ConditionalExpression: the check is for typing, the pattern does not match a name that is absent
	[row.name, row.key].some((name) => typeof name === 'string' && isSensitiveKey(name));

/** The fields that name a row. They stay visible in a sensitive row. */
const ROW_LABEL_FIELDS = new Set(['name', 'key', 'type']);

/**
 * A field of a sensitive row that can hold the secret. The field is not always `value`: a row of
 * the Set node can hold it in `stringValue`.
 */
const isSecretField = (field: string, row: unknown) =>
	!ROW_LABEL_FIELDS.has(field) && isSensitiveRow(row);

/**
 * Returns a boolean, or the masked text of a value.
 * `root` holds the row of a nested value. The function reads it only for a path of 2 or more
 * segments. The function takes the scanned length from `scanBudget`.
 */
function formatValue(
	value: unknown,
	path: ParameterPath,
	root: unknown,
	passwordNames: Set<string>,
	scanBudget: { left: number },
): string | boolean {
	// The helper gives no path that ends in an index today. If it does, the name before the index
	// counts.
	// Stryker disable next-line StringLiteral,ConditionalExpression: a path from the helper ends in a name
	const leaf = path.findLast((segment): segment is string => typeof segment === 'string') ?? '';
	const isNested = path.length > 1;

	if (passwordNames.has(leaf)) return DEFAULT_PLACEHOLDER;
	if (isNested && isSecretField(leaf, valueAtPath(root, path.slice(0, path.lastIndexOf(leaf))))) {
		return DEFAULT_PLACEHOLDER;
	}
	if (typeof value === 'boolean') return value;
	// A top-level `nodeCredentialType` holds the name of a credential type, not a secret.
	if ((isNested || leaf !== 'nodeCredentialType') && isSensitiveKey(leaf))
		return DEFAULT_PLACEHOLDER;

	// `redactDeep` from `@n8n/utils` does not fit: it also masks a boolean under a secret name,
	// and it has no rule for password names or rows.
	// `JSON.stringify` returns `undefined` for a value that is `undefined`.
	const shown = unwrapLocator(value);
	const text =
		typeof shown === 'string'
			? shown
			: String(
					JSON.stringify(shown, function (this: unknown, key: string, nested: unknown) {
						const isSecret =
							passwordNames.has(key) ||
							(typeof nested !== 'boolean' && isSensitiveKey(key)) ||
							isSecretField(key, this);
						if (isSecret) return DEFAULT_PLACEHOLDER;
						// JSON writes a line break as `\n`, and the scan then does not find a secret at the
						// start of a line.
						return typeof nested === 'string' ? nested.replace(/\s+/g, ' ') : nested;
					}),
				);

	// The function drops the text after the limit. A masked span shrinks, so an unscanned tail
	// could move into the visible part.
	const scanned = cut(text, MAX_SCAN_LENGTH);
	scanBudget.left -= scanned.length;
	return shorten(redactText(scanned).text);
}

/**
 * Returns one entry for each node whose version changed in this save, when the save can compare
 * the two versions (same node type, both versions installed). An entry lists the values that did
 * not carry over, the defaults that changed and the values that the model mapped. Past the
 * limits, `outcomesOmitted` counts the rows that are not listed.
 * The return value is the set of result fields, so it is empty when no entry exists.
 */
export function collectNodeVersionChanges(
	workflow: WorkflowJSON,
	savedWorkflow: WorkflowJSON | undefined,
	context: Pick<InstanceAiContext, 'nodeTypesProvider' | 'logger'>,
): InstanceAiNodeVersionChangesResult {
	const nodeTypes = context.nodeTypesProvider;
	if (!savedWorkflow || !nodeTypes) return {};

	const findCounterpart = counterpartFinder(savedWorkflow);
	// The first built node keeps a duplicated id, as in the save.
	const builtById = new Map<string, NodeJSON>();
	for (const node of workflow.nodes) {
		if (node.id && !builtById.has(node.id)) builtById.set(node.id, node);
	}
	const pairedSavedNodes = new Set<NodeJSON>();
	const nodeVersionChanges: InstanceAiNodeVersionChange[] = [];
	let outcomeCount = 0;
	const scanBudget = { left: MAX_SCAN_TOTAL };

	for (const node of workflow.nodes) {
		const saved = findCounterpart(node);
		if (!saved) continue;
		// A new node can take the name of a renamed node. The save keeps the id on the renamed node.
		const idHolder = builtById.get(saved.id);
		if (idHolder && idHolder !== node && findCounterpart(idHolder) === saved) continue;
		// Two built nodes can have one name. The first one gets the entry.
		if (pairedSavedNodes.has(saved)) continue;
		pairedSavedNodes.add(saved);
		if (saved.type !== node.type) continue;

		// Some stored workflows hold the version as text.
		const fromVersion = Number(saved.typeVersion ?? 1);
		const toVersion = Number(node.typeVersion ?? 1);
		if (fromVersion === toVersion) continue;

		try {
			const from = nodeTypes.getByNameAndVersion(node.type, fromVersion).description;
			const to = nodeTypes.getByNameAndVersion(node.type, toVersion).description;
			// A node type with one description returns it for a version that it does not have.
			if (
				![from.version].flat().includes(fromVersion) ||
				![to.version].flat().includes(toVersion)
			) {
				continue;
			}

			const storedParameters = isParameters(saved.parameters) ? saved.parameters : {};
			const stored: INode = {
				id: saved.id,
				// Stryker disable next-line StringLiteral,LogicalOperator: the name does not reach the result
				name: saved.name ?? '',
				type: saved.type,
				typeVersion: fromVersion,
				// Stryker disable next-line ArrayDeclaration,LogicalOperator: the position does not reach the result
				position: saved.position ?? [0, 0],
				parameters: storedParameters,
			};
			// The helper reads each value as set by the user, so remove the default values first.
			const parameters =
				NodeHelpers.getNodeParameters(
					from.properties,
					storedParameters,
					false,
					false,
					stored,
					from,
				) ?? {};
			const { setAside, changedDefaults } = NodeHelpers.carryOverNodeParameters(
				{ ...stored, parameters },
				from,
				to,
				toVersion,
			);

			const passwordNames = NodeHelpers.collectPasswordNames([
				...from.properties,
				...to.properties,
			]);
			const builtParameters = isParameters(node.parameters) ? node.parameters : {};
			// The new version reads only the parameters that it has and shows.
			const readParameters =
				NodeHelpers.getNodeParameters(
					to.properties,
					builtParameters,
					true,
					false,
					{ typeVersion: toVersion },
					to,
				) ?? {};
			const outcomes: InstanceAiNodeVersionOutcome[] = [];
			let outcomesOmitted = 0;
			// Past a limit, the function counts a row and does not format its values.
			const addOutcome = (makeOutcome: () => InstanceAiNodeVersionOutcome) => {
				if (outcomeCount + outcomes.length < MAX_OUTCOMES && scanBudget.left > 0) {
					outcomes.push(makeOutcome());
				} else {
					outcomesOmitted++;
				}
			};

			for (const { name, path, displayName, value } of setAside) {
				if (isBlank(value)) continue;
				const written = valueAtPath(builtParameters, path);
				// A written value that the new version does not read is not a mapped value. The check
				// reads one path, so a value that the model moves to another parameter is set aside.
				const isMapped = !isBlank(written) && valueAtPath(readParameters, path) !== undefined;
				// The default strip removes each field that is equal to its default, so read the
				// value and its row from the stored parameters.
				const old = valueAtPath(storedParameters, path) ?? value;
				// A parameter that changes between text and a resource locator can keep its value.
				if (
					isMapped &&
					(isResourceLocatorValue(written) || isResourceLocatorValue(old)) &&
					isDeepStrictEqual(unwrapLocator(written), unwrapLocator(old))
				) {
					continue;
				}
				addOutcome(() => ({
					kind: isMapped ? 'mapped' : 'setAside',
					parameter: shorten(name),
					// Two nested values can share a label, so a nested row shows its full name.
					label: shorten(path.length === 1 ? displayName : name),
					oldValue: formatValue(old, path, storedParameters, passwordNames, scanBudget),
					...(isMapped
						? {
								newValue: formatValue(written, path, builtParameters, passwordNames, scanBudget),
							}
						: {}),
				}));
			}

			for (const { name, displayName, oldDefault, newDefault } of changedDefaults) {
				const written = Object.hasOwn(builtParameters, name) ? builtParameters[name] : undefined;
				const next = written === undefined ? newDefault : written;
				// A parameter that becomes a resource locator can keep its value, for example `public`.
				if (isDeepStrictEqual(unwrapLocator(next), unwrapLocator(oldDefault))) continue;
				addOutcome(() => ({
					kind: 'changedDefault',
					parameter: shorten(name),
					label: shorten(displayName),
					oldValue: formatValue(oldDefault, [name], storedParameters, passwordNames, scanBudget),
					newValue: formatValue(next, [name], builtParameters, passwordNames, scanBudget),
				}));
			}

			outcomeCount += outcomes.length;
			nodeVersionChanges.push({
				nodeName: shorten(node.name ?? saved.name ?? node.id),
				fromVersion,
				toVersion,
				outcomes,
				...(outcomesOmitted > 0 ? { outcomesOmitted } : {}),
			});
		} catch (error) {
			// Stryker disable next-line StringLiteral: log text
			context.logger.debug('Skipped the version change summary of a node', {
				nodeType: node.type,
				fromVersion,
				toVersion,
				// Stryker disable next-line StringLiteral: only a thrown value that is not an Error gets this name
				errorName: error instanceof Error ? error.constructor.name : 'unknown',
			});
		}
	}

	return nodeVersionChanges.length > 0 ? { nodeVersionChanges } : {};
}

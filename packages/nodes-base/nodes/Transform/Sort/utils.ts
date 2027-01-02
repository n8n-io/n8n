import lt from 'lodash/lt';
import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { JsTaskRunnerSandbox } from '../../Code/JsTaskRunnerSandbox';

const returnRegExp = /\breturn\b/;

export async function sortByCode(this: IExecuteFunctions): Promise<INodeExecutionData[]> {
	const userCode = this.getNodeParameter('code', 0) as string;
	if (!returnRegExp.test(userCode)) {
		throw new NodeOperationError(
			this.getNode(),
			"Sort code doesn't return. Please add a 'return' statement to your code",
		);
	}

	const mode = this.getMode();
	const items = this.getInputData();
	const code = `return items.sort((a, b) => { ${userCode} })`;
	const chunkSize = undefined;
	const sandbox = new JsTaskRunnerSandbox(mode, this, chunkSize, { items });
	const executionResult = await sandbox.runCode<INodeExecutionData[]>(code);

	return executionResult;
}

const nullishRank = (value: unknown) => (value === undefined ? 2 : value === null ? 1 : 0);

/**
 * Returns true if `a` sorts before `b` in ascending order. Used from Sort node version 1.1.
 *
 * `null` and `undefined` sort after all other values, and `undefined` sorts after `null`.
 * Other values are compared with `lodash/lt`, as in version 1.
 * In version 1, `lodash/lt` returns false in both directions for `null` and a string,
 * so a text field with `null` values was not sorted.
 */
export function isLessThan(a: unknown, b: unknown): boolean {
	const aRank = nullishRank(a);
	const bRank = nullishRank(b);
	if (aRank !== bRank) return aRank < bRank;
	return lt(a, b);
}

import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';

/**
 * Browser steps act on one page, so each step node runs once per execution. Returns the
 * first input item, and warns when the node got more.
 */
export function firstItemOnly(ctx: IExecuteFunctions): INodeExecutionData {
	const items = ctx.getInputData();
	if (items.length > 1) {
		ctx.addExecutionHints({
			message: `This step ran once. It got ${items.length} items, and the browser acts on one page. To repeat the steps for each item, use a Loop Over Items node.`,
			type: 'warning',
			location: 'outputPane',
		});
	}
	return items[0] ?? { json: {} };
}

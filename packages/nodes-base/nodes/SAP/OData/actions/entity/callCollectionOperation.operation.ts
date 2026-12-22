import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';

import { executeBoundOperation } from './boundOperation';

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	return await executeBoundOperation(this, i, 'collection');
}

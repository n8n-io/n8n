import type { IExecuteFunctions, INodeExecutionData, IDataObject } from 'n8n-workflow';

import { metadataDocument, byName } from '../helpers';

/** One item per operation: function imports and unbound V4 imports, then bound actions and functions */
async function executeGetOperations(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const { lists } = await metadataDocument(context, itemIndex);
	const unbound = lists.callables.map((callable) => ({
		name: callable.name,
		kind: callable.type,
		bound: false,
		...(callable.httpMethod ? { httpMethod: callable.httpMethod } : {}),
	}));
	const bound = lists.boundOperations.map((operation) => ({
		name: operation.name,
		kind: operation.kind,
		bound: true,
		namespace: operation.namespace,
		qualifiedName: operation.qualifiedName,
		bindingType: operation.bindingType,
		parameters: operation.parameters,
		...(operation.returnType ? { returnType: operation.returnType } : {}),
	}));
	return [...unbound.sort(byName), ...bound.sort(byName)].map((entry) => ({
		json: entry as IDataObject,
		pairedItem: { item: itemIndex },
	}));
}

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	return await executeGetOperations(this, i);
}

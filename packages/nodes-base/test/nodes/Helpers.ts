import { passthroughEgressFilter } from '@n8n/backend-network/egress';
import get from 'lodash/get';
import { constructExecutionMetaData } from 'n8n-core';
import type { IDataObject, IExecuteFunctions, IGetNodeParameterOptions, INode } from 'n8n-workflow';

export const createMockExecuteFunction = <T = IExecuteFunctions>(
	nodeParameters: IDataObject,
	nodeMock: INode,
	continueBool = false,
) =>
	({
		getNodeParameter(
			parameterName: string,
			_itemIndex: number,
			fallbackValue?: IDataObject,
			options?: IGetNodeParameterOptions,
		) {
			const parameter = options?.extractValue ? `${parameterName}.value` : parameterName;
			return get(nodeParameters, parameter, fallbackValue);
		},
		getNode() {
			return nodeMock;
		},
		getWorkflow() {
			return { id: 'test-workflow-id', name: 'Test Workflow', active: false };
		},
		continueOnFail() {
			return continueBool;
		},
		helpers: {
			constructExecutionMetaData,
			getSecureEgressFilter: () => passthroughEgressFilter,
			withGatewayCreditsBackup: (_credentialsType: string, fetchFn: unknown) => fetchFn,
		},
	}) as unknown as T;

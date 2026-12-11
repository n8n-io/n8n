/* eslint-disable n8n-nodes-base/node-filename-against-convention */
import {
	NodeConnectionTypes,
	READ_ONLY_ANNOTATIONS,
	type INodeTypeDescription,
} from 'n8n-workflow';

import * as mode from './mode';
import { configuredInputs } from '../helpers/utils';

export const versionDescription: INodeTypeDescription = {
	displayName: 'Merge',
	name: 'merge',
	group: ['transform'],
	description: 'Merges data of multiple streams once data from both is available',
	annotations: READ_ONLY_ANNOTATIONS,
	version: [3, 3.1, 3.2, 3.3],
	defaults: {
		name: 'Merge',
	},
	builderHint: {
		searchHint:
			'Mode selection is the single most consequential decision on this node — the wrong mode silently drops or duplicates items rather than erroring. Pick by data shape: `append` to concatenate items from parallel branches; `combineByPosition` only when both branches emit the same number of items in the same order; `combineByFields` to join by a matching key (default; usually correct for "merge by ID"); `combineBySql` for >2 inputs or aggregation; `chooseBranch` to discard all but one input. Read each mode\'s @builderHint before picking.',
		extraTypeDefContent: [
			{
				content: `<patterns>
<pattern title="Combine two branches by matching key (combineByFields, default)">
const usersApi = node('httpRequest', 'Fetch Users', { url: 'https://api.example.com/users' });
const ordersApi = node('httpRequest', 'Fetch Orders', { url: 'https://api.example.com/orders' });

const mergeNode = merge('Merge by ID', {
  mode: 'combine',
  combineBy: 'combineByFields',
  fieldsToMatchString: 'id',
  joinMode: 'keepMatches',
  outputDataFrom: 'both'
});

// Wire each upstream branch to a specific merge input slot.
usersApi.to(mergeNode.input(0));
ordersApi.to(mergeNode.input(1));
</pattern>

<pattern title="Append items from parallel branches (append)">
const mergeNode = merge('Append', { mode: 'append', numberInputs: 2 });

branchA.to(mergeNode.input(0));
branchB.to(mergeNode.input(1));
</pattern>

<pattern title="Three or more inputs with SQL (combineBySql)">
const mergeNode = merge('SQL Merge', {
  mode: 'combineBySql',
  numberInputs: 3,
  query: 'SELECT * FROM input1 LEFT JOIN input2 ON input1.id = input2.userId LEFT JOIN input3 ON input1.id = input3.userId'
});

input1Node.to(mergeNode.input(0));
input2Node.to(mergeNode.input(1));
input3Node.to(mergeNode.input(2));
</pattern>
</patterns>`,
			},
		],
	},
	inputs: `={{(${configuredInputs})($parameter)}}`,
	outputs: [NodeConnectionTypes.Main],
	// If mode is chooseBranch data from both branches is required
	// to continue, else data from any input suffices
	requiredInputs: '={{ $parameter["mode"] === "chooseBranch" ? [0, 1] : 1 }}',
	properties: [...mode.description],
};

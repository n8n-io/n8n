import isObject from 'lodash/isObject';
import type { AssignmentValue, IDataObject } from 'n8n-workflow';
import { resolveParameter } from '@/app/composables/useWorkflowHelpers';
import { v4 as uuid } from 'uuid';
import { isBinaryLike } from '@/app/utils/typeGuards';
import type { WorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import { generatePath } from '@/app/utils/mappingUtils';

export function inferAssignmentType(value: unknown): string {
	if (typeof value === 'boolean') return 'boolean';
	if (typeof value === 'number') return 'number';
	if (typeof value === 'string') return 'string';
	if (Array.isArray(value)) return 'array';
	if (isBinaryLike(value)) return 'binary';
	if (isObject(value)) return 'object';
	return 'string';
}

export async function typeFromExpression(
	expression: string,
	workflowDocumentId: WorkflowDocumentId,
): Promise<string> {
	try {
		const resolved = await resolveParameter(`=${expression}`, workflowDocumentId);
		return inferAssignmentType(resolved);
	} catch {
		return 'string';
	}
}

export function inputDataToAssignments(input: IDataObject): AssignmentValue[] {
	const assignments: AssignmentValue[] = [];

	function processValue(value: IDataObject, path: Array<string | number> = []) {
		if (Array.isArray(value)) {
			value.forEach((element, index) => {
				processValue(element, [...path, index]);
			});
		} else if (isObject(value)) {
			for (const [key, objectValue] of Object.entries(value)) {
				processValue(objectValue as IDataObject, [...path, key]);
			}
		} else {
			const name = path.reduce((fullPath: string, part, index) => {
				if (typeof part === 'number') {
					return `${fullPath}[${part}]`;
				}
				// An empty first key must still produce `.value`, so check the index, not fullPath
				return index === 0 ? part : `${fullPath}.${part}`;
			}, '');

			assignments.push({
				id: uuid(),
				name,
				// Keys such as "first name" or "user-id" need bracket access in the expression
				value: `={{ ${generatePath('$json', path)} }}`,
				type: inferAssignmentType(value),
			});
		}
	}

	processValue(input);

	return assignments;
}

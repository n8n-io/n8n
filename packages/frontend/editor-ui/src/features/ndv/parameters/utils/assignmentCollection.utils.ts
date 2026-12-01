import isObject from 'lodash/isObject';
import type { AssignmentValue, IDataObject } from 'n8n-workflow';
import { resolveParameter } from '@/app/composables/useWorkflowHelpers';
import { v4 as uuid } from 'uuid';
import { isBinaryLike } from '@/app/utils/typeGuards';
import type { WorkflowDocumentId } from '@/app/stores/workflowDocument.store';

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
			const stringPath = path.reduce((fullPath: string, part) => {
				if (typeof part === 'number') {
					return `${fullPath}[${part}]`;
				}
				// Keys such as "first name" or "user-id" are not valid JS
				// identifiers: dot access would be a syntax error or subtract
				// variables. Use bracket access like drag-and-drop mapping.
				if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(part)) {
					return `${fullPath}.${part}`;
				}
				return `${fullPath}[${JSON.stringify(part)}]`;
			}, '$json');

			const expression = `={{ ${stringPath} }}`;
			assignments.push({
				id: uuid(),
				name: path
					.map((part) => (typeof part === 'number' ? `[${part}]` : part))
					.join('.'),
				value: expression,
				type: inferAssignmentType(value),
			});
		}
	}

	processValue(input);

	return assignments;
}

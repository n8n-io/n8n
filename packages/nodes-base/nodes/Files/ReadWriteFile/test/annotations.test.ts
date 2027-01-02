import { READ_ONLY_ANNOTATIONS, resolveNodeAnnotations } from 'n8n-workflow';

import { ReadWriteFile } from '../ReadWriteFile.node';

const { description } = new ReadWriteFile();

describe.each([1, 1.1])('ReadWriteFile v%s, annotations', (typeVersion) => {
	it.each([
		[{}, READ_ONLY_ANNOTATIONS],
		[{ operation: 'read' }, READ_ONLY_ANNOTATIONS],
		[{ operation: 'write' }, { effect: 'write', destructive: true, idempotent: false }],
		[
			{ operation: 'write', options: { append: true } },
			{ effect: 'write', destructive: true, idempotent: false },
		],
	])('should resolve %j', (parameters, expected) => {
		expect(resolveNodeAnnotations(description, { parameters, typeVersion })).toEqual(expected);
	});
});

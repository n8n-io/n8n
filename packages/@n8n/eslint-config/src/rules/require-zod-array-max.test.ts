import { RuleTester } from '@typescript-eslint/rule-tester';
import { RequireZodArrayMaxRule } from './require-zod-array-max.js';

const ruleTester = new RuleTester();

ruleTester.run('require-zod-array-max', RequireZodArrayMaxRule, {
	valid: [
		'z.array(z.string()).max(100);',
		'z.array(z.string()).length(3);',
		'z.array(z.string()).min(1).max(100);',
		'z.array(z.string()).max(100).optional();',
		'z.string().array().max(10);',
		'z.string().array().max(10).array().max(5);',
		'z.array(z.array(z.number()).max(2)).max(50);',
		// Not zod: other `.array()` calls are ignored.
		'faker.helpers.array(5);',
		'items.array;',
	],
	invalid: [
		{
			code: 'z.array(z.string());',
			errors: [{ messageId: 'missingMax', line: 1, column: 1 }],
		},
		{
			code: 'z.array(z.string()).min(1).optional();',
			errors: [{ messageId: 'missingMax' }],
		},
		{
			code: 'z.array(z.string()).nonempty();',
			errors: [{ messageId: 'missingMax' }],
		},
		{
			code: 'z.string().array().array().max(5);',
			errors: [{ messageId: 'missingMax', column: 1, endColumn: 19 }],
		},
		{
			code: 'z.array(z.string()).array().max(5);',
			errors: [{ messageId: 'missingMax', column: 1, endColumn: 20 }],
		},
		{
			code: 'z.string().array();',
			errors: [{ messageId: 'missingMax' }],
		},
		{
			code: 'z.array(z.array(z.number())).max(50);',
			errors: [{ messageId: 'missingMax', column: 9 }],
		},
		{
			code: 'const schema = z.object({ ids: z.array(z.string()) });',
			errors: [{ messageId: 'missingMax' }],
		},
	],
});

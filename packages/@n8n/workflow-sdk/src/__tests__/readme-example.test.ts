import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { parseWorkflowCodeToBuilder, validateWorkflowBuilder } from '../index';

describe('README workflow example', () => {
	it('parses and validates cleanly with the SDK interpreter', () => {
		const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
		const readme = readFileSync(resolve(pkgRoot, 'README.md'), 'utf-8');

		const match = /## Example[\s\S]*?```typescript\n([\s\S]*?)```/.exec(readme);
		expect(
			match,
			'README.md must contain a fenced TypeScript block under ## Example',
		).not.toBeNull();

		const codeWithoutImports = match![1]
			.split('\n')
			.filter((line) => !line.trimStart().startsWith('import '))
			.join('\n');

		const builder = parseWorkflowCodeToBuilder(codeWithoutImports);
		const result = validateWorkflowBuilder(builder);

		expect(result.ok).toBe(true);
		expect(result.blocking).toEqual([]);
	});
});

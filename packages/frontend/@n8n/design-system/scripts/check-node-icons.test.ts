import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checkNodeIcons } from './check-node-icons';

describe('checkNodeIcons', () => {
	let directory: string;

	function icon(file: string) {
		writeFileSync(join(directory, file), '<svg />');
	}

	beforeEach(() => {
		directory = mkdtempSync(join(tmpdir(), 'n8n-node-icons-'));
	});

	afterEach(() => {
		rmSync(directory, { recursive: true, force: true });
	});

	it('accepts one file for each name', () => {
		icon('http-request.svg');
		icon('if.svg');

		expect(() => checkNodeIcons(directory, ['node:http-request', 'node:if'])).not.toThrow();
	});

	it('ignores files that are not SVGs', () => {
		icon('http-request.svg');
		writeFileSync(join(directory, '.DS_Store'), '');

		expect(() => checkNodeIcons(directory, ['node:http-request'])).not.toThrow();
	});

	it('rejects a name without a file', () => {
		icon('http-request.svg');

		expect(() => checkNodeIcons(directory, ['node:http-request', 'node:if'])).toThrow(
			/Missing node icon files .*: if\.svg/,
		);
	});

	it('rejects a file without a name', () => {
		icon('http-request.svg');
		icon('http-reqest.svg');

		expect(() => checkNodeIcons(directory, ['node:http-request'])).toThrow(
			/without a name in nodeIconNames: http-reqest\.svg/,
		);
	});

	it('rejects a missing folder', () => {
		expect(() => checkNodeIcons(join(directory, 'missing'), [])).toThrow(
			/Missing node icon folder/,
		);
	});
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { loadClassInIsolation } from '../load-class-in-isolation';

jest.mock('@n8n/backend-common', () => {
	return {
		...jest.requireActual('@n8n/backend-common'),
		inTest: false,
	};
});

describe('loadClassInIsolation', () => {
	let tempDir: string;

	const writeClassFile = (directory: string) => {
		mkdirSync(directory, { recursive: true });
		const filePath = path.join(directory, 'TestClass.js');
		writeFileSync(
			filePath,
			"exports.TestClass = class TestClass { getValue() { return 'test value'; } };",
		);
		return filePath;
	};

	beforeEach(() => {
		tempDir = mkdtempSync(path.join(tmpdir(), 'n8n-load-class-'));
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it('creates an instance of the exported class', () => {
		const filePath = writeClassFile(tempDir);

		const instance = loadClassInIsolation<{ getValue(): string }>(filePath, 'TestClass');

		expect(instance.getValue()).toBe('test value');
	});

	it('loads a class from a path that contains an apostrophe', () => {
		const filePath = writeClassFile(path.join(tempDir, "it's a dir"));

		const instance = loadClassInIsolation<{ getValue(): string }>(filePath, 'TestClass');

		expect(instance.getValue()).toBe('test value');
	});

	it('throws when the class name is not an export of the file', () => {
		const filePath = writeClassFile(tempDir);

		expect(() => loadClassInIsolation(filePath, 'TestClass)(')).toThrow('is not a constructor');
	});

	it('converts Windows-style paths to forward slashes', () => {
		const originalPlatform = process.platform;
		Object.defineProperty(process, 'platform', { value: 'win32' });

		try {
			expect(() => loadClassInIsolation('/path\\to\\TestClass.js', 'TestClass')).toThrow(
				"Cannot find module '/path/to/TestClass.js'",
			);
		} finally {
			Object.defineProperty(process, 'platform', { value: originalPlatform });
		}
	});
});

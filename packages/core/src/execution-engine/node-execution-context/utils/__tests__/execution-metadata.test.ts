import {
	createRunExecutionData,
	LoggerProxy,
	type IRunExecutionData,
	type Logger,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { InvalidExecutionMetadataError } from '@/errors/invalid-execution-metadata.error';

import {
	setWorkflowExecutionMetadata,
	setAllWorkflowExecutionMetadata,
	KV_LIMIT,
	KEY_MAX_LENGTH,
	VALUE_MAX_LENGTH,
	getWorkflowExecutionMetadata,
	getAllWorkflowExecutionMetadata,
} from '../execution-metadata';

describe('Execution Metadata functions', () => {
	const createExecutionDataWithMetadata = (
		metadata: Record<string, string> = {},
	): {
		metadata: Record<string, string>;
		executionData: IRunExecutionData;
	} => {
		const executionData = createRunExecutionData({ resultData: { metadata } });

		return {
			metadata,
			executionData,
		};
	};

	test('setWorkflowExecutionMetadata will set a value', () => {
		const { metadata, executionData } = createExecutionDataWithMetadata();

		setWorkflowExecutionMetadata(executionData, 'test1', 'value1');

		expect(metadata).toEqual({
			test1: 'value1',
		});
	});

	test('setAllWorkflowExecutionMetadata will set multiple values', () => {
		const { metadata, executionData } = createExecutionDataWithMetadata();

		setAllWorkflowExecutionMetadata(executionData, {
			test1: 'value1',
			test2: 'value2',
		});

		expect(metadata).toEqual({
			test1: 'value1',
			test2: 'value2',
		});
	});

	test('setWorkflowExecutionMetadata should only convert numbers to strings', () => {
		const { metadata, executionData } = createExecutionDataWithMetadata();

		expect(() => setWorkflowExecutionMetadata(executionData, 'test1', 1234)).not.toThrow(
			InvalidExecutionMetadataError,
		);

		expect(metadata).toEqual({
			test1: '1234',
		});

		expect(() => setWorkflowExecutionMetadata(executionData, 'test2', {})).toThrow(
			InvalidExecutionMetadataError,
		);

		expect(metadata).not.toEqual({
			test1: '1234',
			test2: {},
		});
	});

	test('setWorkflowExecutionMetadata should convert booleans to strings', () => {
		const { metadata, executionData } = createExecutionDataWithMetadata();

		setWorkflowExecutionMetadata(executionData, 'test1', true);
		setWorkflowExecutionMetadata(executionData, 'test2', false);

		expect(metadata).toEqual({
			test1: 'true',
			test2: 'false',
		});
	});

	test('setAllWorkflowExecutionMetadata should not convert values to strings and should set other values correctly', () => {
		const { metadata, executionData } = createExecutionDataWithMetadata();

		expect(() =>
			setAllWorkflowExecutionMetadata(executionData, {
				test1: {} as unknown as string,
				test2: [] as unknown as string,
				test3: 'value3',
				test4: 'value4',
			}),
		).toThrow(InvalidExecutionMetadataError);

		expect(metadata).toEqual({
			test3: 'value3',
			test4: 'value4',
		});
	});

	test('setWorkflowExecutionMetadata should validate key characters', () => {
		const { metadata, executionData } = createExecutionDataWithMetadata();

		expect(() => setWorkflowExecutionMetadata(executionData, 'te$t1$', 1234)).toThrow(
			InvalidExecutionMetadataError,
		);

		expect(metadata).not.toEqual({
			test1: '1234',
		});
	});

	test('setWorkflowExecutionMetadata should limit the number of metadata entries', () => {
		const { metadata, executionData } = createExecutionDataWithMetadata();

		const expected: Record<string, string> = {};
		for (let i = 0; i < KV_LIMIT; i++) {
			expected[`test${i + 1}`] = `value${i + 1}`;
		}

		for (let i = 0; i < KV_LIMIT + 10; i++) {
			setWorkflowExecutionMetadata(executionData, `test${i + 1}`, `value${i + 1}`);
		}

		expect(metadata).toEqual(expected);
	});

	test('setWorkflowExecutionMetadata should update a stored key at the entry limit', () => {
		const { metadata, executionData } = createExecutionDataWithMetadata();
		for (let i = 0; i < KV_LIMIT; i++) {
			setWorkflowExecutionMetadata(executionData, `test${i + 1}`, `value${i + 1}`);
		}

		setWorkflowExecutionMetadata(executionData, 'test1', 'changed');

		expect(metadata.test1).toBe('changed');
	});

	test('getWorkflowExecutionMetadata should return a single value for an existing key', () => {
		const { executionData } = createExecutionDataWithMetadata({ test1: 'value1' });

		expect(getWorkflowExecutionMetadata(executionData, 'test1')).toBe('value1');
	});

	test('getWorkflowExecutionMetadata should return undefined for an unset key', () => {
		const { executionData } = createExecutionDataWithMetadata({ test1: 'value1' });

		expect(getWorkflowExecutionMetadata(executionData, 'test2')).toBeUndefined();
	});

	test('getWorkflowExecutionMetadata should read a long key by its truncated name', () => {
		const key = 'a'.repeat(KEY_MAX_LENGTH);
		const { executionData } = createExecutionDataWithMetadata({ [key]: 'value1' });

		expect(getWorkflowExecutionMetadata(executionData, key + 'b')).toBe('value1');
	});

	test('getAllWorkflowExecutionMetadata should return all metadata', () => {
		const { metadata, executionData } = createExecutionDataWithMetadata({
			test1: 'value1',
			test2: 'value2',
		});

		expect(getAllWorkflowExecutionMetadata(executionData)).toEqual(metadata);
	});

	test('getAllWorkflowExecutionMetadata should not an object that modifies internal state', () => {
		const { metadata, executionData } = createExecutionDataWithMetadata({
			test1: 'value1',
			test2: 'value2',
		});

		getAllWorkflowExecutionMetadata(executionData).test1 = 'changed';

		expect(metadata.test1).not.toBe('changed');
		expect(metadata.test1).toBe('value1');
	});

	describe('keys named like Object.prototype members (CET-1425)', () => {
		test('setWorkflowExecutionMetadata counts "constructor" against the entry limit', () => {
			const { metadata, executionData } = createExecutionDataWithMetadata();
			for (let i = 0; i < KV_LIMIT; i++) {
				setWorkflowExecutionMetadata(executionData, `test${i + 1}`, `value${i + 1}`);
			}

			setWorkflowExecutionMetadata(executionData, 'constructor', 'v');

			expect(Object.keys(metadata)).toHaveLength(KV_LIMIT);
			expect(Object.hasOwn(metadata, 'constructor')).toBe(false);
		});

		test('getWorkflowExecutionMetadata returns undefined for an unset "constructor" key', () => {
			const { executionData } = createExecutionDataWithMetadata();

			expect(getWorkflowExecutionMetadata(executionData, 'constructor')).toBeUndefined();
		});

		test('setWorkflowExecutionMetadata rejects the reserved key "__proto__"', () => {
			const { executionData } = createExecutionDataWithMetadata();

			expect(() => setWorkflowExecutionMetadata(executionData, '__proto__', 'v')).toThrow(
				InvalidExecutionMetadataError,
			);
			expect(() => setWorkflowExecutionMetadata(executionData, '__proto__', 'v')).toThrow(
				'reserved',
			);
		});
	});

	describe('truncation of long keys and values', () => {
		const logger = mock<Logger>();

		beforeEach(() => {
			vi.clearAllMocks();
			LoggerProxy.init(logger);
		});

		test('stores a value at the length limit in full and does not log', () => {
			const { metadata, executionData } = createExecutionDataWithMetadata();
			const value = 'a'.repeat(VALUE_MAX_LENGTH);

			setWorkflowExecutionMetadata(executionData, 'test1', value);

			expect(metadata.test1).toBe(value);
			expect(logger.warn).not.toHaveBeenCalled();
			expect(logger.error).not.toHaveBeenCalled();
		});

		test('truncates a value over the length limit and logs one warning', () => {
			const { metadata, executionData } = createExecutionDataWithMetadata();

			setWorkflowExecutionMetadata(executionData, 'test1', 'a'.repeat(VALUE_MAX_LENGTH) + 'b');

			expect(metadata.test1).toBe('a'.repeat(VALUE_MAX_LENGTH));
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				`Custom data value over ${VALUE_MAX_LENGTH} characters long. Truncating to ${VALUE_MAX_LENGTH} characters.`,
				undefined,
			);
			expect(logger.error).not.toHaveBeenCalled();
		});

		test('stores a key at the length limit in full and does not log', () => {
			const { metadata, executionData } = createExecutionDataWithMetadata();
			const key = 'a'.repeat(KEY_MAX_LENGTH);

			setWorkflowExecutionMetadata(executionData, key, 'value1');

			expect(metadata).toEqual({ [key]: 'value1' });
			expect(logger.warn).not.toHaveBeenCalled();
			expect(logger.error).not.toHaveBeenCalled();
		});

		test('truncates a key over the length limit and logs one warning', () => {
			const { metadata, executionData } = createExecutionDataWithMetadata();

			setWorkflowExecutionMetadata(executionData, 'a'.repeat(KEY_MAX_LENGTH) + 'b', 'value1');

			expect(metadata).toEqual({ ['a'.repeat(KEY_MAX_LENGTH)]: 'value1' });
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				`Custom data key over ${KEY_MAX_LENGTH} characters long. Truncating to ${KEY_MAX_LENGTH} characters.`,
				undefined,
			);
			expect(logger.error).not.toHaveBeenCalled();
		});
	});

	// GHC-8254: AI Agent node with Chinese name fails with "Custom date key can only contain characters A-Za-z0-9_"
	describe('Unicode support in keys (GHC-8254)', () => {
		test('should allow Chinese characters in keys', () => {
			const { metadata, executionData } = createExecutionDataWithMetadata();

			// Simulates AI Agent node named "测试" generating key "response_测试"
			const chineseKey = 'response_测试';
			expect(() => setWorkflowExecutionMetadata(executionData, chineseKey, 'value1')).not.toThrow();

			expect(metadata).toHaveProperty(chineseKey, 'value1');
		});

		test('should allow other Unicode characters (Japanese, Korean)', () => {
			const { metadata, executionData } = createExecutionDataWithMetadata();

			// Japanese
			const japaneseKey = 'response_テスト';
			expect(() =>
				setWorkflowExecutionMetadata(executionData, japaneseKey, 'value1'),
			).not.toThrow();

			// Korean
			const koreanKey = 'response_테스트';
			expect(() => setWorkflowExecutionMetadata(executionData, koreanKey, 'value2')).not.toThrow();

			expect(metadata).toHaveProperty(japaneseKey, 'value1');
			expect(metadata).toHaveProperty(koreanKey, 'value2');
		});

		test('should allow Unicode combining marks (Devanagari)', () => {
			const { metadata, executionData } = createExecutionDataWithMetadata();

			// `lodash/snakeCase('नमस्ते')` preserves combining marks (e.g. U+094D virama,
			// U+0947 vowel sign) which fall under \p{M}, not \p{L}.
			const devanagariKey = 'response_नमस्ते';
			expect(() =>
				setWorkflowExecutionMetadata(executionData, devanagariKey, 'value1'),
			).not.toThrow();

			expect(metadata).toHaveProperty(devanagariKey, 'value1');
		});

		test('should still reject special characters that could cause issues', () => {
			const { metadata, executionData } = createExecutionDataWithMetadata();

			// Control characters should still be rejected
			expect(() => setWorkflowExecutionMetadata(executionData, 'test\x00key', 'value')).toThrow(
				InvalidExecutionMetadataError,
			);

			// Newlines should be rejected
			expect(() => setWorkflowExecutionMetadata(executionData, 'test\nkey', 'value')).toThrow(
				InvalidExecutionMetadataError,
			);

			expect(metadata).toEqual({});
		});
	});
});

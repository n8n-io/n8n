import { mockDeep } from 'vitest-mock-extended';
import type { IExecuteFunctions, INode, IBinaryData } from 'n8n-workflow';
import type { Mocked } from 'vitest';
import { gunzipSync } from 'node:zlib';

import { Compression } from '../../Compression.node';
import { boundedUntar } from '../../decompress/BoundedUntar';
import { boundedUnzip } from '../../decompress/BoundedUnzip';

describe('Compression Node - Compress Operation', () => {
	let compression: Compression;
	let mockExecuteFunctions: Mocked<IExecuteFunctions>;
	// the archive buffer handed to prepareBinaryData by the node
	let outputArchive: Buffer;

	const mockNode: INode = {
		id: 'test-node',
		name: 'Compression',
		type: 'n8n-nodes-base.compression',
		typeVersion: 1.1,
		position: [0, 0],
		parameters: {},
	};

	const setParams = (
		outputFormat: string,
		binaryPropertyName = 'data',
		fileName = 'archive.tar',
	) => {
		mockExecuteFunctions.getNodeParameter.mockImplementation((paramName: string) => {
			const params: Record<string, string> = {
				operation: 'compress',
				binaryPropertyName,
				outputFormat,
				fileName,
				binaryPropertyOutput: 'data',
			};
			return params[paramName];
		});
	};

	beforeEach(() => {
		compression = new Compression();
		mockExecuteFunctions = mockDeep<IExecuteFunctions>();
		vi.clearAllMocks();

		mockExecuteFunctions.getNode.mockReturnValue(mockNode);
		mockExecuteFunctions.getInputData.mockReturnValue([{ json: { test: 'data' } }]);
		mockExecuteFunctions.continueOnFail.mockReturnValue(false);

		// each binary field maps to a distinct file name
		vi.mocked(mockExecuteFunctions.helpers.assertBinaryData).mockImplementation(
			(_i, propertyName) =>
				({
					data: 'base64data',
					mimeType: 'text/plain',
					fileName: propertyName === 'data2' ? 'b.txt' : 'a.txt',
					fileExtension: 'txt',
				}) as IBinaryData,
		);
		vi.mocked(mockExecuteFunctions.helpers.getBinaryDataBuffer).mockResolvedValue(
			Buffer.from('hello'),
		);
		vi.mocked(mockExecuteFunctions.helpers.prepareBinaryData).mockImplementation(
			async (buffer, fileName) => {
				outputArchive = buffer as Buffer;
				return {
					data: buffer.toString('base64'),
					mimeType: 'application/x-tar',
					fileName: fileName ?? 'archive.tar',
					fileExtension: 'tar',
				} as IBinaryData;
			},
		);
	});

	afterEach(() => {
		vi.resetAllMocks();
	});

	it('should compress to an uncompressed tar that round-trips', async () => {
		setParams('tar');

		const result = await compression.execute.call(mockExecuteFunctions);

		// not gzip-compressed
		expect(outputArchive[0] === 0x1f && outputArchive[1] === 0x8b).toBe(false);
		const extracted = await boundedUntar(outputArchive, 1024 * 1024, 100);
		expect(extracted['a.txt'].toString()).toBe('hello');
		expect(result[0][0].binary?.data).toBeDefined();
	});

	it('should compress to a gzip-compressed tar that round-trips', async () => {
		setParams('targz');

		await compression.execute.call(mockExecuteFunctions);

		// gzip magic bytes
		expect(outputArchive[0]).toBe(0x1f);
		expect(outputArchive[1]).toBe(0x8b);
		const extracted = await boundedUntar(outputArchive, 1024 * 1024, 100);
		expect(extracted['a.txt'].toString()).toBe('hello');
	});

	it('should bundle multiple input fields into a single tar archive', async () => {
		setParams('tar', 'data1,data2');

		await compression.execute.call(mockExecuteFunctions);

		const extracted = await boundedUntar(outputArchive, 1024 * 1024, 100);
		expect(Object.keys(extracted).sort()).toEqual(['a.txt', 'b.txt']);
	});

	describe.each([
		{ outputFormat: 'zip', extract: boundedUnzip },
		{ outputFormat: 'tar', extract: boundedUntar },
		{ outputFormat: 'targz', extract: boundedUntar },
	])('$outputFormat entry names', ({ outputFormat, extract }) => {
		const compressFiles = async (fileNames: Record<string, string | undefined>) => {
			setParams(outputFormat, Object.keys(fileNames).join(','));
			vi.mocked(mockExecuteFunctions.helpers.assertBinaryData).mockImplementation(
				(_i, propertyName) =>
					({
						data: 'base64data',
						mimeType: 'text/plain',
						fileName: fileNames[propertyName as string],
					}) as IBinaryData,
			);
			vi.mocked(mockExecuteFunctions.helpers.getBinaryDataBuffer).mockImplementation(
				async (_i, propertyName) => Buffer.from(`content of ${propertyName as string}`),
			);

			await compression.execute.call(mockExecuteFunctions);

			const files = await extract(outputArchive, 1024 * 1024, 100);
			return Object.fromEntries(
				Object.entries(files).map(([name, content]) => [name, Buffer.from(content).toString()]),
			);
		};

		it('should keep all files when input files have the same name', async () => {
			const files = await compressFiles({
				data1: 'report.pdf',
				data2: 'report (1).pdf',
				data3: 'report.pdf',
			});

			expect(files).toEqual({
				'report.pdf': 'content of data1',
				'report (1).pdf': 'content of data2',
				'report (2).pdf': 'content of data3',
			});
		});

		it('should keep all files when input files have no name', async () => {
			const files = await compressFiles({ data1: undefined, data2: undefined });

			expect(files).toEqual({ data1: 'content of data1', data2: 'content of data2' });
		});
	});

	describe('gzip file names', () => {
		it.each([
			['archive.gzip', 'archive.csv.gz'],
			['archive.gz', 'archive.csv.gz'],
			['archive', 'archive.csv.gz'],
			['report.final.gzip', 'report.final.csv.gz'],
			['archive.gz.backup', 'archive.gz.backup.csv.gz'],
			['archive.gzip.backup', 'archive.gzip.backup.csv.gz'],
			['archive.gz.gzip', 'archive.gz.csv.gz'],
			['archive.gzip.gz', 'archive.gzip.csv.gz'],
		])('should preserve the custom name %s as %s', async (fileName, expectedFileName) => {
			setParams('gzip', 'data', fileName);
			vi.mocked(mockExecuteFunctions.helpers.assertBinaryData).mockReturnValue({
				data: 'base64data',
				mimeType: 'text/csv',
				fileName: 'source.csv',
				fileExtension: 'csv',
			});

			const result = await compression.execute.call(mockExecuteFunctions);

			expect(result[0][0].binary?.data?.fileName).toBe(expectedFileName);
			expect(gunzipSync(outputArchive).toString()).toBe('hello');
		});
	});
});

describe('Compression Node - Compress Operation (gzip)', () => {
	let compression: Compression;
	let mockExecuteFunctions: Mocked<IExecuteFunctions>;

	const mockNode: INode = {
		id: 'test-node',
		name: 'Compression',
		type: 'n8n-nodes-base.compression',
		typeVersion: 1.1,
		position: [0, 0],
		parameters: {},
	};

	beforeEach(() => {
		compression = new Compression();
		mockExecuteFunctions = mockDeep<IExecuteFunctions>();

		mockExecuteFunctions.getInputData.mockReturnValue([{ json: { test: 'data' } }]);
		mockExecuteFunctions.continueOnFail.mockReturnValue(false);
		// an empty file name makes the node build the name from the input file
		mockExecuteFunctions.getNodeParameter.mockImplementation((paramName: string) => {
			const params: Record<string, string> = {
				operation: 'compress',
				binaryPropertyName: 'data',
				outputFormat: 'gzip',
				fileName: '',
				binaryPropertyOutput: 'data',
			};
			return params[paramName];
		});
		vi.mocked(mockExecuteFunctions.helpers.assertBinaryData).mockReturnValue({
			data: 'base64data',
			mimeType: 'text/csv',
			fileName: 'report.final.csv',
			fileExtension: 'csv',
		});
		vi.mocked(mockExecuteFunctions.helpers.getBinaryDataBuffer).mockResolvedValue(
			Buffer.from('a,b'),
		);
		vi.mocked(mockExecuteFunctions.helpers.prepareBinaryData).mockImplementation(
			async (buffer, fileName) =>
				({
					data: buffer.toString('base64'),
					mimeType: 'application/gzip',
					fileName,
					fileExtension: 'gz',
				}) as IBinaryData,
		);
	});

	afterEach(() => {
		vi.resetAllMocks();
	});

	it.each([
		{ typeVersion: 1.1, expectedFileName: 'report.csv.gz' },
		{ typeVersion: 1.2, expectedFileName: 'report.final.csv.gz' },
	])(
		'should name the output file $expectedFileName on version $typeVersion',
		async ({ typeVersion, expectedFileName }) => {
			mockExecuteFunctions.getNode.mockReturnValue({ ...mockNode, typeVersion });

			const result = await compression.execute.call(mockExecuteFunctions);

			expect(result[0][0].binary?.data?.fileName).toBe(expectedFileName);
		},
	);

	it('should use the extension from the file name when the extension metadata is missing', async () => {
		mockExecuteFunctions.getNode.mockReturnValue({ ...mockNode, typeVersion: 1.2 });
		vi.mocked(mockExecuteFunctions.helpers.assertBinaryData).mockReturnValue({
			data: 'base64data',
			mimeType: 'text/csv',
			fileName: 'report.final.csv',
		});

		const result = await compression.execute.call(mockExecuteFunctions);

		expect(result[0][0].binary?.data?.fileName).toBe('report.final.csv.gz');
	});
});

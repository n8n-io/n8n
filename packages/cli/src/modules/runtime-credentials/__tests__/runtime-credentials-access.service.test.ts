import type { Cipher } from 'n8n-core';
import type { IRunExecutionData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { RuntimeCredentialsAccessService } from '../runtime-credentials-access.service';

const ENCRYPTED_BLOB = 'encrypted-blob-placeholder';

const buildRunExecutionData = (secureArtifacts: unknown): IRunExecutionData =>
	({
		executionData: {
			runtimeData: { secureArtifacts },
		},
	}) as unknown as IRunExecutionData;

describe('RuntimeCredentialsAccessService', () => {
	const cipher = mock<Cipher>();
	const service = new RuntimeCredentialsAccessService(cipher);

	const plaintextArtifacts = JSON.stringify({
		version: 1,
		artifacts: {
			api_key: ['Bearer xyz', 'Bearer abc'],
		},
	});

	beforeEach(() => {
		vi.clearAllMocks();
		cipher.decryptV2.mockResolvedValue(plaintextArtifacts);
	});

	it('returns the array stored under the requested alias', async () => {
		const result = await service.getRuntimeCredential(
			buildRunExecutionData(ENCRYPTED_BLOB),
			'api_key',
		);

		expect(result).toEqual(['Bearer xyz', 'Bearer abc']);
		expect(cipher.decryptV2).toHaveBeenCalledWith(ENCRYPTED_BLOB);
	});

	it('returns undefined when the alias is not in the artifacts map', async () => {
		const result = await service.getRuntimeCredential(
			buildRunExecutionData(ENCRYPTED_BLOB),
			'unknown_alias',
		);

		expect(result).toBeUndefined();
	});

	it('returns undefined and does not call the cipher when secureArtifacts is absent', async () => {
		const runExecutionData = {
			executionData: { runtimeData: {} },
		} as unknown as IRunExecutionData;

		const result = await service.getRuntimeCredential(runExecutionData, 'api_key');

		expect(result).toBeUndefined();
		expect(cipher.decryptV2).not.toHaveBeenCalled();
	});

	it('returns undefined and does not call the cipher when secureArtifacts is not a string', async () => {
		const result = await service.getRuntimeCredential(
			buildRunExecutionData({ not: 'a string' }),
			'api_key',
		);

		expect(result).toBeUndefined();
		expect(cipher.decryptV2).not.toHaveBeenCalled();
	});

	it('throws when the decrypted payload is not a valid ISecureArtifacts shape', async () => {
		cipher.decryptV2.mockResolvedValueOnce('not json');

		await expect(
			service.getRuntimeCredential(buildRunExecutionData(ENCRYPTED_BLOB), 'api_key'),
		).rejects.toThrow();
	});

	describe('setRuntimeCredential', () => {
		const encryptedArtifacts = (runExecutionData: IRunExecutionData) =>
			runExecutionData.executionData?.runtimeData?.secureArtifacts;

		beforeEach(() => {
			cipher.encryptV2.mockImplementation(async (value) => `enc:${String(value)}`);
		});

		it('adds the alias and keeps the existing artifacts', async () => {
			const runExecutionData = buildRunExecutionData(ENCRYPTED_BLOB);

			await service.setRuntimeCredential(runExecutionData, 'token_b', { token: 'b' });

			expect(cipher.decryptV2).toHaveBeenCalledWith(ENCRYPTED_BLOB);
			expect(encryptedArtifacts(runExecutionData)).toBe(
				`enc:${JSON.stringify({
					version: 1,
					artifacts: { api_key: ['Bearer xyz', 'Bearer abc'], token_b: { token: 'b' } },
				})}`,
			);
		});

		it('creates the artifacts when the execution has none', async () => {
			const runExecutionData = {
				executionData: { runtimeData: {} },
			} as unknown as IRunExecutionData;

			await service.setRuntimeCredential(runExecutionData, 'token_b', 'b');

			expect(cipher.decryptV2).not.toHaveBeenCalled();
			expect(encryptedArtifacts(runExecutionData)).toBe(
				`enc:${JSON.stringify({ version: 1, artifacts: { token_b: 'b' } })}`,
			);
		});

		it('makes the saved value readable with getRuntimeCredential', async () => {
			const runExecutionData = {
				executionData: { runtimeData: {} },
			} as unknown as IRunExecutionData;
			cipher.decryptV2.mockImplementation(async (value) => String(value).replace(/^enc:/, ''));

			await service.setRuntimeCredential(runExecutionData, 'token_b', 'b');

			await expect(service.getRuntimeCredential(runExecutionData, 'token_b')).resolves.toBe('b');
		});

		it('throws when the execution has no runtime data', async () => {
			const runExecutionData = { executionData: {} } as unknown as IRunExecutionData;

			await expect(
				service.setRuntimeCredential(runExecutionData, 'token_b', 'b'),
			).rejects.toThrow();
		});

		it('throws for an empty alias', async () => {
			await expect(
				service.setRuntimeCredential(buildRunExecutionData(ENCRYPTED_BLOB), '', 'b'),
			).rejects.toThrow();
		});
	});
});

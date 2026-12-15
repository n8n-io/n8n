import type { Cipher } from 'n8n-core';
import type { IRunExecutionData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { RuntimeCredentialsAccessService } from '../runtime-credentials-access.service';
import type { RuntimeCredentialsService } from '../runtime-credentials.service';

const ENCRYPTED_BLOB = 'encrypted-blob-placeholder';

const buildRunExecutionData = (secureArtifacts: unknown): IRunExecutionData =>
	({
		executionData: {
			runtimeData: { secureArtifacts },
		},
	}) as unknown as IRunExecutionData;

describe('RuntimeCredentialsAccessService', () => {
	const cipher = mock<Cipher>();
	const rules = mock<RuntimeCredentialsService>();
	const service = new RuntimeCredentialsAccessService(cipher, rules);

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
		beforeEach(() => {
			rules.hasRule.mockReturnValue(false);
			cipher.encryptV2.mockImplementation(async (data) => `enc:${JSON.stringify(data)}`);
			cipher.decryptV2.mockImplementation(async (data) => data.slice('enc:'.length));
		});

		it('stores the value encrypted, and a later get returns it', async () => {
			const runExecutionData = buildRunExecutionData(undefined);

			await service.setRuntimeCredential(runExecutionData, 'token', 'secret-A');

			expect(runExecutionData.executionData?.runtimeData?.secureArtifacts).toBe(
				'enc:{"version":1,"artifacts":{"token":"secret-A"}}',
			);
			await expect(service.getRuntimeCredential(runExecutionData, 'token')).resolves.toBe(
				'secret-A',
			);
		});

		it('keeps the other aliases and replaces a value that it set before', async () => {
			const runExecutionData = buildRunExecutionData(
				'enc:{"version":1,"artifacts":{"api_key":["Bearer xyz"],"token":"old"}}',
			);

			await service.setRuntimeCredential(runExecutionData, 'token', { access: 'new' });

			await expect(service.getRuntimeCredential(runExecutionData, 'api_key')).resolves.toEqual([
				'Bearer xyz',
			]);
			await expect(service.getRuntimeCredential(runExecutionData, 'token')).resolves.toEqual({
				access: 'new',
			});
		});

		it('keeps both aliases when two sets run at the same time', async () => {
			const runExecutionData = buildRunExecutionData(undefined);

			await Promise.all([
				service.setRuntimeCredential(runExecutionData, 'first', 'a'),
				service.setRuntimeCredential(runExecutionData, 'second', 'b'),
			]);

			await expect(service.getRuntimeCredential(runExecutionData, 'first')).resolves.toBe('a');
			await expect(service.getRuntimeCredential(runExecutionData, 'second')).resolves.toBe('b');
		});

		it('gives a get that starts during a set the value of that set', async () => {
			const runExecutionData = buildRunExecutionData(undefined);

			const [, value] = await Promise.all([
				service.setRuntimeCredential(runExecutionData, 'token', 'secret-A'),
				service.getRuntimeCredential(runExecutionData, 'token'),
			]);

			expect(value).toBe('secret-A');
		});

		it('continues to accept sets after a set failed', async () => {
			const runExecutionData = buildRunExecutionData(undefined);
			cipher.encryptV2.mockRejectedValueOnce(new Error('encryption failed'));

			await expect(service.setRuntimeCredential(runExecutionData, 'first', 'a')).rejects.toThrow(
				'encryption failed',
			);
			await service.setRuntimeCredential(runExecutionData, 'second', 'b');

			await expect(service.getRuntimeCredential(runExecutionData, 'second')).resolves.toBe('b');
		});

		it.each(['', '__proto__', 'constructor'])('rejects the alias %j', async (alias) => {
			await expect(
				service.setRuntimeCredential(buildRunExecutionData(undefined), alias, 'value'),
			).rejects.toThrow('not a valid runtime credential alias');
		});

		it('rejects an alias that a trigger rule owns', async () => {
			rules.hasRule.mockReturnValue(true);
			const runExecutionData = buildRunExecutionData(undefined);

			await expect(
				service.setRuntimeCredential(runExecutionData, 'api_key', 'value'),
			).rejects.toThrow('is reserved for a trigger rule');
			expect(rules.hasRule).toHaveBeenCalledWith('api_key');
			expect(runExecutionData.executionData?.runtimeData?.secureArtifacts).toBeUndefined();
		});

		it.each([
			['undefined', undefined],
			['a function', () => 'value'],
		])('rejects %s as the value', async (_name, value) => {
			await expect(
				service.setRuntimeCredential(buildRunExecutionData(undefined), 'token', value),
			).rejects.toThrow('must be a JSON value');
		});

		it('does nothing when the execution has no runtime data', async () => {
			const runExecutionData = {} as IRunExecutionData;

			await service.setRuntimeCredential(runExecutionData, 'token', 'value');

			expect(cipher.encryptV2).not.toHaveBeenCalled();
			expect(runExecutionData).toEqual({});
		});
	});
});

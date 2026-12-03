import type { IDataObject, IRunExecutionData, IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { PLACEHOLDER_EMPTY_EXECUTION_ID } from '@/constants';
import type { ExternalSecretsProxy } from '@/execution-engine/external-secrets-proxy';

import { getAdditionalKeys } from '../get-additional-keys';

describe('getAdditionalKeys', () => {
	const externalSecretsProxy = mock<ExternalSecretsProxy>();
	const providerKeysAccessibleByCredential = new Set(['provider1']);
	const additionalData = mock<IWorkflowExecuteAdditionalData>({
		executionId: '123',
		webhookWaitingBaseUrl: 'https://webhook.test',
		formWaitingBaseUrl: 'https://form.test',
		variables: { testVar: 'value' },
		externalSecretsProxy,
	});
	additionalData.externalSecretProviderKeysAccessibleByCredential =
		providerKeysAccessibleByCredential;

	const runExecutionData = mock<IRunExecutionData>({
		resultData: {
			runData: {},
			metadata: {},
		},
	});

	beforeAll(() => {
		externalSecretsProxy.hasProvider.mockReturnValue(true);
		externalSecretsProxy.hasSecret.mockReturnValue(true);
		externalSecretsProxy.getSecret.mockReturnValue('secret-value');
		externalSecretsProxy.listSecrets.mockReturnValue(['secret1']);
		externalSecretsProxy.listProviders.mockReturnValue(['provider1']);
	});

	it('should use placeholder execution ID when none provided', () => {
		const noIdData = { ...additionalData, executionId: undefined };
		const result = getAdditionalKeys(noIdData, 'manual', null);

		expect(result.$execution?.id).toBe(PLACEHOLDER_EMPTY_EXECUTION_ID);
	});

	it('should return production mode when not manual', () => {
		const result = getAdditionalKeys(additionalData, 'internal', null);

		expect(result.$execution?.mode).toBe('production');
	});

	it('should include customData methods when runExecutionData is provided', () => {
		const result = getAdditionalKeys(additionalData, 'manual', runExecutionData);

		expect(result.$execution?.customData).toBeDefined();
		expect(typeof result.$execution?.customData?.set).toBe('function');
		expect(typeof result.$execution?.customData?.setAll).toBe('function');
		expect(typeof result.$execution?.customData?.get).toBe('function');
		expect(typeof result.$execution?.customData?.getAll).toBe('function');
	});

	it('should handle customData operations correctly', () => {
		const result = getAdditionalKeys(additionalData, 'manual', runExecutionData);
		const customData = result.$execution?.customData;

		customData?.set('testKey', 'testValue');
		expect(customData?.get('testKey')).toBe('testValue');

		customData?.setAll({ key1: 'value1', key2: 'value2' });
		const allData = customData?.getAll();
		expect(allData).toEqual({
			testKey: 'testValue',
			key1: 'value1',
			key2: 'value2',
		});
	});

	it('should include secrets when isCredential is true', () => {
		const result = getAdditionalKeys(additionalData, 'manual', null, { isCredential: true });

		expect(result.$secrets).toBeDefined();
		expect((result.$secrets!.provider1 as IDataObject).secret1).toEqual('secret-value');
	});

	it('should return undefined $secrets by default', () => {
		const result = getAdditionalKeys(additionalData, 'manual', null);

		expect(result.$secrets).toBeUndefined();
	});

	it('should throw errors in manual mode', () => {
		const result = getAdditionalKeys(additionalData, 'manual', runExecutionData);

		expect(() => {
			result.$execution?.customData?.set('invalid*key', 'value');
		}).toThrow();
	});

	it('should set plain resume URLs when runExecutionData has no resumeToken', () => {
		const dataWithoutToken = mock<IRunExecutionData>({
			resumeToken: undefined,
			resultData: { runData: {}, metadata: {} },
		});
		const result = getAdditionalKeys(additionalData, 'manual', dataWithoutToken);

		expect(result.$execution?.resumeUrl).toBe('https://webhook.test/123');
		expect(result.$execution?.resumeFormUrl).toBe('https://form.test/123');
		expect(result.$resumeWebhookUrl).toBe('https://webhook.test/123');
	});

	it('should append resumeToken to resume URLs when runExecutionData has a token', () => {
		const dataWithToken = mock<IRunExecutionData>({
			resumeToken: 'a'.repeat(64),
			resultData: { runData: {}, metadata: {} },
		});

		const result = getAdditionalKeys(additionalData, 'manual', dataWithToken);

		const resumeUrl = new URL(result.$execution?.resumeUrl ?? '');
		const resumeFormUrl = new URL(result.$execution?.resumeFormUrl ?? '');
		const deprecatedUrl = new URL(result.$resumeWebhookUrl ?? '');

		expect(resumeUrl.searchParams.get('signature')).toBe('a'.repeat(64));
		expect(resumeFormUrl.searchParams.get('signature')).toBe('a'.repeat(64));
		expect(deprecatedUrl.searchParams.get('signature')).toBe('a'.repeat(64));
	});

	it('should set plain resume URLs when runExecutionData is null', () => {
		const result = getAdditionalKeys(additionalData, 'manual', null);

		expect(result.$execution?.resumeUrl).toBe('https://webhook.test/123');
		expect(result.$execution?.resumeFormUrl).toBe('https://form.test/123');
	});

	it('should return test mode when manual', () => {
		const result = getAdditionalKeys(additionalData, 'manual', null);

		expect(result.$execution?.mode).toBe('test');
	});

	it('should return variables from additionalData', () => {
		const result = getAdditionalKeys(additionalData, 'manual', null);
		expect(result.$vars?.testVar).toEqual('value');
	});

	it('should handle errors in non-manual mode without throwing', () => {
		const result = getAdditionalKeys(additionalData, 'internal', runExecutionData);
		const customData = result.$execution?.customData;

		expect(() => {
			customData?.set('invalid*key', 'value');
		}).not.toThrow();
	});

	it('should return undefined customData when runExecutionData is null', () => {
		const result = getAdditionalKeys(additionalData, 'manual', null);

		expect(result.$execution?.customData).toBeUndefined();
	});

	it('should expose $evaluation.runId when evaluationRunId is set', () => {
		const dataWithRunId = { ...additionalData, evaluationRunId: 'run-123' };
		const result = getAdditionalKeys(dataWithRunId, 'manual', null);

		expect(result.$evaluation).toEqual({ runId: 'run-123' });
	});

	it('should leave $evaluation undefined when evaluationRunId is unset', () => {
		const dataWithoutRunId = { ...additionalData, evaluationRunId: undefined };
		const result = getAdditionalKeys(dataWithoutRunId, 'manual', null);

		expect(result.$evaluation).toBeUndefined();
	});

	it('should respect metadata KV limit', () => {
		const result = getAdditionalKeys(additionalData, 'manual', runExecutionData);
		const customData = result.$execution?.customData;

		// Add 11 key-value pairs (exceeding the limit of 10)
		for (let i = 0; i < 11; i++) {
			customData?.set(`key${i}`, `value${i}`);
		}

		const allData = customData?.getAll() ?? {};
		expect(Object.keys(allData)).toHaveLength(10);
	});

	it('should expose a defensive copy of $caller when caller is set', () => {
		const dataWithCaller = mock<IRunExecutionData>({
			resultData: { runData: {}, metadata: {} },
			caller: {
				user: {
					id: 'user-1',
					email: 'maya@example.com',
					firstName: 'Maya',
					lastName: 'Lind',
				},
				client: {
					id: 'claude-code-client',
					name: 'Claude Code',
				},
			},
		});

		const result = getAdditionalKeys(additionalData, 'integrated', dataWithCaller);

		expect(result.$caller).toEqual({
			user: {
				id: 'user-1',
				email: 'maya@example.com',
				firstName: 'Maya',
				lastName: 'Lind',
			},
			client: {
				id: 'claude-code-client',
				name: 'Claude Code',
			},
		});

		// Mutating the exposed object must not alter the underlying runExecutionData.
		result.$caller!.user.email = 'tampered@example.com';
		result.$caller!.client!.name = 'Other';
		expect(dataWithCaller.caller?.user.email).toBe('maya@example.com');
		expect(dataWithCaller.caller?.client?.name).toBe('Claude Code');
	});

	it('should leave $caller undefined when caller is unset', () => {
		const dataWithoutCaller = mock<IRunExecutionData>({
			resultData: { runData: {}, metadata: {} },
			caller: undefined,
		});

		const result = getAdditionalKeys(additionalData, 'integrated', dataWithoutCaller);

		expect(result.$caller).toBeUndefined();
	});

	it('should expose only declared scalar fields from $caller', () => {
		const dataWithExtraFields = mock<IRunExecutionData>({
			resultData: { runData: {}, metadata: {} },
			caller: {
				user: {
					id: 'user-1',
					email: 'maya@example.com',
					firstName: 'Maya',
					lastName: null,
					extra: 'secret',
				},
				client: {
					id: 'claude-code-client',
					name: 'Claude Code',
					nested: { leak: true },
				},
			} as unknown as IRunExecutionData['caller'],
		});

		const result = getAdditionalKeys(additionalData, 'integrated', dataWithExtraFields);

		expect(result.$caller).toEqual({
			user: {
				id: 'user-1',
				email: 'maya@example.com',
				firstName: 'Maya',
				lastName: null,
			},
			client: {
				id: 'claude-code-client',
				name: 'Claude Code',
			},
		});
	});
});

import type { INode, IPinData } from 'n8n-workflow';
import { createSampleFile } from '@n8n/instance-ai';
import { FORM_TRIGGER_NODE_TYPE, WEBHOOK_NODE_TYPE } from 'n8n-workflow';

import {
	buildInstanceAiRunPinDataPlan,
	getPrunedVerificationPinData,
	sdkPinDataToRuntime,
} from '../instance-ai-run-pin-data';

function makeTriggerNode(type: string, name: string): INode {
	return {
		id: name,
		name,
		type,
		typeVersion: 1,
		parameters: {},
		position: [0, 0],
	};
}

describe('Instance AI run pin-data planning', () => {
	it('converts SDK pin data into runtime pin data', () => {
		expect(
			sdkPinDataToRuntime({
				'HTTP Request': [{ ok: true }, { id: 'second' }],
			}),
		).toEqual({
			'HTTP Request': [{ json: { ok: true } }, { json: { id: 'second' } }],
		});
	});

	it('resolves sample-file markers into base64 JSON values and binary properties', () => {
		const runtime = sdkPinDataToRuntime({
			'Generate Image': [{ result: { image: { $sampleFile: 'image/jpeg' } } }],
			'Download File': [{ id: 'file-1', $binary: { data: 'application/pdf' } }],
		});

		expect(runtime['Generate Image']).toEqual([
			{ json: { result: { image: createSampleFile('image/jpeg')?.data } } },
		]);
		expect(runtime['Download File']).toEqual([
			{ json: { id: 'file-1' }, binary: { data: createSampleFile('application/pdf') } },
		]);
	});

	it('gives binary data to the trigger item, also without input data', () => {
		const triggerNode = makeTriggerNode(WEBHOOK_NODE_TYPE, 'Webhook');
		const binary = {
			data: { id: 'filesystem-v2:a', data: 'filesystem-v2', mimeType: 'image/png' },
		};

		const withInput = buildInstanceAiRunPinDataPlan({
			workflowPinData: {},
			inputData: { body: { size: 'large' } },
			binary,
			triggerNode,
		});
		const withoutInput = buildInstanceAiRunPinDataPlan({
			workflowPinData: {},
			binary,
			triggerNode,
		});

		expect(withInput.triggerItems).toEqual([
			{ json: { headers: {}, query: {}, params: {}, body: { size: 'large' } }, binary },
		]);
		expect(withoutInput.startNodeName).toBe('Webhook');
		expect(withoutInput.mockDataSources).toContain('trigger_input');
		expect(withoutInput.triggerItems?.[0]).toMatchObject({ binary });
	});

	it('gives binary data in the JSON of the trigger item in combined binary mode', () => {
		const triggerNode = makeTriggerNode(FORM_TRIGGER_NODE_TYPE, 'Form');
		const binary = {
			data: { id: 'filesystem-v2:a', data: 'filesystem-v2', mimeType: 'image/png' },
		};

		const plan = buildInstanceAiRunPinDataPlan({
			workflowPinData: {},
			inputData: { name: 'Ada', _files: { other: { id: 'x', mimeType: 'text/plain' } } },
			binary,
			binaryMode: 'combined',
			triggerNode,
		});

		const item = plan.triggerItems?.[0];
		expect(item?.binary).toBeUndefined();
		expect(item?.json).toMatchObject({
			name: 'Ada',
			_files: { other: { id: 'x', mimeType: 'text/plain' }, ...binary },
		});
	});

	it('merges workflow pins, verification pins, and trigger input into one run plan', () => {
		const triggerNode = makeTriggerNode(WEBHOOK_NODE_TYPE, 'Webhook');
		const workflowPinData: IPinData = {
			'User Pinned Node': [{ json: { source: 'workflow' } }],
		};

		const plan = buildInstanceAiRunPinDataPlan({
			workflowPinData,
			verificationPinData: {
				'Simulated Node': [{ source: 'verification' }],
			},
			inputData: { event: 'signup' },
			triggerNode,
		});

		expect(plan.runPinData).toEqual({
			'User Pinned Node': [{ json: { source: 'workflow' } }],
			'Simulated Node': [{ json: { source: 'verification' } }],
			Webhook: [{ json: { headers: {}, query: {}, params: {}, body: { event: 'signup' } } }],
		});
		expect(plan.nonVerificationPinData).toEqual({
			'User Pinned Node': [{ json: { source: 'workflow' } }],
			Webhook: [{ json: { headers: {}, query: {}, params: {}, body: { event: 'signup' } } }],
		});
		expect(plan.verificationPinData).toEqual({
			'Simulated Node': [{ json: { source: 'verification' } }],
		});
		expect(plan.mockDataSources).toEqual([
			'trigger_input',
			'verification_pin_data',
			'workflow_pin_data',
		]);
		expect(plan.startNodeName).toBe('Webhook');
		expect(plan.triggerItems).toEqual([
			{ json: { headers: {}, query: {}, params: {}, body: { event: 'signup' } } },
		]);
		expect(plan.triggerExecutionData?.resultData.pinData).toEqual(plan.runPinData);
		expect(plan.triggerExecutionData?.executionData?.nodeExecutionStack[0]?.node).toBe(triggerNode);
	});

	it('preserves webhook envelope params and primitive body payloads', () => {
		const triggerNode = makeTriggerNode(WEBHOOK_NODE_TYPE, 'Webhook');

		const plan = buildInstanceAiRunPinDataPlan({
			workflowPinData: {},
			inputData: {
				headers: { 'x-request-id': 'req-1' },
				query: { search: 'rain' },
				params: { city: 'berlin' },
				body: 'raw-payload',
			},
			triggerNode,
		});

		expect(plan.triggerItems).toEqual([
			{
				json: {
					headers: { 'x-request-id': 'req-1' },
					query: { search: 'rain' },
					params: { city: 'berlin' },
					body: 'raw-payload',
				},
			},
		]);
	});

	it('rejects wrapped form trigger input', () => {
		const triggerNode = makeTriggerNode(FORM_TRIGGER_NODE_TYPE, 'Form');

		expect(() =>
			buildInstanceAiRunPinDataPlan({
				workflowPinData: {},
				inputData: { formFields: { name: 'Alice' } },
				triggerNode,
			}),
		).toThrow('must be a flat field map');
	});
});

describe('verification pin-data pruning', () => {
	it('removes unreached verification-only pins while preserving workflow pins', () => {
		const persistedPinData: IPinData = {
			'Reached Simulated Node': [{ json: { source: 'verification' } }],
			'Unreached Simulated Node': [{ json: { source: 'verification' } }],
			'Shared Pin Node': [{ json: { source: 'verification' } }],
			'Workflow Pin Node': [{ json: { source: 'workflow' } }],
		};

		const pruned = getPrunedVerificationPinData({
			persistedPinData,
			verificationPinData: {
				'Reached Simulated Node': [{ json: { source: 'verification' } }],
				'Unreached Simulated Node': [{ json: { source: 'verification' } }],
				'Shared Pin Node': [{ json: { source: 'verification' } }],
			},
			nonVerificationPinData: {
				'Shared Pin Node': [{ json: { source: 'workflow' } }],
				'Workflow Pin Node': [{ json: { source: 'workflow' } }],
			},
			reachedNodeNames: ['Reached Simulated Node'],
		});

		expect(pruned).toEqual({
			'Reached Simulated Node': [{ json: { source: 'verification' } }],
			'Shared Pin Node': [{ json: { source: 'workflow' } }],
			'Workflow Pin Node': [{ json: { source: 'workflow' } }],
		});
		expect(persistedPinData).toHaveProperty('Unreached Simulated Node');
	});

	it('returns undefined when pruning would not change persisted pin data', () => {
		const persistedPinData: IPinData = {
			'Reached Simulated Node': [{ json: { source: 'verification' } }],
		};

		expect(
			getPrunedVerificationPinData({
				persistedPinData,
				verificationPinData: persistedPinData,
				nonVerificationPinData: {},
				reachedNodeNames: ['Reached Simulated Node'],
			}),
		).toBeUndefined();
	});
});

describe('sdkPinDataToRuntime — node names that collide with object properties', () => {
	// The runtime map decides which nodes are pinned, so every node name has to
	// keep an entry of its own.
	test.each(['__proto__', 'constructor', 'prototype', 'toString'])(
		'keeps the entry for a node named %s',
		(nodeName) => {
			const runtime = sdkPinDataToRuntime({ [nodeName]: [{ ok: true }] });

			expect(Object.keys(runtime)).toContain(nodeName);
			expect(Object.entries(runtime)).toContainEqual([nodeName, [{ json: { ok: true } }]]);
		},
	);
});

describe('getPrunedVerificationPinData — node names that collide with object properties', () => {
	// Unreached verification pin data is dropped from the stored execution, and
	// that has to happen for every node name.
	test.each(['__proto__', 'constructor', 'toString', 'Normal Node'])(
		'prunes an unreached node named %s',
		(nodeName) => {
			const verificationPinData = sdkPinDataToRuntime({ [nodeName]: [{ ok: true }] });

			const next = getPrunedVerificationPinData({
				persistedPinData: verificationPinData,
				verificationPinData,
				nonVerificationPinData: {},
				reachedNodeNames: [],
			});

			expect(next).toBeDefined();
			expect(Object.keys(next ?? {})).not.toContain(nodeName);
		},
	);

	// Nothing was persisted for this node, so there is nothing to prune and the
	// caller must not be handed a rewritten map.
	test.each(['__proto__', 'constructor', 'toString'])(
		'reports no change for a node named %s that was never persisted',
		(nodeName) => {
			const next = getPrunedVerificationPinData({
				persistedPinData: {},
				verificationPinData: sdkPinDataToRuntime({ [nodeName]: [{ ok: true }] }),
				nonVerificationPinData: {},
				reachedNodeNames: [],
			});

			expect(next).toBeUndefined();
		},
	);

	test('keeps workflow pin data that the node had of its own', () => {
		const nodeName = '__proto__';
		const preserved = [{ json: { fromWorkflow: true } }];
		const verificationPinData = sdkPinDataToRuntime({ [nodeName]: [{ ok: true }] });

		const next = getPrunedVerificationPinData({
			persistedPinData: verificationPinData,
			verificationPinData,
			nonVerificationPinData: Object.fromEntries([[nodeName, preserved]]),
			reachedNodeNames: [],
		});

		expect(Object.entries(next ?? {})).toContainEqual([nodeName, preserved]);
	});
});

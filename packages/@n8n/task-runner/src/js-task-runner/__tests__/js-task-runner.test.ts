import { Tournament } from '@n8n/tournament';
import { DateTime, Duration, Interval } from 'luxon';
import {
	Expression,
	type IBinaryData,
	setGlobalState,
	type CodeExecutionMode,
	type IDataObject,
} from 'n8n-workflow';
import fs from 'node:fs';
import { builtinModules } from 'node:module';

import type { BaseRunnerConfig } from '@/config/base-runner-config';
import type { JsRunnerConfig } from '@/config/js-runner-config';
import { MainConfig } from '@/config/main-config';
import { ExecutionError } from '@/js-task-runner/errors/execution-error';
import { UnsupportedFunctionError } from '@/js-task-runner/errors/unsupported-function.error';
import type { JSExecSettings } from '@/js-task-runner/js-task-runner';
import { JsTaskRunner } from '@/js-task-runner/js-task-runner';
import {
	UNSUPPORTED_HELPER_FUNCTIONS,
	type DataRequestResponse,
	type InputDataChunkDefinition,
} from '@/runner-types';
import type { TaskParams } from '@/task-runner';

import {
	newDataRequestResponse,
	newTaskParamsWithSettings,
	newTaskState,
	withPairedItem,
	wrapIntoJson,
} from './test-data';

vi.mock('ws');

const defaultConfig = new MainConfig();
defaultConfig.jsRunnerConfig ??= {
	allowedBuiltInModules: '',
	allowedExternalModules: '',
	insecureMode: false,
};

describe('JsTaskRunner', () => {
	const createRunnerWithOpts = (
		jsRunnerOpts: Partial<JsRunnerConfig> = {},
		baseRunnerOpts: Partial<BaseRunnerConfig> = {},
	) =>
		new JsTaskRunner({
			baseRunnerConfig: {
				...defaultConfig.baseRunnerConfig,
				grantToken: 'grantToken',
				maxConcurrency: 1,
				taskBrokerUri: 'http://localhost',
				taskTimeout: 60,
				...baseRunnerOpts,
			},
			jsRunnerConfig: {
				...defaultConfig.jsRunnerConfig,
				...jsRunnerOpts,
			},
			sentryConfig: {
				dsn: '',
				deploymentName: '',
				environment: '',
				n8nVersion: '',
				profilingEnabled: false,
				tracesSampleRate: 0,
			},
		});

	const defaultTaskRunner = createRunnerWithOpts();

	const execTaskWithParams = async ({
		task,
		taskData,
		runner = defaultTaskRunner,
	}: {
		task: TaskParams<JSExecSettings>;
		taskData: DataRequestResponse;
		runner?: JsTaskRunner;
	}) => {
		vi.spyOn(runner, 'requestData').mockResolvedValue(taskData);
		return await runner.executeTask(task, new AbortController().signal);
	};

	afterEach(() => {
		vi.restoreAllMocks();
	});

	const executeForAllItems = async ({
		code,
		inputItems,
		settings,
		runner,
	}: {
		code: string;
		inputItems: IDataObject[];
		settings?: Partial<JSExecSettings>;
		runner?: JsTaskRunner;
	}) => {
		return await execTaskWithParams({
			task: newTaskParamsWithSettings({
				code,
				nodeMode: 'runOnceForAllItems',
				...settings,
			}),
			taskData: newDataRequestResponse(inputItems.map(wrapIntoJson)),
			runner,
		});
	};

	const executeForEachItem = async ({
		code,
		inputItems,
		settings,
		runner,
		chunk,
	}: {
		code: string;
		inputItems: IDataObject[];
		settings?: Partial<JSExecSettings>;
		runner?: JsTaskRunner;
		chunk?: InputDataChunkDefinition;
	}) => {
		return await execTaskWithParams({
			task: newTaskParamsWithSettings({
				code,
				nodeMode: 'runOnceForEachItem',
				chunk,
				...settings,
			}),
			taskData: newDataRequestResponse(inputItems.map(wrapIntoJson)),
			runner,
		});
	};

	describe('Buffer security', () => {
		it('should redirect Buffer.allocUnsafe to Buffer.alloc', async () => {
			const outcome = await executeForAllItems({
				code: 'const buf = Buffer.allocUnsafe(10); return [{ json: { allZeros: buf.every(b => b === 0) } }]',
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ allZeros: true })]);
		});

		it('should redirect Buffer.allocUnsafeSlow to Buffer.alloc', async () => {
			const outcome = await executeForAllItems({
				code: 'const buf = Buffer.allocUnsafeSlow(10); return [{ json: { allZeros: buf.every(b => b === 0) } }]',
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ allZeros: true })]);
		});

		it('should prevent bypass via Object.getOwnPropertyDescriptor', async () => {
			const outcome = await executeForAllItems({
				code: `
					const desc = Object.getOwnPropertyDescriptor(Buffer, 'allocUnsafe');
					const fn = desc && desc.value;
					const buf = fn(10);
					return [{ json: { allZeros: buf.every(b => b === 0) } }]
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ allZeros: true })]);
		});

		it('should prevent bypass via Object.getOwnPropertyDescriptor for allocUnsafeSlow', async () => {
			const outcome = await executeForAllItems({
				code: `
					const desc = Object.getOwnPropertyDescriptor(Buffer, 'allocUnsafeSlow');
					const fn = desc && desc.value;
					const buf = fn(10);
					return [{ json: { allZeros: buf.every(b => b === 0) } }]
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ allZeros: true })]);
		});

		it('should prevent bypass via Buffer.from([]).constructor.allocUnsafe', async () => {
			const outcome = await executeForAllItems({
				code: `
					const RealBuffer = Buffer.from([]).constructor;
					const buf = RealBuffer.allocUnsafe(100);
					return [{ json: { allZeros: buf.every(b => b === 0) } }]
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ allZeros: true })]);
		});

		it('should give small buffers their own backing memory', async () => {
			const outcome = await executeForAllItems({
				code: `
					const fromString = Buffer.from('.');
					const fromArray = Buffer.from([1, 2]);
					return [{ json: {
						fromString: fromString.buffer.byteLength,
						fromArray: fromArray.buffer.byteLength,
					} }]
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ fromString: 1, fromArray: 2 })]);
		});

		it('should prevent guest code from re-enabling the buffer pool', async () => {
			const outcome = await executeForAllItems({
				code: `
					Buffer.poolSize = 8192;
					return [{ json: { poolSize: Buffer.poolSize } }]
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ poolSize: 0 })]);
		});

		it('should support Buffer.from and Buffer.concat', async () => {
			const outcome = await executeForAllItems({
				code: `
					const buf1 = Buffer.from('hello');
					const buf2 = Buffer.from(' world');
					const combined = Buffer.concat([buf1, buf2]);
					return [{ json: { result: combined.toString() } }]
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ result: 'hello world' })]);
		});

		it('should support Buffer.isBuffer', async () => {
			const outcome = await executeForAllItems({
				code: `
					const buf = Buffer.from('test');
					return [{ json: { isBuf: Buffer.isBuffer(buf), notBuf: Buffer.isBuffer('str') } }]
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ isBuf: true, notBuf: false })]);
		});

		it('should support instanceof Buffer', async () => {
			const outcome = await executeForAllItems({
				code: `
					const buf = Buffer.from('test');
					return [{ json: { isInstance: buf instanceof Buffer } }]
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ isInstance: true })]);
		});
	});

	describe('console', () => {
		test.each<[CodeExecutionMode]>([['runOnceForAllItems'], ['runOnceForEachItem']])(
			'should make an rpc call for console log in %s mode',
			async (nodeMode) => {
				vi.spyOn(defaultTaskRunner, 'makeRpcCall').mockResolvedValue(undefined);
				const task = newTaskParamsWithSettings({
					code: "console.log('Hello', 'world!'); return {}",
					nodeMode,
				});

				await execTaskWithParams({
					task,
					taskData: newDataRequestResponse([wrapIntoJson({})]),
				});

				expect(defaultTaskRunner.makeRpcCall).toHaveBeenCalledWith(task.taskId, 'logNodeOutput', [
					"'Hello'",
					"'world!'",
				]);
			},
		);

		it('should not throw when using unsupported console methods', async () => {
			const task = newTaskParamsWithSettings({
				code: `
					console.warn('test');
					console.error('test');
					console.info('test');
					console.debug('test');
					console.trace('test');
					console.dir({});
					console.time('test');
					console.timeEnd('test');
					console.timeLog('test');
					console.assert(true);
					console.clear();
					console.group('test');
					console.groupEnd();
					console.table([]);
					return {json: {}}
				`,
				nodeMode: 'runOnceForAllItems',
			});

			await expect(
				execTaskWithParams({
					task,
					taskData: newDataRequestResponse([wrapIntoJson({})]),
				}),
			).resolves.toBeDefined();
		});

		it('should not throw when trying to log the context object', async () => {
			const task = newTaskParamsWithSettings({
				code: `
					console.log(this);
					return {json: {}}
				`,
				nodeMode: 'runOnceForAllItems',
			});

			await expect(
				execTaskWithParams({
					task,
					taskData: newDataRequestResponse([wrapIntoJson({})]),
				}),
			).resolves.toBeDefined();
		});

		it('should log the context object as [[ExecutionContext]]', async () => {
			const rpcCallSpy = vi.spyOn(defaultTaskRunner, 'makeRpcCall').mockResolvedValue(undefined);

			const task = newTaskParamsWithSettings({
				code: `
					console.log(this);
					return {json: {}}
				`,
				nodeMode: 'runOnceForAllItems',
			});

			await execTaskWithParams({
				task,
				taskData: newDataRequestResponse([wrapIntoJson({})]),
			});

			expect(rpcCallSpy).toHaveBeenCalledWith(task.taskId, 'logNodeOutput', [
				'[[ExecutionContext]]',
			]);
		});
	});

	describe('built-in methods and variables available in the context', () => {
		const inputItems = [{ a: 1 }];

		it('requires a node name in $() even when the previous node has data', async () => {
			await expect(executeForAllItems({ code: 'return $().all()', inputItems })).rejects.toThrow(
				"Specify a node name in $(), for example $('Edit Fields').all()",
			);
		});

		const testExpressionForAllItems = async (
			expression: string,
			expected: IDataObject | string | number | boolean,
		) => {
			const needsWrapping = typeof expected !== 'object';
			const outcome = await executeForAllItems({
				code: needsWrapping ? `return { val: ${expression} }` : `return ${expression}`,
				inputItems,
			});

			expect(outcome.result).toEqual(needsWrapping ? { val: expected } : expected);
		};

		const testExpressionForEachItem = async (
			expression: string,
			expected: IDataObject | string | number | boolean,
		) => {
			const needsWrapping = typeof expected !== 'object';
			const outcome = await executeForEachItem({
				code: needsWrapping ? `return { val: ${expression} }` : `return ${expression}`,
				inputItems,
			});

			// if expected has json property, use it, else use entire result
			const expectedJson =
				expected !== null && typeof expected === 'object' && 'json' in expected
					? expected.json
					: needsWrapping
						? { val: expected }
						: expected;

			expect(outcome.result).toEqual([{ json: expectedJson, pairedItem: { item: 0 } }]);
		};

		const testGroups = {
			// https://docs.n8n.io/code/builtin/current-node-input/
			'current node input': [
				['$input.first()', { json: inputItems[0] }],
				['$input.last()', { json: inputItems[inputItems.length - 1] }],
				['$input.params', { manualTriggerParam: 'empty' }],
			],
			// https://docs.n8n.io/code/builtin/output-other-nodes/
			'output of other nodes': [
				['$("Trigger").first()', { json: inputItems[0] }],
				['$("Trigger").last()', { json: inputItems[inputItems.length - 1] }],
				['$("Trigger").params', { manualTriggerParam: 'empty' }],
			],
			// https://docs.n8n.io/code/builtin/date-time/
			'date and time': [
				['$now', expect.any(DateTime)],
				['$today', expect.any(DateTime)],
				['{dt: DateTime}', { dt: expect.any(Function) }],
			],
			// https://docs.n8n.io/code/builtin/jmespath/
			JMESPath: [['{ val: $jmespath([{ f: 1 },{ f: 2 }], "[*].f") }', { val: [1, 2] }]],
			// https://docs.n8n.io/code/builtin/n8n-metadata/
			'n8n metadata': [
				[
					'$execution',
					{
						id: 'exec-id',
						mode: 'test',
						resumeFormUrl: 'http://formwaitingbaseurl/exec-id?signature=test-resume-token',
						resumeUrl: 'http://webhookwaitingbaseurl/exec-id?signature=test-resume-token',
						customData: {
							get: expect.any(Function),
							getAll: expect.any(Function),
							set: expect.any(Function),
							setAll: expect.any(Function),
						},
					},
				],
				['$("Trigger").isExecuted', true],
				['$nodeVersion', 2],
				['$prevNode.name', 'Trigger'],
				['$prevNode.outputIndex', 0],
				['$runIndex', 0],
				['{ wf: $workflow }', { wf: { active: true, id: '1', name: 'Test Workflow' } }],
				['$vars', { var: 'value' }],
				['$getWorkflowStaticData("global")', {}],
			],
			'Node.js internal functions': [
				['typeof Function', 'function'],
				['typeof eval', 'function'],
				['typeof setTimeout', 'function'],
				['typeof setInterval', 'function'],
				['typeof setImmediate', 'function'],
				['typeof clearTimeout', 'function'],
				['typeof clearInterval', 'function'],
				['typeof clearImmediate', 'function'],
			],
			eval: [['eval("1+2")', 3]],
			'JS built-ins': [
				['typeof btoa', 'function'],
				['typeof atob', 'function'],
				['typeof TextDecoder', 'function'],
				['typeof TextDecoderStream', 'function'],
				['typeof TextEncoder', 'function'],
				['typeof TextEncoderStream', 'function'],
				['typeof FormData', 'function'],
			],
		};

		for (const [groupName, tests] of Object.entries(testGroups)) {
			describe(`${groupName} runOnceForAllItems`, () => {
				test.each(tests)(
					'should have the %s available in the context',
					async (expression, expected) => {
						await testExpressionForAllItems(expression, expected);
					},
				);
			});

			describe(`${groupName} runOnceForEachItem`, () => {
				test.each(tests)(
					'should have the %s available in the context',
					async (expression, expected) => {
						await testExpressionForEachItem(expression, expected);
					},
				);
			});
		}

		describe('$env', () => {
			it('should have the env available in context when access has not been blocked', async () => {
				const outcome = await execTaskWithParams({
					task: newTaskParamsWithSettings({
						code: 'return { val: $env.VAR1 }',
						nodeMode: 'runOnceForAllItems',
					}),
					taskData: newDataRequestResponse(inputItems.map(wrapIntoJson), {
						envProviderState: {
							isEnvAccessBlocked: false,
							isProcessAvailable: true,
							env: { VAR1: 'value' },
						},
					}),
				});

				expect(outcome.result).toEqual({ val: 'value' });
			});

			it('should be possible to access env if it has been blocked', async () => {
				await expect(
					execTaskWithParams({
						task: newTaskParamsWithSettings({
							code: 'return { val: $env.VAR1 }',
							nodeMode: 'runOnceForAllItems',
						}),
						taskData: newDataRequestResponse(inputItems.map(wrapIntoJson), {
							envProviderState: {
								isEnvAccessBlocked: true,
								isProcessAvailable: true,
								env: { VAR1: 'value' },
							},
						}),
					}),
				).rejects.toThrow('access to env vars denied');
			});

			it('should not be possible to iterate $env', async () => {
				const outcome = await execTaskWithParams({
					task: newTaskParamsWithSettings({
						code: 'return Object.values($env).concat(Object.keys($env))',
						nodeMode: 'runOnceForAllItems',
					}),
					taskData: newDataRequestResponse(inputItems.map(wrapIntoJson), {
						envProviderState: {
							isEnvAccessBlocked: false,
							isProcessAvailable: true,
							env: { VAR1: '1', VAR2: '2', VAR3: '3' },
						},
					}),
				});

				expect(outcome.result).toEqual([]);
			});

			it("should not expose task runner's env variables even if no env state is received", async () => {
				process.env.N8N_RUNNERS_TASK_BROKER_URI = 'http://127.0.0.1:5679';
				const outcome = await execTaskWithParams({
					task: newTaskParamsWithSettings({
						code: 'return { val: $env.N8N_RUNNERS_TASK_BROKER_URI }',
						nodeMode: 'runOnceForAllItems',
					}),
					taskData: newDataRequestResponse(inputItems.map(wrapIntoJson), {
						envProviderState: undefined,
					}),
				});

				expect(outcome.result).toEqual({ val: undefined });
			});
		});

		describe('timezone', () => {
			it('should use the specified timezone in the workflow', async () => {
				const taskData = newDataRequestResponse(inputItems.map(wrapIntoJson), {});
				taskData.workflow.settings = {
					timezone: 'Europe/Helsinki',
				};

				const outcome = (await execTaskWithParams({
					task: newTaskParamsWithSettings({
						code: 'return { val: $now.toSeconds() }',
						nodeMode: 'runOnceForAllItems',
					}),
					taskData,
				})) as { result: { val: number } };
				const helsinkiTimeNow = DateTime.now().setZone('Europe/Helsinki').toSeconds();

				// Expect the shape of the result
				expect(outcome.result).toEqual({ val: expect.any(Number) });

				// Expect the times to be within 500ms of each other
				const runnerTimeNow = outcome.result.val;
				expect(Math.abs(helsinkiTimeNow - runnerTimeNow)).toBeLessThan(0.5);
			});

			it('should use the default timezone', async () => {
				setGlobalState({
					defaultTimezone: 'Europe/Helsinki',
				});

				const outcome = await execTaskWithParams({
					task: newTaskParamsWithSettings({
						code: 'return { val: $now.toSeconds() }',
						nodeMode: 'runOnceForAllItems',
					}),
					taskData: newDataRequestResponse(inputItems.map(wrapIntoJson), {}),
				});

				const helsinkiTimeNow = DateTime.now().setZone('Europe/Helsinki').toSeconds();
				expect(outcome.result).toEqual({ val: expect.closeTo(helsinkiTimeNow, 0) });
			});
		});

		describe("$getWorkflowStaticData('global')", () => {
			it('should have the global workflow static data available in runOnceForAllItems', async () => {
				const outcome = await execTaskWithParams({
					task: newTaskParamsWithSettings({
						code: 'return { val: $getWorkflowStaticData("global") }',
						nodeMode: 'runOnceForAllItems',
					}),
					taskData: newDataRequestResponse(inputItems.map(wrapIntoJson), {
						staticData: {
							global: { key: 'value' },
						},
					}),
				});

				expect(outcome.result).toEqual({ val: { key: 'value' } });
			});

			it('should have the global workflow static data available in runOnceForEachItem', async () => {
				const outcome = await execTaskWithParams({
					task: newTaskParamsWithSettings({
						code: 'return { val: $getWorkflowStaticData("global") }',
						nodeMode: 'runOnceForEachItem',
					}),
					taskData: newDataRequestResponse(inputItems.map(wrapIntoJson), {
						staticData: {
							global: { key: 'value' },
						},
					}),
				});

				expect(outcome.result).toEqual([
					withPairedItem(0, wrapIntoJson({ val: { key: 'value' } })),
				]);
			});

			test.each<[CodeExecutionMode]>([['runOnceForAllItems'], ['runOnceForEachItem']])(
				"does not return static data if it hasn't been modified in %s",
				async (mode) => {
					const outcome = await execTaskWithParams({
						task: newTaskParamsWithSettings({
							code: `
								const staticData = $getWorkflowStaticData("global");
								return { val: staticData };
							`,
							nodeMode: mode,
						}),
						taskData: newDataRequestResponse(inputItems.map(wrapIntoJson), {
							staticData: {
								global: { key: 'value' },
							},
						}),
					});

					expect(outcome.staticData).toBeUndefined();
				},
			);

			test.each<[CodeExecutionMode]>([['runOnceForAllItems'], ['runOnceForEachItem']])(
				'returns the updated static data in %s',
				async (mode) => {
					const outcome = await execTaskWithParams({
						task: newTaskParamsWithSettings({
							code: `
								const staticData = $getWorkflowStaticData("global");
								staticData.newKey = 'newValue';
								return { val: staticData };
							`,
							nodeMode: mode,
						}),
						taskData: newDataRequestResponse(inputItems.map(wrapIntoJson), {
							staticData: {
								global: { key: 'value' },
								'node:OtherNode': { some: 'data' },
							},
						}),
					});

					expect(outcome.staticData).toEqual({
						global: { key: 'value', newKey: 'newValue' },
						'node:OtherNode': { some: 'data' },
					});
				},
			);
		});

		describe("$getWorkflowStaticData('node')", () => {
			const createTaskDataWithNodeStaticData = (nodeStaticData: IDataObject) => {
				const taskData = newDataRequestResponse(inputItems.map(wrapIntoJson));
				const taskDataKey = `node:${taskData.node.name}`;
				taskData.workflow.staticData = {
					global: { 'global-key': 'global-value' },
					'node:OtherNode': { 'other-key': 'other-value' },
					[taskDataKey]: nodeStaticData,
				};

				return taskData;
			};

			it('should have the node workflow static data available in runOnceForAllItems', async () => {
				const outcome = await execTaskWithParams({
					task: newTaskParamsWithSettings({
						code: 'return { val: $getWorkflowStaticData("node") }',
						nodeMode: 'runOnceForAllItems',
					}),
					taskData: createTaskDataWithNodeStaticData({ key: 'value' }),
				});

				expect(outcome.result).toEqual({ val: { key: 'value' } });
			});

			it('should have the node workflow static data available in runOnceForEachItem', async () => {
				const outcome = await execTaskWithParams({
					task: newTaskParamsWithSettings({
						code: 'return { val: $getWorkflowStaticData("node") }',
						nodeMode: 'runOnceForEachItem',
					}),
					taskData: createTaskDataWithNodeStaticData({ key: 'value' }),
				});

				expect(outcome.result).toEqual([
					withPairedItem(0, wrapIntoJson({ val: { key: 'value' } })),
				]);
			});

			test.each<[CodeExecutionMode]>([['runOnceForAllItems'], ['runOnceForEachItem']])(
				"does not return static data if it hasn't been modified in %s",
				async (mode) => {
					const outcome = await execTaskWithParams({
						task: newTaskParamsWithSettings({
							code: `
								const staticData = $getWorkflowStaticData("node");
								return { val: staticData };
							`,
							nodeMode: mode,
						}),
						taskData: createTaskDataWithNodeStaticData({ key: 'value' }),
					});

					expect(outcome.staticData).toBeUndefined();
				},
			);

			test.each<[CodeExecutionMode]>([['runOnceForAllItems'], ['runOnceForEachItem']])(
				'returns the updated static data in %s',
				async (mode) => {
					const outcome = await execTaskWithParams({
						task: newTaskParamsWithSettings({
							code: `
								const staticData = $getWorkflowStaticData("node");
								staticData.newKey = 'newValue';
								return { val: staticData };
							`,
							nodeMode: mode,
						}),
						taskData: createTaskDataWithNodeStaticData({ key: 'value' }),
					});

					expect(outcome.staticData).toEqual({
						global: { 'global-key': 'global-value' },
						'node:JsCode': {
							key: 'value',
							newKey: 'newValue',
						},
						'node:OtherNode': {
							'other-key': 'other-value',
						},
					});
				},
			);
		});

		describe('helpers', () => {
			const binaryDataFile: IBinaryData = {
				data: 'data',
				fileName: 'file.txt',
				mimeType: 'text/plain',
			};

			const groups = [
				{
					method: 'helpers.assertBinaryData',
					invocation: "helpers.assertBinaryData(0, 'binaryFile')",
					expectedParams: [0, 'binaryFile'],
				},
				{
					method: 'helpers.getBinaryDataBuffer',
					invocation: "helpers.getBinaryDataBuffer(0, 'binaryFile')",
					expectedParams: [0, 'binaryFile'],
				},
				{
					method: 'helpers.prepareBinaryData',
					invocation: "helpers.prepareBinaryData(Buffer.from('123'), 'file.txt', 'text/plain')",
					expectedParams: [Buffer.from('123'), 'file.txt', 'text/plain'],
				},
				{
					method: 'helpers.setBinaryDataBuffer',
					invocation:
						"helpers.setBinaryDataBuffer({ data: '123', mimeType: 'text/plain' }, Buffer.from('321'))",
					expectedParams: [{ data: '123', mimeType: 'text/plain' }, Buffer.from('321')],
				},
				{
					method: 'helpers.binaryToString',
					invocation: "helpers.binaryToString(Buffer.from('123'), 'utf8')",
					expectedParams: [Buffer.from('123'), 'utf8'],
				},
				{
					method: 'helpers.httpRequest',
					invocation: "helpers.httpRequest({ method: 'GET', url: 'http://localhost' })",
					expectedParams: [{ method: 'GET', url: 'http://localhost' }],
				},
			];

			for (const group of groups) {
				it(`${group.method} for runOnceForAllItems`, async () => {
					// Arrange
					const rpcCallSpy = vi
						.spyOn(defaultTaskRunner, 'makeRpcCall')
						.mockResolvedValue(undefined);

					// Act
					await execTaskWithParams({
						task: newTaskParamsWithSettings({
							code: `await ${group.invocation}; return []`,
							nodeMode: 'runOnceForAllItems',
						}),
						taskData: newDataRequestResponse(
							[{ json: {}, binary: { binaryFile: binaryDataFile } }],
							{},
						),
					});

					// Assert
					expect(rpcCallSpy).toHaveBeenCalledWith('1', group.method, group.expectedParams);
				});

				it(`${group.method} for runOnceForEachItem`, async () => {
					// Arrange
					const rpcCallSpy = vi
						.spyOn(defaultTaskRunner, 'makeRpcCall')
						.mockResolvedValue(undefined);

					// Act
					await execTaskWithParams({
						task: newTaskParamsWithSettings({
							code: `await ${group.invocation}; return {}`,
							nodeMode: 'runOnceForEachItem',
						}),
						taskData: newDataRequestResponse(
							[{ json: {}, binary: { binaryFile: binaryDataFile } }],
							{},
						),
					});

					expect(rpcCallSpy).toHaveBeenCalledWith('1', group.method, group.expectedParams);
				});
			}

			describe('unsupported methods', () => {
				for (const unsupportedFunction of UNSUPPORTED_HELPER_FUNCTIONS) {
					it(`should throw an error if ${unsupportedFunction} is used in runOnceForAllItems`, async () => {
						// Act & Assert
						await expect(
							executeForAllItems({
								code: `${unsupportedFunction}()`,
								inputItems,
							}),
						).rejects.toThrow(UnsupportedFunctionError);
					});

					it(`should throw an error if ${unsupportedFunction} is used in runOnceForEachItem`, async () => {
						// Act & Assert
						await expect(
							executeForEachItem({
								code: `${unsupportedFunction}()`,
								inputItems,
							}),
						).rejects.toThrow(UnsupportedFunctionError);
					});
				}
			});
		});

		it('should allow access to Node.js Buffers', async () => {
			const outcomeAll = await execTaskWithParams({
				task: newTaskParamsWithSettings({
					code: 'return { val: Buffer.from("test-buffer").toString() }',
					nodeMode: 'runOnceForAllItems',
				}),
				taskData: newDataRequestResponse(inputItems.map(wrapIntoJson), {
					envProviderState: undefined,
				}),
			});

			expect(outcomeAll.result).toEqual({ val: 'test-buffer' });

			const outcomePer = await execTaskWithParams({
				task: newTaskParamsWithSettings({
					code: 'return { val: Buffer.from("test-buffer").toString() }',
					nodeMode: 'runOnceForEachItem',
				}),
				taskData: newDataRequestResponse(inputItems.map(wrapIntoJson), {
					envProviderState: undefined,
				}),
			});

			expect(outcomePer.result).toEqual([
				{ ...wrapIntoJson({ val: 'test-buffer' }), pairedItem: { item: 0 } },
			]);
		});
	});

	describe('runOnceForAllItems', () => {
		describe('continue on fail', () => {
			it('should return an item with the error if continueOnFail is true', async () => {
				const outcome = await executeForAllItems({
					code: 'throw new Error("Error message")',
					inputItems: [{ a: 1 }],
					settings: { continueOnFail: true },
				});

				expect(outcome).toEqual({
					result: [wrapIntoJson({ error: 'Error message [line 1]' })],
					customData: undefined,
				});
			});

			it('should throw an error if continueOnFail is false', async () => {
				await expect(
					executeForAllItems({
						code: 'throw new Error("Error message")',
						inputItems: [{ a: 1 }],
						settings: { continueOnFail: false },
					}),
				).rejects.toThrow('Error message');
			});
		});

		it('should return static items', async () => {
			const outcome = await executeForAllItems({
				code: 'return [{json: {b: 1}}]',
				inputItems: [{ a: 1 }],
			});

			expect(outcome).toEqual({
				result: [wrapIntoJson({ b: 1 })],
				customData: undefined,
			});
		});

		it('maps null into an empty array', async () => {
			const outcome = await executeForAllItems({
				code: 'return null',
				inputItems: [{ a: 1 }],
			});

			expect(outcome).toEqual({
				result: [],
				customData: undefined,
			});
		});

		it("should wrap items into json if they aren't", async () => {
			const outcome = await executeForAllItems({
				code: 'return [{b: 1}]',
				inputItems: [{ a: 1 }],
			});

			expect(outcome).toEqual({
				result: [{ b: 1 }],
				customData: undefined,
			});
		});

		it('should not wrap single item into an array and json', async () => {
			const outcome = await executeForAllItems({
				code: 'return {b: 1}',
				inputItems: [{ a: 1 }],
			});

			expect(outcome).toEqual({
				result: { b: 1 },
				customData: undefined,
			});
		});

		test.each([['items'], ['$input.all()'], ["$('Trigger').all()"], ['$items()']])(
			'should have all input items in the context as %s',
			async (expression) => {
				const outcome = await executeForAllItems({
					code: `return ${expression}`,
					inputItems: [{ a: 1 }, { a: 2 }],
				});

				expect(outcome).toEqual({
					result: [wrapIntoJson({ a: 1 }), wrapIntoJson({ a: 2 })],
					customData: undefined,
				});
			},
		);
	});

	describe('runForEachItem', () => {
		describe('continue on fail', () => {
			it('should return an item with the error if continueOnFail is true', async () => {
				const outcome = await executeForEachItem({
					code: 'throw new Error("Error message")',
					inputItems: [{ a: 1 }, { a: 2 }],
					settings: { continueOnFail: true },
				});

				expect(outcome).toEqual({
					result: [
						withPairedItem(0, wrapIntoJson({ error: 'Error message [line 1]' })),
						withPairedItem(1, wrapIntoJson({ error: 'Error message [line 1]' })),
					],
					customData: undefined,
				});
			});

			it('should throw an error if continueOnFail is false', async () => {
				await expect(
					executeForEachItem({
						code: 'throw new Error("Error message")',
						inputItems: [{ a: 1 }],
						settings: { continueOnFail: false },
					}),
				).rejects.toThrow('Error message');
			});

			it('should not duplicate binary data in json property when only binary is returned', async () => {
				const outcome = await executeForEachItem({
					code: "return { binary: { file: { data: 'test' } } }",
					inputItems: [{ a: 1 }],
				});

				expect(outcome).toEqual({
					result: [
						{
							json: {},
							binary: { file: { data: 'test' } },
							pairedItem: { item: 0 },
						},
					],
					customData: undefined,
				});
			});

			it('should not include metadata properties in json when only binary is returned', async () => {
				const outcome = await executeForEachItem({
					code: "return { binary: { file: { data: 'test' } }, pairedItem: 1 }",
					inputItems: [{ a: 1 }],
				});

				expect(outcome).toEqual({
					result: [
						{
							json: {},
							binary: { file: { data: 'test' } },
							pairedItem: { item: 0 },
						},
					],
					customData: undefined,
				});
			});
		});

		describe('chunked execution', () => {
			it('should use correct index for each item', async () => {
				const outcome = await executeForEachItem({
					code: 'return { ...$json, idx: $itemIndex }',
					inputItems: [{ a: 1 }, { b: 2 }, { c: 3 }],
					chunk: {
						startIndex: 100,
						count: 3,
					},
				});

				expect(outcome).toEqual({
					result: [
						withPairedItem(100, wrapIntoJson({ a: 1, idx: 100 })),
						withPairedItem(101, wrapIntoJson({ b: 2, idx: 101 })),
						withPairedItem(102, wrapIntoJson({ c: 3, idx: 102 })),
					],
					customData: undefined,
				});
			});
		});

		it('should return static items', async () => {
			const outcome = await executeForEachItem({
				code: 'return {json: {b: 1}}',
				inputItems: [{ a: 1 }],
			});

			expect(outcome).toEqual({
				result: [withPairedItem(0, wrapIntoJson({ b: 1 }))],
				customData: undefined,
			});
		});

		it('should filter out null values', async () => {
			const outcome = await executeForEachItem({
				code: 'return item.json.a === 1 ? item : null',
				inputItems: [{ a: 1 }, { a: 2 }, { a: 3 }],
			});

			expect(outcome).toEqual({
				result: [withPairedItem(0, wrapIntoJson({ a: 1 }))],
				customData: undefined,
			});
		});

		test.each([['item'], ['$input.item'], ['{ json: $json }']])(
			'should have the current input item in the context as %s',
			async (expression) => {
				const outcome = await executeForEachItem({
					code: `return ${expression}`,
					inputItems: [{ a: 1 }, { a: 2 }],
				});

				expect(outcome).toEqual({
					result: [
						withPairedItem(0, wrapIntoJson({ a: 1 })),
						withPairedItem(1, wrapIntoJson({ a: 2 })),
					],
					customData: undefined,
				});
			},
		);
	});

	describe('require', () => {
		const inputItems = [{ a: 1 }];
		const packageJson = JSON.parse(fs.readFileSync('package.json', 'utf8'));

		describe('blocked by default', () => {
			const testCases = [...builtinModules, ...Object.keys(packageJson.dependencies)];

			test.each(testCases)(
				'should throw an error when requiring %s in runOnceForAllItems mode',
				async (module) => {
					await expect(
						executeForAllItems({
							code: `return require('${module}')`,
							inputItems,
						}),
					).rejects.toThrow(`Module '${module}' is disallowed`);
				},
			);

			test.each(testCases)(
				'should throw an error when requiring %s in runOnceForEachItem mode',
				async (module) => {
					await expect(
						executeForEachItem({
							code: `return require('${module}')`,
							inputItems,
						}),
					).rejects.toThrow(`Module '${module}' is disallowed`);
				},
			);
		});

		describe('all built-ins allowed with *', () => {
			const testCases = builtinModules;
			const runner = createRunnerWithOpts({
				allowedBuiltInModules: '*',
			});

			test.each(testCases)(
				'should be able to require %s in runOnceForAllItems mode',
				async (module) => {
					await expect(
						executeForAllItems({
							code: `return { val: require('${module}') }`,
							inputItems,
							runner,
						}),
					).resolves.toBeDefined();
				},
			);

			test.each(testCases)(
				'should be able to require %s in runOnceForEachItem mode',
				async (module) => {
					await expect(
						executeForEachItem({
							code: `return { val: require('${module}') }`,
							inputItems,
							runner,
						}),
					).resolves.toBeDefined();
				},
			);
		});

		describe('all external modules allowed with *', () => {
			// Packages that use subpath exports only (no root "." export) must be
			// tested via a known subpath instead of the bare package name.
			const subpathOnlyModules: Record<string, string> = {
				'@n8n/utils': '@n8n/utils/result',
			};
			const testCases = Object.keys(packageJson.dependencies).map((dep) => ({
				dep,
				requirePath: subpathOnlyModules[dep] ?? dep,
			}));
			const runner = createRunnerWithOpts({
				allowedExternalModules: '*',
			});

			test.each(testCases)(
				'should be able to require $dep in runOnceForAllItems mode',
				async ({ requirePath }) => {
					await expect(
						executeForAllItems({
							code: `return { val: require('${requirePath}') }`,
							inputItems,
							runner,
						}),
					).resolves.toBeDefined();
				},
			);

			test.each(testCases)(
				'should be able to require $dep in runOnceForEachItem mode',
				async ({ requirePath }) => {
					await expect(
						executeForEachItem({
							code: `return { val: require('${requirePath}') }`,
							inputItems,
							runner,
						}),
					).resolves.toBeDefined();
				},
			);
		});

		describe('specifically allowed built-in modules', () => {
			const runner = createRunnerWithOpts({
				allowedBuiltInModules: 'crypto,path',
			});

			const allowedCases = [
				['crypto', 'require("crypto").randomBytes(16).toString("hex")', expect.any(String)],
				['path', 'require("path").normalize("/root/./dir")', '/root/dir'],
			];

			const blockedCases = [['http'], ['process']];

			test.each(allowedCases)(
				'should allow requiring %s in runOnceForAllItems mode',
				async (_moduleName, expression, expected) => {
					const outcome = await executeForAllItems({
						code: `return { val: ${expression} }`,
						inputItems,
						runner,
					});

					expect(outcome.result).toEqual({ val: expected });
				},
			);

			test.each(allowedCases)(
				'should allow requiring %s in runOnceForEachItem mode',
				async (_moduleName, expression, expected) => {
					const outcome = await executeForEachItem({
						code: `return { val: ${expression} }`,
						inputItems,
						runner,
					});

					expect(outcome.result).toEqual([withPairedItem(0, wrapIntoJson({ val: expected }))]);
				},
			);

			test.each(blockedCases)(
				'should throw when trying to require %s in runOnceForAllItems mode',
				async (moduleName) => {
					await expect(
						executeForAllItems({
							code: `require("${moduleName}")`,
							inputItems,
							runner,
						}),
					).rejects.toThrow(`Module '${moduleName}' is disallowed`);
				},
			);

			test.each(blockedCases)(
				'should throw when trying to require %s in runOnceForEachItem mode',
				async (moduleName) => {
					await expect(
						executeForEachItem({
							code: `require("${moduleName}")`,
							inputItems,
							runner,
						}),
					).rejects.toThrow(`Module '${moduleName}' is disallowed`);
				},
			);
		});

		describe('specifically allowed external modules', () => {
			const runner = createRunnerWithOpts({
				allowedExternalModules: 'nanoid',
			});

			const allowedCases = [['nanoid', 'require("nanoid").nanoid()', expect.any(String)]];

			const blockedCases = [['n8n-core']];

			test.each(allowedCases)(
				'should allow requiring %s in runOnceForAllItems mode',
				async (_moduleName, expression, expected) => {
					const outcome = await executeForAllItems({
						code: `return { val: ${expression} }`,
						inputItems,
						runner,
					});

					expect(outcome.result).toEqual({ val: expected });
				},
			);

			test.each(allowedCases)(
				'should allow requiring %s in runOnceForEachItem mode',
				async (_moduleName, expression, expected) => {
					const outcome = await executeForEachItem({
						code: `return { val: ${expression} }`,
						inputItems,
						runner,
					});

					expect(outcome.result).toEqual([withPairedItem(0, wrapIntoJson({ val: expected }))]);
				},
			);

			test.each(blockedCases)(
				'should throw when trying to require %s in runOnceForAllItems mode',
				async (moduleName) => {
					await expect(
						executeForAllItems({
							code: `require("${moduleName}")`,
							inputItems,
							runner,
						}),
					).rejects.toThrow(`Module '${moduleName}' is disallowed`);
				},
			);

			test.each(blockedCases)(
				'should throw when trying to require %s in runOnceForEachItem mode',
				async (moduleName) => {
					await expect(
						executeForEachItem({
							code: `require("${moduleName}")`,
							inputItems,
							runner,
						}),
					).rejects.toThrow(`Module '${moduleName}' is disallowed`);
				},
			);
		});
	});

	describe('errors', () => {
		test.each<[CodeExecutionMode]>([['runOnceForAllItems'], ['runOnceForEachItem']])(
			'should throw an ExecutionError if the code is invalid in %s mode',
			async (nodeMode) => {
				await expect(
					execTaskWithParams({
						task: newTaskParamsWithSettings({
							code: 'unknown',
							nodeMode,
						}),
						taskData: newDataRequestResponse([wrapIntoJson({ a: 1 })]),
					}),
				).rejects.toThrow(ExecutionError);
			},
		);

		// A database driver error, e.g. `pg`'s `DatabaseError`, sets `name` to
		// `'error'`, so V8 renders the stack header lowercased as `error: <message>`.
		// The message the database gave must survive to the user.
		test.each<[CodeExecutionMode]>([['runOnceForAllItems'], ['runOnceForEachItem']])(
			'should surface the message of a rethrown database error in %s mode',
			async (nodeMode) => {
				const code = `
					const dbError = new Error('duplicate key value violates unique constraint "users_email_key"');
					dbError.name = 'error';
					dbError.code = '23505';
					throw dbError;
				`;

				await expect(
					execTaskWithParams({
						task: newTaskParamsWithSettings({ code, nodeMode }),
						taskData: newDataRequestResponse([wrapIntoJson({ a: 1 })]),
					}),
				).rejects.toThrow('duplicate key value violates unique constraint "users_email_key"');
			},
		);

		it('sends serializes an error correctly', async () => {
			const runner = createRunnerWithOpts({});
			const taskId = '1';
			const task = newTaskState(taskId);
			const taskSettings: JSExecSettings = {
				code: 'unknown; return []',
				nodeMode: 'runOnceForAllItems',
				continueOnFail: false,
				workflowMode: 'manual',
			};
			runner.runningTasks.set(taskId, task);

			const sendSpy = vi.spyOn(runner.ws, 'send').mockImplementation(() => {});
			vi.spyOn(runner, 'sendOffers').mockImplementation(() => {});
			vi.spyOn(runner, 'requestData').mockResolvedValue(
				newDataRequestResponse([wrapIntoJson({ a: 1 })]),
			);

			await runner.receivedSettings(taskId, taskSettings);

			expect(sendSpy).toHaveBeenCalled();
			const calledWith = sendSpy.mock.calls[0][0] as string;
			expect(typeof calledWith).toBe('string');
			const calledObject = JSON.parse(calledWith);
			expect(calledObject).toEqual({
				type: 'runner:taskerror',
				taskId,
				error: {
					stack: expect.any(String),
					message: 'unknown is not defined [line 1]',
					description: 'ReferenceError',
					lineNumber: 1,
				},
			});
		});
	});

	describe('idle timeout', () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('should set idle timer when instantiated', () => {
			const idleTimeout = 5;
			const runner = createRunnerWithOpts({}, { idleTimeout });
			const emitSpy = vi.spyOn(runner, 'emit');

			vi.advanceTimersByTime(idleTimeout * 1000 - 100);
			expect(emitSpy).not.toHaveBeenCalledWith('runner:reached-idle-timeout');

			vi.advanceTimersByTime(idleTimeout * 1000);
			expect(emitSpy).toHaveBeenCalledWith('runner:reached-idle-timeout');
		});

		it('should reset idle timer when accepting a task', () => {
			const idleTimeout = 5;
			const runner = createRunnerWithOpts({}, { idleTimeout });
			const taskId = '123';
			const offerId = 'offer123';
			const emitSpy = vi.spyOn(runner, 'emit');

			vi.advanceTimersByTime(idleTimeout * 1000 - 100);
			expect(emitSpy).not.toHaveBeenCalledWith('runner:reached-idle-timeout');

			runner.openOffers.set(offerId, {
				offerId,
				validUntil: process.hrtime.bigint() + BigInt(idleTimeout * 1000 * 1_000_000),
			});
			runner.offerAccepted(offerId, taskId);

			vi.advanceTimersByTime(200);
			expect(emitSpy).not.toHaveBeenCalledWith('runner:reached-idle-timeout'); // because timer was reset

			runner.runningTasks.clear();

			vi.advanceTimersByTime(idleTimeout * 1000);
			expect(emitSpy).toHaveBeenCalledWith('runner:reached-idle-timeout');
		});

		it('should reset idle timer when finishing a task', async () => {
			const idleTimeout = 5;
			const runner = createRunnerWithOpts({}, { idleTimeout });
			const taskId = '123';
			const emitSpy = vi.spyOn(runner, 'emit');
			vi.spyOn(runner, 'executeTask').mockResolvedValue({ result: [] });

			runner.runningTasks.set(taskId, newTaskState(taskId));

			vi.advanceTimersByTime(idleTimeout * 1000 - 100);
			expect(emitSpy).not.toHaveBeenCalledWith('runner:reached-idle-timeout');

			await runner.receivedSettings(taskId, {});

			vi.advanceTimersByTime(200);
			expect(emitSpy).not.toHaveBeenCalledWith('runner:reached-idle-timeout'); // because timer was reset

			vi.advanceTimersByTime(idleTimeout * 1000);
			expect(emitSpy).toHaveBeenCalledWith('runner:reached-idle-timeout');
		});

		it('should never reach idle timeout if idle timeout is set to 0', () => {
			const runner = createRunnerWithOpts({}, { idleTimeout: 0 });
			const emitSpy = vi.spyOn(runner, 'emit');

			vi.advanceTimersByTime(999999);
			expect(emitSpy).not.toHaveBeenCalledWith('runner:reached-idle-timeout');
		});

		it('should not reach idle timeout if there are running tasks', () => {
			const idleTimeout = 5;
			const runner = createRunnerWithOpts({}, { idleTimeout });
			const taskId = '123';
			const emitSpy = vi.spyOn(runner, 'emit');
			const task = newTaskState(taskId);

			runner.runningTasks.set(taskId, task);

			vi.advanceTimersByTime(idleTimeout * 1000);
			expect(emitSpy).not.toHaveBeenCalledWith('runner:reached-idle-timeout');
			task.cleanup();
		});
	});

	describe('prototype pollution prevention', () => {
		const checkPrototypeIntact = () => {
			const obj: Record<string, unknown> = {};
			expect(obj.maliciousKey).toBeUndefined();
		};

		test('Object.setPrototypeOf should no-op for local object', async () => {
			checkPrototypeIntact();

			const outcome = await executeForAllItems({
				code: `
					const obj = {};
					Object.setPrototypeOf(obj, { maliciousKey: 'value' });
					return [{ json: { prototypeChanged: obj.maliciousKey !== undefined } }];
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ prototypeChanged: false })]);
			checkPrototypeIntact();
		});

		test('Reflect.setPrototypeOf should no-op for local object', async () => {
			checkPrototypeIntact();

			const outcome = await executeForAllItems({
				code: `
					const obj = {};
					Reflect.setPrototypeOf(obj, { maliciousKey: 'value' });
					return [{ json: { prototypeChanged: obj.maliciousKey !== undefined } }];
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ prototypeChanged: false })]);
			checkPrototypeIntact();
		});

		test('Object.setPrototypeOf should no-op for incoming object', async () => {
			checkPrototypeIntact();

			const outcome = await executeForAllItems({
				code: `
					const obj = $input.first();
					Object.setPrototypeOf(obj, { maliciousKey: 'value' });
					return [{ json: { prototypeChanged: obj.maliciousKey !== undefined } }];
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ prototypeChanged: false })]);
			checkPrototypeIntact();
		});

		test('Reflect.setPrototypeOf should no-op for incoming object', async () => {
			checkPrototypeIntact();

			const outcome = await executeForAllItems({
				code: `
					const obj = $input.first();
					Reflect.setPrototypeOf(obj, { maliciousKey: 'value' });
					return [{ json: { prototypeChanged: obj.maliciousKey !== undefined } }];
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ prototypeChanged: false })]);
			checkPrototypeIntact();
		});

		test('should freeze luxon prototypes', async () => {
			const outcome = await executeForAllItems({
				code: `
				[DateTime, Interval, Duration]
						.forEach(constructor => {
								constructor.prototype.maliciousKey = 'value';
						});

				return []
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([]);

			// @ts-expect-error Non-existing property
			expect(DateTime.now().maliciousKey).toBeUndefined();
			// @ts-expect-error Non-existing property
			expect(Interval.fromISO('P1Y2M10DT2H30M').maliciousKey).toBeUndefined();
			// @ts-expect-error Non-existing property
			expect(Duration.fromObject({ hours: 1 }).maliciousKey).toBeUndefined();
		});

		test('should prevent overwriting Object.keys via module.constructor', async () => {
			const outcome = await executeForAllItems({
				code: `
					module.constructor.keys = () => ['polluted'];
					return [{ json: { keyCount: Object.keys({ a: 1, b: 2 }).length } }];
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([wrapIntoJson({ keyCount: 2 })]);
		});

		test('should keep module.constructor in the sandbox realm', async () => {
			const outcome = await executeForAllItems({
				code: `
					return [{
						json: {
							isSandboxObject: module.constructor === Object,
							isFrozen: Object.isFrozen(module.constructor),
						},
					}];
				`,
				inputItems: [{ a: 1 }],
			});

			expect(outcome.result).toEqual([
				wrapIntoJson({
					isSandboxObject: true,
					isFrozen: true,
				}),
			]);
		});

		it('should allow prototype mutation when `insecureMode` is true', async () => {
			const runner = createRunnerWithOpts({
				insecureMode: true,
			});

			const outcome = await executeForAllItems({
				code: `
					const obj = {};

					Object.prototype.maliciousProperty = 'compromised';

					return [{ json: {
						prototypeMutated: obj.maliciousProperty === 'compromised'
					}}];
				`,
				inputItems: [{ a: 1 }],
				runner,
			});

			expect(outcome.result).toEqual([wrapIntoJson({ prototypeMutated: true })]);

			// @ts-expect-error Non-existing property
			delete Object.prototype.maliciousProperty;
		});
	});

	describe('Error.prepareStackTrace RCE prevention', () => {
		test.each([['runOnceForAllItems'], ['runOnceForEachItem']] as const)(
			'should block Error.prepareStackTrace access in %s mode',
			async (mode) => {
				const execute = mode === 'runOnceForAllItems' ? executeForAllItems : executeForEachItem;
				const outcome = await execute({
					code:
						mode === 'runOnceForAllItems'
							? 'return [{ json: { result: Error.prepareStackTrace } }]'
							: 'return { json: { result: Error.prepareStackTrace } }',
					inputItems: [{ a: 1 }],
				});
				const result = outcome.result as Array<{ json: IDataObject }>;
				expect(result[0].json.result).toBeUndefined();
			},
		);

		test.each([['runOnceForAllItems'], ['runOnceForEachItem']] as const)(
			'should block Error.captureStackTrace access in %s mode',
			async (mode) => {
				const execute = mode === 'runOnceForAllItems' ? executeForAllItems : executeForEachItem;
				const outcome = await execute({
					code:
						mode === 'runOnceForAllItems'
							? 'return [{ json: { result: Error.captureStackTrace } }]'
							: 'return { json: { result: Error.captureStackTrace } }',
					inputItems: [{ a: 1 }],
				});
				const result = outcome.result as Array<{ json: IDataObject }>;
				expect(result[0].json.result).toBeUndefined();
			},
		);

		test.each([['runOnceForAllItems'], ['runOnceForEachItem']] as const)(
			'should prevent Object.defineProperty from setting Error.prepareStackTrace in %s mode',
			async (mode) => {
				const execute = mode === 'runOnceForAllItems' ? executeForAllItems : executeForEachItem;
				// First try to define prepareStackTrace, then check if it's still undefined
				const outcome = await execute({
					code:
						mode === 'runOnceForAllItems'
							? `
								Object.defineProperty(Error, 'prepareStackTrace', { value: () => 'pwned' });
								return [{ json: { result: Error.prepareStackTrace } }];
							`
							: `
								Object.defineProperty(Error, 'prepareStackTrace', { value: () => 'pwned' });
								return { json: { result: Error.prepareStackTrace } };
							`,
					inputItems: [{ a: 1 }],
				});
				// prepareStackTrace should still be undefined because defineProperty is neutered
				const result = outcome.result as Array<{ json: IDataObject }>;
				expect(result[0].json.result).toBeUndefined();
			},
		);

		test('should prevent full RCE exploit chain via prepareStackTrace', async () => {
			// This is the actual exploit payload - should NOT execute system commands
			// Even though the code runs without throwing, the exploit should not work
			// because Object.defineProperty is neutered and prepareStackTrace remains undefined
			const outcome = await executeForAllItems({
				code: `
					Object.defineProperty(Error, 'prepareStackTrace', {
						value: (e, stack) => {
							const g = stack[0].getThis();
							return g.global.process.getBuiltinModule('child_process').execSync('echo pwned').toString();
						}
					});
					const result = new Error().stack;
					// Check if the result contains 'pwned' - if so, exploit succeeded
					const exploited = typeof result === 'string' && result.includes('pwned');
					return [{ json: { exploited, result: typeof result } }];
				`,
				inputItems: [{ a: 1 }],
			});
			// The exploit should fail - prepareStackTrace wasn't actually set
			// so .stack returns a normal stack trace string, not 'pwned'
			const result = outcome.result as Array<{ json: IDataObject }>;
			expect(result[0].json.exploited).toBe(false);
			expect(result[0].json.result).toBe('string'); // Normal stack trace
		});
	});

	describe('Object.defineProperty security', () => {
		test.each([['runOnceForAllItems'], ['runOnceForEachItem']] as const)(
			'should neuter Object.defineProperty in %s mode',
			async (mode) => {
				const execute = mode === 'runOnceForAllItems' ? executeForAllItems : executeForEachItem;
				const outcome = await execute({
					code:
						mode === 'runOnceForAllItems'
							? `
								const obj = {};
								Object.defineProperty(obj, 'test', { value: 123 });
								return [{ json: { hasProperty: 'test' in obj, value: obj.test } }];
							`
							: `
								const obj = {};
								Object.defineProperty(obj, 'test', { value: 123 });
								return { json: { hasProperty: 'test' in obj, value: obj.test } };
							`,
					inputItems: [{ a: 1 }],
				});
				// defineProperty is neutered, property won't be defined
				const result = outcome.result as Array<{ json: IDataObject }>;
				expect(result[0].json.hasProperty).toBe(false);
				expect(result[0].json.value).toBeUndefined();
			},
		);

		test.each([['runOnceForAllItems'], ['runOnceForEachItem']] as const)(
			'should neuter Object.defineProperties in %s mode',
			async (mode) => {
				const execute = mode === 'runOnceForAllItems' ? executeForAllItems : executeForEachItem;
				const outcome = await execute({
					code:
						mode === 'runOnceForAllItems'
							? `
								const obj = {};
								Object.defineProperties(obj, { a: { value: 1 }, b: { value: 2 } });
								return [{ json: { hasA: 'a' in obj, hasB: 'b' in obj } }];
							`
							: `
								const obj = {};
								Object.defineProperties(obj, { a: { value: 1 }, b: { value: 2 } });
								return { json: { hasA: 'a' in obj, hasB: 'b' in obj } };
							`,
					inputItems: [{ a: 1 }],
				});
				const result = outcome.result as Array<{ json: IDataObject }>;
				expect(result[0].json.hasA).toBe(false);
				expect(result[0].json.hasB).toBe(false);
			},
		);
	});

	describe('stack trace', () => {
		it('should extract correct line number from user-defined function stack trace', async () => {
			const runner = createRunnerWithOpts({});
			const taskId = '1';
			const task = newTaskState(taskId);
			const taskSettings: JSExecSettings = {
				code: 'function my_function() {\n  null.map();\n}\nmy_function();\nreturn []',
				nodeMode: 'runOnceForAllItems',
				continueOnFail: false,
				workflowMode: 'manual',
			};
			runner.runningTasks.set(taskId, task);

			const sendSpy = vi.spyOn(runner.ws, 'send').mockImplementation(() => {});
			vi.spyOn(runner, 'sendOffers').mockImplementation(() => {});
			vi.spyOn(runner, 'requestData').mockResolvedValue(
				newDataRequestResponse([wrapIntoJson({ a: 1 })]),
			);

			await runner.receivedSettings(taskId, taskSettings);

			expect(sendSpy).toHaveBeenCalled();
			const calledWith = sendSpy.mock.calls[0][0] as string;
			expect(typeof calledWith).toBe('string');
			const calledObject = JSON.parse(calledWith);
			expect(calledObject).toEqual({
				type: 'runner:taskerror',
				taskId,
				error: {
					stack: expect.any(String),
					message: expect.stringContaining('Cannot read properties of null'),
					description: 'TypeError',
					lineNumber: 2, // from user-defined function
				},
			});
		});
	});

	describe('expressions', () => {
		beforeEach(() => {
			// $item marks all nodes as needed, which makes the runner request node types
			vi.spyOn(defaultTaskRunner, 'requestNodeTypes').mockResolvedValue([]);
		});

		it('should throw for $evaluateExpression', async () => {
			await expect(
				executeForAllItems({
					code: "return { val: $evaluateExpression('{{ 1 + 1 }}') }",
					inputItems: [],
				}),
			).rejects.toThrow('The function "$evaluateExpression" is not available in this context');
		});

		it('should throw for $evaluateExpression on $item()', async () => {
			await expect(
				executeForAllItems({
					code: "return { val: $item(0).$item(0).$evaluateExpression('{{ 1 + 1 }}') }",
					inputItems: [{ a: 1 }],
				}),
			).rejects.toThrow('The function "$evaluateExpression" is not available in this context');
		});

		it('should evaluate a node parameter that holds an expression', async () => {
			class FixedResultTournament extends Tournament {
				override execute() {
					return 'result of another evaluator';
				}
			}
			// Replaces the evaluator that `defaultTaskRunner` registered.
			Expression.registerLegacyEvaluator(FixedResultTournament);
			const runner = createRunnerWithOpts();
			const taskData = newDataRequestResponse([wrapIntoJson({ a: 1 })]);
			taskData.node.parameters.sum = '={{ (() => 1 + 1)() }}';

			const outcome = await execTaskWithParams({
				task: newTaskParamsWithSettings({
					code: 'return { val: $parameter.sum }',
					nodeMode: 'runOnceForAllItems',
				}),
				taskData,
				runner,
			});

			expect(outcome.result).toEqual({ val: 2 });
		});
	});

	describe('runCode mode', () => {
		const executeRunCode = async ({
			code,
			additionalProperties = {},
			runner = defaultTaskRunner,
		}: {
			code: string;
			additionalProperties?: Record<string, unknown>;
			runner?: JsTaskRunner;
		}) => {
			const task = newTaskParamsWithSettings({
				code,
				nodeMode: 'runCode',
				additionalProperties,
			});

			// runCode mode doesn't fetch data, so we can pass empty response
			vi.spyOn(runner, 'requestData').mockResolvedValue(newDataRequestResponse([]));

			return await runner.executeTask(task, new AbortController().signal);
		};

		describe('basic execution', () => {
			it('should execute simple code and return result', async () => {
				const outcome = await executeRunCode({
					code: 'return 1 + 1',
				});

				expect(outcome.result).toBe(2);
			});

			it('should execute code returning an object', async () => {
				const outcome = await executeRunCode({
					code: 'return { result: "success", value: 42 }',
				});

				expect(outcome.result).toEqual({ result: 'success', value: 42 });
			});

			it('should execute code returning an array', async () => {
				const outcome = await executeRunCode({
					code: 'return [1, 2, 3, 4, 5]',
				});

				expect(outcome.result).toEqual([1, 2, 3, 4, 5]);
			});

			it('should execute code returning a string', async () => {
				const outcome = await executeRunCode({
					code: 'return "hello world"',
				});

				expect(outcome.result).toBe('hello world');
			});

			it('should execute code returning null', async () => {
				const outcome = await executeRunCode({
					code: 'return null',
				});

				expect(outcome.result).toBeNull();
			});

			it('should execute code returning undefined', async () => {
				const outcome = await executeRunCode({
					code: 'return undefined',
				});

				expect(outcome.result).toBeUndefined();
			});

			it('should execute async code', async () => {
				const outcome = await executeRunCode({
					code: `
						const result = await Promise.resolve(42);
						return result * 2;
					`,
				});

				expect(outcome.result).toBe(84);
			});
		});

		describe('additional properties', () => {
			it('should have access to additional properties', async () => {
				const outcome = await executeRunCode({
					code: 'return items.length',
					additionalProperties: {
						items: [{ a: 1 }, { b: 2 }, { c: 3 }],
					},
				});

				expect(outcome.result).toBe(3);
			});

			it('should be able to manipulate additional properties', async () => {
				const outcome = await executeRunCode({
					code: 'return items.map(item => item.value * 2)',
					additionalProperties: {
						items: [{ value: 1 }, { value: 2 }, { value: 3 }],
					},
				});

				expect(outcome.result).toEqual([2, 4, 6]);
			});

			it('should have access to multiple additional properties', async () => {
				const outcome = await executeRunCode({
					code: 'return items.filter(item => item.value > threshold)',
					additionalProperties: {
						items: [{ value: 1 }, { value: 5 }, { value: 10 }],
						threshold: 4,
					},
				});

				expect(outcome.result).toEqual([{ value: 5 }, { value: 10 }]);
			});

			it('should execute sort operation with items', async () => {
				const outcome = await executeRunCode({
					code: 'return items.sort((a, b) => { return a.json.value - b.json.value })',
					additionalProperties: {
						items: [{ json: { value: 3 } }, { json: { value: 1 } }, { json: { value: 2 } }],
					},
				});

				expect(outcome.result).toEqual([
					{ json: { value: 1 } },
					{ json: { value: 2 } },
					{ json: { value: 3 } },
				]);
			});
		});

		describe('available global variables', () => {
			test.each([
				['$input', 'return $input.all()'],
				['$execution', 'return $execution.id'],
				['$workflow', 'return $workflow.name'],
				['$vars', 'return $vars'],
				['$now', 'return $now'],
				['$today', 'return $today'],
				['helpers', 'return helpers'],
				['items', 'return items'],
				['Buffer', 'return Buffer.from("test").toString()'],
				['setTimeout', 'return setTimeout'],
				['setInterval', 'return setInterval'],
				['setImmediate', 'return setImmediate'],
				['clearTimeout', 'return clearTimeout'],
				['clearInterval', 'return clearInterval'],
				['clearImmediate', 'return clearImmediate'],
			])('%s should not be available', async (_name, code) => {
				await expect(executeRunCode({ code })).rejects.toThrow(/is not defined/);
			});
		});

		describe('console methods', () => {
			it('should allow console.log without making RPC calls', async () => {
				const rpcSpy = vi.spyOn(defaultTaskRunner, 'makeRpcCall');

				const outcome = await executeRunCode({
					code: `
						console.log('test message');
						return 'success';
					`,
				});

				expect(outcome.result).toBe('success');
				expect(rpcSpy).not.toHaveBeenCalled();
			});

			it('should allow other console methods', async () => {
				const outcome = await executeRunCode({
					code: `
						console.warn('warning');
						console.error('error');
						console.info('info');
						return 'success';
					`,
				});

				expect(outcome.result).toBe('success');
			});
		});

		describe('module access', () => {
			it('should not allow requiring modules', async () => {
				await expect(
					executeRunCode({
						code: 'return require("crypto")',
					}),
				).rejects.toThrow();
			});

			it('should not allow requiring built-in modules even with * allowed', async () => {
				const runner = createRunnerWithOpts({
					allowedBuiltInModules: '*',
				});

				await expect(
					executeRunCode({
						code: 'return require("crypto")',
						runner,
					}),
				).rejects.toThrow();
			});
		});

		describe('built-in JS features', () => {
			it('should not have access to Buffer', async () => {
				await expect(
					executeRunCode({
						code: 'return Buffer.from("test").toString("base64")',
					}),
				).rejects.toThrow();
			});

			it('should have access to standard JS objects', async () => {
				const outcome = await executeRunCode({
					code: `
						const date = new Date('2024-01-01');
						const map = new Map([['key', 'value']]);
						const set = new Set([1, 2, 3]);
						return {
							dateYear: date.getFullYear(),
							mapValue: map.get('key'),
							setSize: set.size,
						};
					`,
				});

				expect(outcome.result).toEqual({
					dateYear: 2024,
					mapValue: 'value',
					setSize: 3,
				});
			});

			it('should have access to Math functions', async () => {
				const outcome = await executeRunCode({
					code: 'return Math.sqrt(16) + Math.max(1, 2, 3)',
				});

				expect(outcome.result).toBe(7);
			});

			it('should have access to JSON methods', async () => {
				const outcome = await executeRunCode({
					code: `
						const obj = { name: 'test', value: 42 };
						const str = JSON.stringify(obj);
						const parsed = JSON.parse(str);
						return parsed;
					`,
				});

				expect(outcome.result).toEqual({ name: 'test', value: 42 });
			});
		});

		describe('error handling', () => {
			it('should throw ExecutionError for runtime errors', async () => {
				await expect(
					executeRunCode({
						code: 'throw new Error("test error")',
					}),
				).rejects.toThrow(ExecutionError);
			});

			it('should throw ExecutionError for undefined variable access', async () => {
				await expect(
					executeRunCode({
						code: 'return undefinedVariable',
					}),
				).rejects.toThrow(ExecutionError);
			});

			it('should throw ExecutionError for syntax errors', async () => {
				await expect(
					executeRunCode({
						code: 'return {invalid syntax}',
					}),
				).rejects.toThrow(ExecutionError);
			});

			it('should throw ExecutionError for null property access', async () => {
				await expect(
					executeRunCode({
						code: 'const obj = null; return obj.property',
					}),
				).rejects.toThrow(ExecutionError);
			});
		});

		describe('timeout handling', () => {
			it('should timeout long-running code', async () => {
				const runner = createRunnerWithOpts({}, { taskTimeout: 1 });

				await expect(
					executeRunCode({
						code: 'while(true) {}',
						runner,
					}),
				).rejects.toThrow();
			});
		});

		describe('return value structure', () => {
			it('should return result without staticData or customData', async () => {
				const outcome = await executeRunCode({
					code: 'return { test: "value" }',
				});

				expect(outcome).toEqual({
					result: { test: 'value' },
					customData: undefined,
					staticData: undefined,
				});
			});

			it('should handle complex nested objects', async () => {
				const outcome = await executeRunCode({
					code: `
						return {
							nested: {
								deeply: {
									value: [1, 2, { key: 'value' }]
								}
							},
							array: [{ a: 1 }, { b: 2 }]
						}
					`,
				});

				expect(outcome.result).toEqual({
					nested: {
						deeply: {
							value: [1, 2, { key: 'value' }],
						},
					},
					array: [{ a: 1 }, { b: 2 }],
				});
			});
		});

		describe('security features', () => {
			it('should prevent prototype pollution with Object.setPrototypeOf', async () => {
				const outcome = await executeRunCode({
					code: `
						const obj = {};
						Object.setPrototypeOf(obj, { malicious: 'value' });
						return obj.malicious === undefined;
					`,
				});

				expect(outcome.result).toBe(true);
			});

			it('should prevent prototype pollution with Reflect.setPrototypeOf', async () => {
				const outcome = await executeRunCode({
					code: `
						const obj = {};
						Reflect.setPrototypeOf(obj, { malicious: 'value' });
						return obj.malicious === undefined;
					`,
				});

				expect(outcome.result).toBe(true);
			});

			it('should neuter Object.defineProperty', async () => {
				const outcome = await executeRunCode({
					code: `
						const obj = {};
						Object.defineProperty(obj, 'test', { value: 123 });
						return 'test' in obj;
					`,
				});

				expect(outcome.result).toBe(false);
			});
		});

		describe('real-world use cases', () => {
			it('should execute array sorting with custom comparator', async () => {
				const items = [
					{ json: { name: 'Charlie', age: 30 } },
					{ json: { name: 'Alice', age: 25 } },
					{ json: { name: 'Bob', age: 35 } },
				];

				const outcome = await executeRunCode({
					code: 'return items.sort((a, b) => a.json.age - b.json.age)',
					additionalProperties: { items },
				});

				expect(outcome.result).toEqual([
					{ json: { name: 'Alice', age: 25 } },
					{ json: { name: 'Charlie', age: 30 } },
					{ json: { name: 'Bob', age: 35 } },
				]);
			});

			it('should execute array filtering with complex logic', async () => {
				const items = [
					{ json: { status: 'active', score: 85 } },
					{ json: { status: 'inactive', score: 92 } },
					{ json: { status: 'active', score: 78 } },
					{ json: { status: 'active', score: 95 } },
				];

				const outcome = await executeRunCode({
					code: `
						return items.filter(item =>
							item.json.status === 'active' && item.json.score >= 80
						)
					`,
					additionalProperties: { items },
				});

				expect(outcome.result).toEqual([
					{ json: { status: 'active', score: 85 } },
					{ json: { status: 'active', score: 95 } },
				]);
			});

			it('should execute data transformation', async () => {
				const data = [
					{ id: 1, value: 10 },
					{ id: 2, value: 20 },
					{ id: 3, value: 30 },
				];

				const outcome = await executeRunCode({
					code: `
						return data.reduce((acc, item) => {
							acc[item.id] = item.value * 2;
							return acc;
						}, {})
					`,
					additionalProperties: { data },
				});

				expect(outcome.result).toEqual({
					1: 20,
					2: 40,
					3: 60,
				});
			});

			it('should handle string manipulation', async () => {
				const outcome = await executeRunCode({
					code: `
						return text
							.split(' ')
							.map(word => word.charAt(0).toUpperCase() + word.slice(1))
							.join(' ')
					`,
					additionalProperties: { text: 'hello world from n8n' },
				});

				expect(outcome.result).toBe('Hello World From N8n');
			});
		});
	});
});

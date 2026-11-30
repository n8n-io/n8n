import {
	NodeConnectionTypes,
	type INodeType,
	type NodeConnectionType,
	type INodeIssues,
	type INode,
	type INodeParameters,
	type INodeProperties,
	type INodeTypeDescription,
	type NodeParameterValueType,
} from '../src/interfaces';
import {
	getNodeParameters,
	isSubNodeType,
	getParameterIssues,
	isTriggerNode,
	isExecutable,
	displayParameter,
	makeDescription,
	getUpdatedToolDescription,
	getToolDescriptionForNode,
	isDefaultNodeName,
	makeNodeName,
	isTool,
	getNodeWebhookPath,
	findDisplayedProperty,
} from '../src/node-helpers';
import type { Workflow } from '../src/workflow';
import { mock } from 'vitest-mock-extended';

describe('NodeHelpers', () => {
	describe('getNodeParameters', () => {
		const tests: Array<{
			description: string;
			input: {
				nodePropertiesArray: INodeProperties[];
				nodeValues: INodeParameters | null;
			};
			output: {
				noneDisplayedFalse: {
					defaultsFalse: INodeParameters;
					defaultsTrue: INodeParameters;
				};
				noneDisplayedTrue: {
					defaultsFalse: INodeParameters;
					defaultsTrue: INodeParameters;
				};
			};
		}> = [
			{
				description: 'simple values.',
				input: {
					nodePropertiesArray: [
						{
							name: 'string1',
							displayName: 'String 1',
							type: 'string',
							default: '',
						},
						{
							name: 'string2',
							displayName: 'String 2',
							type: 'string',
							default: 'default string 2',
						},
						{
							name: 'string3',
							displayName: 'String 3',
							type: 'string',
							default: 'default string 3',
						},
						{
							name: 'number1',
							displayName: 'Number 1',
							type: 'number',
							default: 10,
						},
						{
							name: 'number2',
							displayName: 'Number 2',
							type: 'number',
							default: 10,
						},
						{
							name: 'number3',
							displayName: 'Number 3',
							type: 'number',
							default: 10,
						},
						{
							name: 'boolean1',
							displayName: 'Boolean 1',
							type: 'boolean',
							default: false,
						},
						{
							name: 'boolean2',
							displayName: 'Boolean 2',
							type: 'boolean',
							default: false,
						},
						{
							name: 'boolean3',
							displayName: 'Boolean 3',
							type: 'boolean',
							default: true,
						},
						{
							name: 'boolean4',
							displayName: 'Boolean 4',
							type: 'boolean',
							default: true,
						},
						{
							name: 'boolean5',
							displayName: 'Boolean 5',
							type: 'boolean',
							default: false,
						},
						{
							name: 'boolean6',
							displayName: 'Boolean 6',
							type: 'boolean',
							default: true,
						},
					],
					nodeValues: {
						boolean1: true,
						boolean3: false,
						boolean5: false,
						boolean6: true,
						string1: 'different',
						number1: 1,
						number3: 0,
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							boolean1: true,
							boolean3: false,
							string1: 'different',
							number1: 1,
							number3: 0,
						},
						defaultsTrue: {
							boolean1: true,
							boolean2: false,
							boolean3: false,
							boolean4: true,
							boolean5: false,
							boolean6: true,
							string1: 'different',
							string2: 'default string 2',
							string3: 'default string 3',
							number1: 1,
							number2: 10,
							number3: 0,
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							boolean1: true,
							boolean3: false,
							string1: 'different',
							number1: 1,
							number3: 0,
						},
						defaultsTrue: {
							boolean1: true,
							boolean2: false,
							boolean3: false,
							boolean4: true,
							boolean5: false,
							boolean6: true,
							string1: 'different',
							string2: 'default string 2',
							string3: 'default string 3',
							number1: 1,
							number2: 10,
							number3: 0,
						},
					},
				},
			},
			{
				description:
					'simple values with displayOptions "show" (match) which is boolean. All values set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'boolean1',
							displayName: 'boolean1',
							type: 'boolean',
							default: false,
						},
						{
							name: 'string1',
							displayName: 'string1',
							displayOptions: {
								show: {
									boolean1: [true],
								},
							},
							type: 'string',
							default: 'default string1',
						},
					],
					nodeValues: {
						boolean1: true,
						string1: 'own string1',
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							boolean1: true,
							string1: 'own string1',
						},
						defaultsTrue: {
							boolean1: true,
							string1: 'own string1',
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							boolean1: true,
							string1: 'own string1',
						},
						defaultsTrue: {
							boolean1: true,
							string1: 'own string1',
						},
					},
				},
			},
			{
				description:
					'simple values with displayOptions "hide" (match) which is boolean. All values set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'boolean1',
							displayName: 'boolean1',
							type: 'boolean',
							default: false,
						},
						{
							name: 'string1',
							displayName: 'string1',
							displayOptions: {
								hide: {
									boolean1: [true],
								},
							},
							type: 'string',
							default: 'default string1',
						},
					],
					nodeValues: {
						boolean1: true,
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							boolean1: true,
						},
						defaultsTrue: {
							boolean1: true,
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							boolean1: true,
						},
						defaultsTrue: {
							boolean1: true,
							string1: 'default string1',
						},
					},
				},
			},
			{
				description:
					'simple values with displayOptions "show" (match) which is boolean. One values set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'boolean1',
							displayName: 'boolean1',
							type: 'boolean',
							default: false,
						},
						{
							name: 'string1',
							displayName: 'string1',
							displayOptions: {
								show: {
									boolean1: [true],
								},
							},
							type: 'string',
							default: 'default string1',
						},
					],
					nodeValues: {
						boolean1: true,
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							boolean1: true,
						},
						defaultsTrue: {
							boolean1: true,
							string1: 'default string1',
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							boolean1: true,
						},
						defaultsTrue: {
							boolean1: true,
							string1: 'default string1',
						},
					},
				},
			},
			{
				description: 'simple values with displayOptions "show" (match). No values set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'mode',
							displayName: 'mode',
							type: 'string',
							default: 'mode1',
						},
						{
							name: 'string1',
							displayName: 'string1',
							displayOptions: {
								show: {
									mode: ['mode1'],
								},
							},
							type: 'string',
							default: 'default string1',
						},
					],
					nodeValues: {},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							mode: 'mode1',
							string1: 'default string1',
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {
							mode: 'mode1',
							string1: 'default string1',
						},
					},
				},
			},
			{
				description:
					'simple values with displayOptions "show" (match) on two which depend on each other of which is boolean. One value should be displayed. One values set (none-default).',
				input: {
					nodePropertiesArray: [
						{
							name: 'string1',
							displayName: 'string1',
							type: 'string',
							default: 'default string1',
						},
						{
							name: 'boolean1',
							displayName: 'boolean1',
							displayOptions: {
								show: {
									string1: ['default string1'],
								},
							},
							type: 'boolean',
							default: false,
						},
						{
							name: 'string2',
							displayName: 'string2',
							displayOptions: {
								show: {
									boolean1: [true],
								},
							},
							type: 'string',
							default: 'default string2',
						},
					],
					nodeValues: {
						boolean1: true,
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							boolean1: true,
						},
						defaultsTrue: {
							string1: 'default string1',
							boolean1: true,
							string2: 'default string2',
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							boolean1: true,
						},
						defaultsTrue: {
							string1: 'default string1',
							boolean1: true,
							string2: 'default string2',
						},
					},
				},
			},
			{
				description:
					'simple values with displayOptions "show" (match) on two which depend on each other of which is boolean. One value should be displayed. One values set. (default)',
				input: {
					nodePropertiesArray: [
						{
							name: 'string1',
							displayName: 'string1',
							type: 'string',
							default: 'default string1',
						},
						{
							name: 'boolean1',
							displayName: 'boolean1',
							displayOptions: {
								show: {
									string1: ['default string1'],
								},
							},
							type: 'boolean',
							default: false,
						},
						{
							name: 'string2',
							displayName: 'string2',
							displayOptions: {
								show: {
									boolean1: [true],
								},
							},
							type: 'string',
							default: 'default string2',
						},
					],
					nodeValues: {
						boolean1: false,
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							string1: 'default string1',
							boolean1: false,
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {
							string1: 'default string1',
							boolean1: false,
							string2: 'default string2',
						},
					},
				},
			},
			{
				description: 'simple values with displayOptions "show" (match). All values set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'mode',
							displayName: 'mode',
							type: 'string',
							default: 'mode1',
						},
						{
							name: 'string1',
							displayName: 'string1',
							displayOptions: {
								show: {
									mode: ['mode1'],
								},
							},
							type: 'string',
							default: 'default string1',
						},
					],
					nodeValues: {
						mode: 'mode1',
						string1: 'default string1',
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							mode: 'mode1',
							string1: 'default string1',
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {
							mode: 'mode1',
							string1: 'default string1',
						},
					},
				},
			},
			{
				description: 'simple values with displayOptions "show" (no-match). No values set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'mode',
							displayName: 'mode',
							type: 'string',
							default: 'mode1',
						},
						{
							name: 'string1',
							displayName: 'string1',
							displayOptions: {
								show: {
									mode: ['mode2'],
								},
							},
							type: 'string',
							default: 'default string1',
						},
					],
					nodeValues: {},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							mode: 'mode1',
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {
							mode: 'mode1',
							string1: 'default string1',
						},
					},
				},
			},
			{
				description: 'simple values with displayOptions "show" (no-match). All values set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'mode',
							displayName: 'mode',
							type: 'string',
							default: 'mode1',
						},
						{
							name: 'string1',
							displayName: 'string1',
							displayOptions: {
								show: {
									mode: ['mode2'],
								},
							},
							type: 'string',
							default: 'default string1',
						},
					],
					nodeValues: {
						mode: 'mode1',
						string1: 'default string1',
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							mode: 'mode1',
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {
							mode: 'mode1',
							string1: 'default string1',
						},
					},
				},
			},
			{
				description: 'complex type "fixedCollection" with "multipleValues: true". One value set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'values',
							displayName: 'Values',
							type: 'fixedCollection',
							typeOptions: {
								multipleValues: true,
							},
							default: {},
							options: [
								{
									name: 'boolean',
									displayName: 'Boolean',
									values: [
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											default: 'default string1',
										},
										{
											name: 'boolean1',
											displayName: 'boolean1',
											type: 'boolean',
											default: false,
										},
									],
								},
								{
									name: 'number',
									displayName: 'Number',
									values: [
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											default: 'default string1',
										},
										{
											displayName: 'number1',
											name: 'number1',
											type: 'number',
											default: 0,
										},
									],
								},
							],
						},
					],
					nodeValues: {
						values: {
							number: [
								{
									number1: 1,
								},
							],
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values: {
								number: [
									{
										number1: 1,
									},
								],
							},
						},
						defaultsTrue: {
							values: {
								number: [
									{
										string1: 'default string1',
										number1: 1,
									},
								],
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: {
								number: [
									{
										number1: 1,
									},
								],
							},
						},
						defaultsTrue: {
							values: {
								number: [
									{
										string1: 'default string1',
										number1: 1,
									},
								],
							},
						},
					},
				},
			},
			{
				description: 'complex type "fixedCollection" with "multipleValues: false". One value set.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'Values',
							name: 'values',
							type: 'fixedCollection',
							default: {},
							options: [
								{
									name: 'boolean',
									displayName: 'Boolean',
									values: [
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											default: 'default string1',
										},
										{
											name: 'boolean1',
											displayName: 'boolean1',
											type: 'boolean',
											default: false,
										},
									],
								},
								{
									name: 'number',
									displayName: 'Number',
									values: [
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											default: 'default string1',
										},
										{
											displayName: 'number1',
											name: 'number1',
											type: 'number',
											default: 0,
										},
									],
								},
								{
									name: 'singleString',
									displayName: 'Single String',
									values: [
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											default: 'default singleString1',
										},
									],
								},
							],
						},
					],
					nodeValues: {
						values: {
							number: {
								number1: 1,
							},
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values: {
								number: {
									number1: 1,
								},
							},
						},
						defaultsTrue: {
							values: {
								number: {
									string1: 'default string1',
									number1: 1,
								},
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: {
								number: {
									number1: 1,
								},
							},
						},
						defaultsTrue: {
							values: {
								number: {
									string1: 'default string1',
									number1: 1,
								},
							},
						},
					},
				},
			},
			{
				description:
					'complex type "fixedCollection" with "multipleValues: false". Two values set one single one.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'Values',
							name: 'values',
							type: 'fixedCollection',
							default: {},
							options: [
								{
									name: 'boolean',
									displayName: 'Boolean',
									values: [
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											default: 'default string1',
										},
										{
											name: 'boolean1',
											displayName: 'boolean1',
											type: 'boolean',
											default: false,
										},
									],
								},
								{
									name: 'number',
									displayName: 'Number',
									values: [
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											default: 'default string1',
										},
										{
											displayName: 'number1',
											name: 'number1',
											type: 'number',
											default: 0,
										},
									],
								},
								{
									name: 'singleString',
									displayName: 'Single String',
									values: [
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											default: 'default singleString1',
										},
									],
								},
							],
						},
					],
					nodeValues: {
						values: {
							number: {
								number1: 1,
							},
							singleString: {
								string1: 'value1',
							},
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values: {
								number: {
									number1: 1,
								},
								singleString: {
									string1: 'value1',
								},
							},
						},
						defaultsTrue: {
							values: {
								number: {
									string1: 'default string1',
									number1: 1,
								},
								singleString: {
									string1: 'value1',
								},
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: {
								number: {
									number1: 1,
								},
								singleString: {
									string1: 'value1',
								},
							},
						},
						defaultsTrue: {
							values: {
								number: {
									string1: 'default string1',
									number1: 1,
								},
								singleString: {
									string1: 'value1',
								},
							},
						},
					},
				},
			},
			{
				description:
					'complex type "fixedCollection" with "multipleValues: true" and complex type "collection"  with "multipleValues: true". One value set each.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'Values',
							name: 'values',
							type: 'fixedCollection',
							typeOptions: {
								multipleValues: true,
							},
							description: 'The value to set.',
							default: {},
							options: [
								{
									name: 'boolean',
									displayName: 'Boolean',
									values: [
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											default: 'default string1',
										},
										{
											name: 'boolean1',
											displayName: 'boolean1',
											type: 'boolean',
											default: false,
										},
									],
								},
								{
									name: 'number',
									displayName: 'Number',
									values: [
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											default: 'default string1',
										},
										{
											name: 'number1',
											displayName: 'number1',
											type: 'number',
											default: 0,
										},
										{
											name: 'collection1',
											displayName: 'collection1',
											type: 'collection',
											typeOptions: {
												multipleValues: true,
											},
											default: {},
											options: [
												{
													name: 'string1',
													displayName: 'string1',
													type: 'string',
													default: 'default string1',
												},
												{
													name: 'string2',
													displayName: 'string2',
													type: 'string',
													default: 'default string2',
												},
											],
										},
									],
								},
							],
						},
					],
					nodeValues: {
						values: {
							number: [
								{
									number1: 1,
									collection1: [
										{
											string1: 'value1',
										},
									],
								},
							],
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values: {
								number: [
									{
										number1: 1,
										collection1: [
											{
												string1: 'value1',
											},
										],
									},
								],
							},
						},
						defaultsTrue: {
							values: {
								number: [
									{
										string1: 'default string1',
										number1: 1,
										collection1: [
											{
												string1: 'value1',
											},
										],
									},
								],
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: {
								number: [
									{
										number1: 1,
										collection1: [
											{
												string1: 'value1',
											},
										],
									},
								],
							},
						},
						defaultsTrue: {
							values: {
								number: [
									{
										string1: 'default string1',
										number1: 1,
										collection1: [
											{
												string1: 'value1',
											},
										],
									},
								],
							},
						},
					},
				},
			},
			{
				description:
					'complex type "fixedCollection" with "multipleValues: false" and with displayOptions "show" (match) on option. One value set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'values',
							displayName: 'Values',
							type: 'fixedCollection',
							default: {},
							options: [
								{
									name: 'number',
									displayName: 'Number',
									values: [
										{
											name: 'mode',
											displayName: 'mode',
											type: 'string',
											default: 'mode1',
										},
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											displayOptions: {
												show: {
													mode: ['mode1'],
												},
											},
											default: 'default string1',
										},
										{
											name: 'number1',
											displayName: 'number1',
											type: 'number',
											default: 0,
										},
									],
								},
							],
						},
					],
					nodeValues: {
						values: {
							number: {
								number1: 1,
							},
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values: {
								number: {
									number1: 1,
								},
							},
						},
						defaultsTrue: {
							values: {
								number: {
									mode: 'mode1',
									string1: 'default string1',
									number1: 1,
								},
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: {
								number: {
									number1: 1,
								},
							},
						},
						defaultsTrue: {
							values: {
								number: {
									mode: 'mode1',
									string1: 'default string1',
									number1: 1,
								},
							},
						},
					},
				},
			},
			{
				description:
					'complex type "fixedCollection" with "multipleValues: false" and with displayOptions "show" (match) on option which references root-value. One value set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'mode',
							displayName: 'mode',
							type: 'string',
							default: 'mode1',
						},
						{
							name: 'values',
							displayName: 'Values',
							type: 'fixedCollection',
							default: {},
							options: [
								{
									name: 'number',
									displayName: 'Number',
									values: [
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											displayOptions: {
												show: {
													'/mode': ['mode1'],
												},
											},
											default: 'default string1',
										},
										{
											name: 'number1',
											displayName: 'number1',
											type: 'number',
											default: 0,
										},
									],
								},
							],
						},
					],
					nodeValues: {
						values: {
							number: {
								string1: 'own string1',
							},
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values: {
								number: {
									string1: 'own string1',
								},
							},
						},
						defaultsTrue: {
							mode: 'mode1',
							values: {
								number: {
									string1: 'own string1',
									number1: 0,
								},
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: {
								number: {
									string1: 'own string1',
								},
							},
						},
						defaultsTrue: {
							mode: 'mode1',
							values: {
								number: {
									string1: 'own string1',
									number1: 0,
								},
							},
						},
					},
				},
			},
			{
				description:
					'complex type "fixedCollection" with "multipleValues: false" and with displayOptions "show" (no-match) on option which references root-value. One value set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'mode',
							displayName: 'mode',
							type: 'string',
							default: 'mode1',
						},
						{
							name: 'values',
							displayName: 'Values',
							type: 'fixedCollection',
							default: {},
							options: [
								{
									name: 'number',
									displayName: 'Number',
									values: [
										{
											name: 'string1',
											displayName: 'string1',
											type: 'string',
											displayOptions: {
												show: {
													'/mode': ['mode2'],
												},
											},
											default: 'default string1',
										},
										{
											name: 'number1',
											displayName: 'number1',
											type: 'number',
											default: 0,
										},
									],
								},
							],
						},
					],
					nodeValues: {
						values: {
							number: {
								string1: 'own string1',
							},
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							mode: 'mode1',
							values: {
								number: {
									number1: 0,
								},
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: {
								number: {
									string1: 'own string1',
								},
							},
						},
						defaultsTrue: {
							mode: 'mode1',
							values: {
								number: {
									string1: 'own string1',
									number1: 0,
								},
							},
						},
					},
				},
			},
			// Remember it is correct that default strings get returned here even when returnDefaults
			// is set to false because if they would not, there would be no way to know which value
			// got added and which one not.
			{
				description:
					'complex type "collection" with "multipleValues: false" and with displayOptions "show" (match) on option which references root-value. One value set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'mode',
							displayName: 'mode',
							type: 'string',
							default: 'mode1',
						},
						{
							name: 'values',
							displayName: 'Values',
							type: 'collection',
							default: {},
							options: [
								{
									name: 'string1',
									displayName: 'string1',
									type: 'string',
									displayOptions: {
										show: {
											'/mode': ['mode1'],
										},
									},
									default: 'default string1',
								},
								{
									name: 'number1',
									displayName: 'number1',
									type: 'number',
									default: 0,
								},
							],
						},
					],
					nodeValues: {
						values: {
							string1: 'own string1',
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values: {
								string1: 'own string1',
							},
						},
						defaultsTrue: {
							mode: 'mode1',
							values: {
								string1: 'own string1',
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: {
								string1: 'own string1',
							},
						},
						defaultsTrue: {
							mode: 'mode1',
							values: {
								string1: 'own string1',
							},
						},
					},
				},
			},
			// Remember it is correct that default strings get returned here even when returnDefaults
			// is set to false because if they would not, there would be no way to know which value
			// got added and which one not.
			{
				description:
					'complex type "collection" with "multipleValues: false" and with displayOptions "show" (no-match) on option which references root-value. One value set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'mode',
							displayName: 'mode',
							type: 'string',
							default: 'mode1',
						},
						{
							name: 'values',
							displayName: 'Values',
							type: 'collection',
							default: {},
							options: [
								{
									name: 'string1',
									displayName: 'string1',
									type: 'string',
									displayOptions: {
										show: {
											'/mode': ['mode2'],
										},
									},
									default: 'default string1',
								},
								{
									name: 'number1',
									displayName: 'number1',
									type: 'number',
									default: 0,
								},
							],
						},
					],
					nodeValues: {
						values: {
							string1: 'own string1',
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							// TODO: Write some code which cleans up data like that
							values: {},
						},
						defaultsTrue: {
							mode: 'mode1',
							values: {},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: {
								string1: 'own string1',
							},
						},
						defaultsTrue: {
							mode: 'mode1',
							values: {
								string1: 'own string1',
							},
						},
					},
				},
			},
			// Remember it is correct that default strings get returned here even when returnDefaults
			// is set to false because if they would not, there would be no way to know which value
			// got added and which one not.
			{
				description:
					'complex type "collection" with "multipleValues: true" and with displayOptions "show" (match) on option which references root-value. One value set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'mode',
							displayName: 'mode',
							type: 'string',
							default: 'mode1',
						},
						{
							name: 'values',
							displayName: 'Values',
							type: 'collection',
							typeOptions: {
								multipleValues: true,
							},
							default: {},
							options: [
								{
									name: 'string1',
									displayName: 'string1',
									type: 'string',
									displayOptions: {
										show: {
											'/mode': ['mode1'],
										},
									},
									default: 'default string1',
								},
								{
									name: 'number1',
									displayName: 'number1',
									type: 'number',
									default: 0,
								},
							],
						},
					],
					nodeValues: {
						values: [
							{
								string1: 'own string1',
							},
						],
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values: [
								{
									string1: 'own string1',
								},
							],
						},
						defaultsTrue: {
							mode: 'mode1',
							values: [
								{
									string1: 'own string1',
								},
							],
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: [
								{
									string1: 'own string1',
								},
							],
						},
						defaultsTrue: {
							mode: 'mode1',
							values: [
								{
									string1: 'own string1',
								},
							],
						},
					},
				},
			},

			// Remember it is correct that default strings get returned here even when returnDefaults
			// is set to false because if they would not, there would be no way to know which value
			// got added and which one not.
			{
				description:
					'complex type "collection" with "multipleValues: true" and with displayOptions "show" (no-match) on option which references root-value. One value set.',
				input: {
					nodePropertiesArray: [
						{
							name: 'mode',
							displayName: 'mode',
							type: 'string',
							default: 'mode1',
						},
						{
							name: 'values',
							displayName: 'Values',
							type: 'collection',
							typeOptions: {
								multipleValues: true,
							},
							default: {},
							options: [
								{
									name: 'string1',
									displayName: 'string1',
									type: 'string',
									displayOptions: {
										show: {
											'/mode': ['mode2'],
										},
									},
									default: 'default string1',
								},
								{
									name: 'number1',
									displayName: 'number1',
									type: 'number',
									default: 0,
								},
							],
						},
					],
					nodeValues: {
						values: [
							{
								string1: 'own string1',
								number1: 0,
							},
						],
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values: [
								{
									string1: 'own string1',
									number1: 0,
								},
							],
						},
						defaultsTrue: {
							mode: 'mode1',
							values: [
								{
									string1: 'own string1',
									number1: 0,
								},
							],
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: [
								{
									string1: 'own string1',
									number1: 0,
								},
							],
						},
						defaultsTrue: {
							mode: 'mode1',
							values: [
								{
									string1: 'own string1',
									number1: 0,
								},
							],
						},
					},
				},
			},
			{
				description:
					'complex type "fixedCollection" with "multipleValues: false" and with displayOptions "show" (no-match) on option. One value set also the not displayed one.',
				input: {
					nodePropertiesArray: [
						{
							name: 'values',
							displayName: 'Values',
							type: 'fixedCollection',
							default: {},
							options: [
								{
									name: 'number',
									displayName: 'Number',
									values: [
										{
											name: 'mode',
											displayName: 'mode',
											type: 'string',
											default: 'mode1',
										},
										{
											displayName: 'string1',
											name: 'string1',
											type: 'string',
											displayOptions: {
												show: {
													mode: ['mode1'],
												},
											},
											default: 'default string1',
										},
										{
											displayName: 'number1',
											name: 'number1',
											type: 'number',
											default: 0,
										},
									],
								},
							],
						},
					],
					nodeValues: {
						values: {
							number: {
								mode: 'mode2',
								string1: 'default string1',
								number1: 1,
							},
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values: {
								number: {
									mode: 'mode2',
									number1: 1,
								},
							},
						},
						defaultsTrue: {
							values: {
								number: {
									mode: 'mode2',
									number1: 1,
								},
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: {
								number: {
									mode: 'mode2',
									number1: 1,
								},
							},
						},
						defaultsTrue: {
							values: {
								number: {
									mode: 'mode2',
									string1: 'default string1',
									number1: 1,
								},
							},
						},
					},
				},
			},
			{
				description:
					'complex type "collection" with "multipleValues: true". One none-default value set.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'collection1',
							name: 'collection1',
							type: 'collection',
							typeOptions: {
								multipleValues: true,
							},
							default: {},
							options: [
								{
									displayName: 'string1',
									name: 'string1',
									type: 'string',
									default: 'default string1',
								},
								{
									displayName: 'string2',
									name: 'string2',
									type: 'string',
									default: 'default string2',
								},
							],
						},
					],
					nodeValues: {
						collection1: [
							{
								string1: 'value1',
							},
						],
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							collection1: [
								{
									string1: 'value1',
								},
							],
						},
						defaultsTrue: {
							collection1: [
								{
									string1: 'value1',
								},
							],
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							collection1: [
								{
									string1: 'value1',
								},
							],
						},
						defaultsTrue: {
							collection1: [
								{
									string1: 'value1',
								},
							],
						},
					},
				},
			},
			// Remember it is correct that default strings get returned here even when returnDefaults
			// is set to false because if they would not, there would be no way to know which value
			// got added and which one not.
			{
				description:
					'complex type "collection" with "multipleValues: true". One default value set.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'collection1',
							name: 'collection1',
							type: 'collection',
							typeOptions: {
								multipleValues: true,
							},
							default: {},
							options: [
								{
									displayName: 'string1',
									name: 'string1',
									type: 'string',
									default: 'default string1',
								},
								{
									displayName: 'string2',
									name: 'string2',
									type: 'string',
									default: 'default string2',
								},
							],
						},
					],
					nodeValues: {
						collection1: [
							{
								string1: 'default string1',
							},
						],
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							collection1: [
								{
									string1: 'default string1',
								},
							],
						},
						defaultsTrue: {
							collection1: [
								{
									string1: 'default string1',
								},
							],
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							collection1: [
								{
									string1: 'default string1',
								},
							],
						},
						defaultsTrue: {
							collection1: [
								{
									string1: 'default string1',
								},
							],
						},
					},
				},
			},
			{
				description:
					'complex type "collection" with "multipleValues: false". One none-default value set.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'collection1',
							name: 'collection1',
							type: 'collection',
							default: {},
							options: [
								{
									displayName: 'string1',
									name: 'string1',
									type: 'string',
									default: 'default string1',
								},
								{
									displayName: 'string2',
									name: 'string2',
									type: 'string',
									default: 'default string2',
								},
							],
						},
					],
					nodeValues: {
						collection1: {
							string1: 'own string1',
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							collection1: {
								string1: 'own string1',
							},
						},
						defaultsTrue: {
							collection1: {
								string1: 'own string1',
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							collection1: {
								string1: 'own string1',
							},
						},
						defaultsTrue: {
							collection1: {
								string1: 'own string1',
							},
						},
					},
				},
			},
			{
				description:
					'complex type "collection" with "multipleValues: false". One default value set.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'collection1',
							name: 'collection1',
							type: 'collection',
							default: {},
							options: [
								{
									displayName: 'string1',
									name: 'string1',
									type: 'string',
									default: 'default string1',
								},
								{
									displayName: 'string2',
									name: 'string2',
									type: 'string',
									default: 'default string2',
								},
							],
						},
					],
					nodeValues: {
						collection1: {
							string1: 'default string1',
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							collection1: {
								string1: 'default string1',
							},
						},
						defaultsTrue: {
							collection1: {
								string1: 'default string1',
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							collection1: {
								string1: 'default string1',
							},
						},
						defaultsTrue: {
							collection1: {
								string1: 'default string1',
							},
						},
					},
				},
			},
			{
				description:
					'complex type "collection" with "multipleValues: false". Only outer value set.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'collection1',
							name: 'collection1',
							type: 'collection',
							default: {},
							options: [
								{
									displayName: 'string1',
									name: 'string1',
									type: 'string',
									default: 'default string1',
								},
								{
									displayName: 'string2',
									name: 'string2',
									type: 'string',
									default: 'default string2',
								},
							],
						},
					],
					nodeValues: {
						collection1: {},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							collection1: {},
						},
						defaultsTrue: {
							collection1: {},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							collection1: {},
						},
						defaultsTrue: {
							collection1: {},
						},
					},
				},
			},
			{
				description: 'complex type "collection" with "multipleValues: false". No value set at all.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'collection1',
							name: 'collection1',
							type: 'collection',
							default: {},
							options: [
								{
									displayName: 'string1',
									name: 'string1',
									type: 'string',
									default: 'default string1',
								},
								{
									displayName: 'string2',
									name: 'string2',
									type: 'string',
									default: 'default string2',
								},
							],
						},
					],
					nodeValues: {},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							collection1: {},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {
							collection1: {},
						},
					},
				},
			},
			{
				description: 'complex type "collection" with "multipleValues: true". No value set at all.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'collection1',
							name: 'collection1',
							type: 'collection',
							typeOptions: {
								multipleValues: true,
							},
							default: [],
							options: [
								{
									displayName: 'string1',
									name: 'string1',
									type: 'string',
									default: 'default string1',
								},
								{
									displayName: 'string2',
									name: 'string2',
									type: 'string',
									default: 'default string2',
								},
							],
						},
					],
					nodeValues: {},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							collection1: [],
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {
							collection1: [],
						},
					},
				},
			},
			{
				description:
					'two identically named properties of which only one gets displayed with different options. No value set at all.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'mainOption',
							name: 'mainOption',
							type: 'options',
							options: [
								{
									name: 'option1',
									value: 'option1',
								},
								{
									name: 'option2',
									value: 'option2',
								},
							],
							default: 'option1',
						},
						{
							displayName: 'subOption',
							name: 'subOption',
							type: 'options',
							displayOptions: {
								show: {
									mainOption: ['option1'],
								},
							},
							options: [
								{
									name: 'option1a',
									value: 'option1a',
								},
								{
									name: 'option1b',
									value: 'option1b',
								},
							],
							default: 'option1a',
						},
						{
							displayName: 'subOption',
							name: 'subOption',
							type: 'options',
							displayOptions: {
								show: {
									mainOption: ['option2'],
								},
							},
							options: [
								{
									name: 'option2a',
									value: 'option2a',
								},
								{
									name: 'option2b',
									value: 'option2b',
								},
							],
							default: 'option2a',
						},
					],
					nodeValues: {},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							mainOption: 'option1',
							subOption: 'option1a',
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {
							mainOption: 'option1',
							subOption: 'option1a',
						},
					},
				},
			},
			{
				description:
					'One property which is dependency on two identically named properties of which only one gets displayed with different options. No value set at all.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'mainOption',
							name: 'mainOption',
							type: 'options',
							options: [
								{
									name: 'option1',
									value: 'option1',
								},
								{
									name: 'option2',
									value: 'option2',
								},
							],
							default: 'option1',
						},
						{
							displayName: 'subOption',
							name: 'subOption',
							type: 'options',
							displayOptions: {
								show: {
									mainOption: ['option1'],
								},
							},
							options: [
								{
									name: 'option1a',
									value: 'option1a',
								},
								{
									name: 'option1b',
									value: 'option1b',
								},
							],
							default: 'option1a',
						},
						{
							displayName: 'subOption',
							name: 'subOption',
							type: 'options',
							displayOptions: {
								show: {
									mainOption: ['option2'],
								},
							},
							options: [
								{
									name: 'option2a',
									value: 'option2a',
								},
								{
									name: 'option2b',
									value: 'option2b',
								},
							],
							default: 'option2a',
						},
						{
							displayName: 'dependentParameter',
							name: 'dependentParameter',
							type: 'string',
							default: 'value1',
							required: true,
							displayOptions: {
								show: {
									mainOption: ['option1'],
									subOption: ['option1a'],
								},
							},
						},
						{
							displayName: 'dependentParameter',
							name: 'dependentParameter',
							type: 'string',
							default: 'value2',
							required: true,
							displayOptions: {
								show: {
									mainOption: ['option2'],
									subOption: ['option2a'],
								},
							},
						},
					],
					nodeValues: {},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							mainOption: 'option1',
							subOption: 'option1a',
							dependentParameter: 'value1',
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {
							mainOption: 'option1',
							subOption: 'option1a',
							dependentParameter: 'value1',
						},
					},
				},
			},
			{
				description:
					'One property which is dependency on two identically named properties of which only one gets displayed with different options. No value set at all. Order reversed',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'dependentParameter',
							name: 'dependentParameter',
							type: 'string',
							default: 'value2',
							required: true,
							displayOptions: {
								show: {
									mainOption: ['option2'],
									subOption: ['option2a'],
								},
							},
						},
						{
							displayName: 'subOption',
							name: 'subOption',
							type: 'options',
							displayOptions: {
								show: {
									mainOption: ['option2'],
								},
							},
							options: [
								{
									name: 'option2a',
									value: 'option2a',
								},
								{
									name: 'option2b',
									value: 'option2b',
								},
							],
							default: 'option2a',
						},
						{
							displayName: 'subOption',
							name: 'subOption',
							type: 'options',
							displayOptions: {
								show: {
									mainOption: ['option1'],
								},
							},
							options: [
								{
									name: 'option1a',
									value: 'option1a',
								},
								{
									name: 'option1b',
									value: 'option1b',
								},
							],
							default: 'option1a',
						},
						{
							displayName: 'dependentParameter',
							name: 'dependentParameter',
							type: 'string',
							default: 'value1',
							required: true,
							displayOptions: {
								show: {
									mainOption: ['option1'],
									subOption: ['option1a'],
								},
							},
						},
						{
							displayName: 'mainOption',
							name: 'mainOption',
							type: 'options',
							options: [
								{
									name: 'option1',
									value: 'option1',
								},
								{
									name: 'option2',
									value: 'option2',
								},
							],
							default: 'option1',
						},
					],
					nodeValues: {},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							mainOption: 'option1',
							subOption: 'option1a',
							dependentParameter: 'value1',
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {
							mainOption: 'option1',
							subOption: 'option1a',
							dependentParameter: 'value1',
						},
					},
				},
			},
			{
				description:
					'One property which is dependency on two identically named properties of which only one gets displayed with different options. No value set at all.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'mainOption',
							name: 'mainOption',
							type: 'options',
							options: [
								{
									name: 'option1',
									value: 'option1',
								},
								{
									name: 'option2',
									value: 'option2',
								},
							],
							default: 'option1',
						},
						{
							displayName: 'subOption',
							name: 'subOption',
							type: 'options',
							displayOptions: {
								show: {
									mainOption: ['option1'],
								},
							},
							options: [
								{
									name: 'option1a',
									value: 'option1a',
								},
								{
									name: 'option1b',
									value: 'option1b',
								},
							],
							default: 'option1a',
						},
						{
							displayName: 'subOption',
							name: 'subOption',
							type: 'options',
							displayOptions: {
								show: {
									mainOption: ['option2'],
								},
							},
							options: [
								{
									name: 'option2a',
									value: 'option2a',
								},
								{
									name: 'option2b',
									value: 'option2b',
								},
							],
							default: 'option2a',
						},
						{
							displayName: 'dependentParameter',
							name: 'dependentParameter',
							type: 'string',
							default: 'value1',
							required: true,
							displayOptions: {
								show: {
									mainOption: ['option1'],
									subOption: ['option1a'],
								},
							},
						},
						{
							displayName: 'dependentParameter',
							name: 'dependentParameter',
							type: 'string',
							default: 'value2',
							required: true,
							displayOptions: {
								show: {
									mainOption: ['option2'],
									subOption: ['option2a'],
								},
							},
						},
					],
					nodeValues: {
						mainOption: 'option2',
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							mainOption: 'option2',
						},
						defaultsTrue: {
							mainOption: 'option2',
							subOption: 'option2a',
							dependentParameter: 'value2',
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							mainOption: 'option2',
						},
						defaultsTrue: {
							mainOption: 'option2',
							subOption: 'option2a',
							dependentParameter: 'value2',
						},
					},
				},
			},
			{
				description:
					'complex type "fixedCollection" with "multipleValues: true". Which contains complex type "fixedCollection" with "multipleValues: true". One value set.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'Values1',
							name: 'values1',
							type: 'fixedCollection',
							typeOptions: {
								multipleValues: true,
							},
							description: 'The value to set.',
							default: {},
							options: [
								{
									displayName: 'Options1',
									name: 'options1',
									values: [
										{
											displayName: 'Values2',
											name: 'values2',
											type: 'fixedCollection',
											typeOptions: {
												multipleValues: true,
											},
											description: 'The value to set.',
											default: {},
											options: [
												{
													displayName: 'Options2',
													name: 'options2',
													values: [
														{
															name: 'string1',
															displayName: 'string1',
															type: 'string',
															default: 'default string1',
														},
														{
															name: 'number1',
															displayName: 'number1',
															type: 'number',
															default: 0,
														},
													],
												},
											],
										},
									],
								},
							],
						},
					],
					nodeValues: {
						values1: {
							options1: [
								{
									values2: {
										options2: [
											{
												number1: 1,
											},
										],
									},
								},
							],
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values1: {
								options1: [
									{
										values2: {
											options2: [
												{
													number1: 1,
												},
											],
										},
									},
								],
							},
						},
						defaultsTrue: {
							values1: {
								options1: [
									{
										values2: {
											options2: [
												{
													string1: 'default string1',
													number1: 1,
												},
											],
										},
									},
								],
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values1: {
								options1: [
									{
										values2: {
											options2: [
												{
													number1: 1,
												},
											],
										},
									},
								],
							},
						},
						defaultsTrue: {
							values1: {
								options1: [
									{
										values2: {
											options2: [
												{
													string1: 'default string1',
													number1: 1,
												},
											],
										},
									},
								],
							},
						},
					},
				},
			},
			{
				description:
					'complex type "fixedCollection" with "multipleValues: true". Which contains parameters which get displayed on a parameter with a default expression with relative parameter references.',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'Values1',
							name: 'values1',
							type: 'fixedCollection',
							typeOptions: {
								multipleValues: true,
							},
							description: 'The value to set.',
							default: {},
							options: [
								{
									displayName: 'Options1',
									name: 'options1',
									values: [
										{
											displayName: 'Key',
											name: 'key',
											type: 'string',
											default: '',
										},
										{
											displayName: 'Type',
											name: 'type',
											type: 'hidden',
											default: '={{$parameter["&key"].split("|")[1]}}',
										},
										{
											displayName: 'Title Value',
											name: 'titleValue',
											displayOptions: {
												show: {
													type: ['title'],
												},
											},
											type: 'string',
											default: 'defaultTitle',
										},
										{
											displayName: 'Title Number',
											name: 'numberValue',
											displayOptions: {
												show: {
													type: ['number'],
												},
											},
											type: 'number',
											default: 1,
										},
									],
								},
							],
						},
					],
					nodeValues: {
						values1: {
							options1: [
								{
									key: 'asdf|title',
									titleValue: 'different',
								},
							],
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values1: {
								options1: [
									{
										key: 'asdf|title',
										titleValue: 'different',
									},
								],
							},
						},
						defaultsTrue: {
							values1: {
								options1: [
									{
										key: 'asdf|title',
										type: '={{$parameter["&key"].split("|")[1]}}',
										// This is not great that it displays this theoretically hidden parameter
										// but because we can not resolve the values for now
										numberValue: 1,
										titleValue: 'different',
									},
								],
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values1: {
								options1: [
									{
										key: 'asdf|title',
										titleValue: 'different',
									},
								],
							},
						},
						defaultsTrue: {
							values1: {
								options1: [
									{
										key: 'asdf|title',
										type: '={{$parameter["&key"].split("|")[1]}}',
										titleValue: 'different',
										numberValue: 1,
									},
								],
							},
						},
					},
				},
			},
			{
				description:
					'complex type "fixedCollection" with "multipleValues: true". Which contains parameter of type "multiOptions" and has so an array default value',
				input: {
					nodePropertiesArray: [
						{
							name: 'values',
							displayName: 'Values',
							type: 'fixedCollection',
							typeOptions: {
								multipleValues: true,
							},
							default: {},
							options: [
								{
									name: 'propertyValues',
									displayName: 'Property',
									values: [
										{
											displayName: 'Options',
											name: 'multiSelectValue',
											type: 'multiOptions',
											options: [
												{
													name: 'Value1',
													value: 'value1',
												},
												{
													name: 'Value2',
													value: 'value2',
												},
											],
											default: [],
										},
									],
								},
							],
						},
					],
					nodeValues: {
						values: {
							propertyValues: [
								{
									multiSelectValue: [],
								},
							],
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values: {
								propertyValues: [{}],
							},
						},
						defaultsTrue: {
							values: {
								propertyValues: [
									{
										multiSelectValue: [],
									},
								],
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: {
								propertyValues: [{}],
							},
						},
						defaultsTrue: {
							values: {
								propertyValues: [
									{
										multiSelectValue: [],
									},
								],
							},
						},
					},
				},
			},
			{
				description:
					'complex type "fixedCollection" with "multipleValues: true". Which contains parameter of type "string" with "multipleValues: true" and a custom default value',
				input: {
					nodePropertiesArray: [
						{
							name: 'values',
							displayName: 'Values',
							type: 'fixedCollection',
							typeOptions: {
								multipleValues: true,
							},
							default: {},
							options: [
								{
									name: 'propertyValues',
									displayName: 'Property',
									values: [
										{
											displayName: 'MultiString',
											name: 'multiString',
											type: 'string',
											typeOptions: {
												multipleValues: true,
											},
											default: ['value1'],
										},
									],
								},
							],
						},
					],
					nodeValues: {
						values: {
							propertyValues: [
								{
									multiString: ['value1'],
								},
							],
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							values: {
								propertyValues: [{}],
							},
						},
						defaultsTrue: {
							values: {
								propertyValues: [
									{
										multiString: ['value1'],
									},
								],
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							values: {
								propertyValues: [{}],
							},
						},
						defaultsTrue: {
							values: {
								propertyValues: [
									{
										multiString: ['value1'],
									},
								],
							},
						},
					},
				},
			},
			{
				description:
					'complex type "collection" which contains a "fixedCollection" with "multipleValues: false" that has all values set to the default values (by having it as an empty object) in combination with another value',
				input: {
					nodePropertiesArray: [
						{
							name: 'mode',
							displayName: 'mode',
							type: 'string',
							default: 'mode1',
						},
						{
							displayName: 'Options',
							name: 'options',
							placeholder: 'Add Option',
							type: 'collection',
							default: {},
							options: [
								{
									displayName: 'Sort',
									name: 'sort',
									type: 'fixedCollection',
									typeOptions: {
										multipleValues: false,
									},
									default: {},
									placeholder: 'Add Sort',
									options: [
										{
											displayName: 'Sort',
											name: 'value',
											values: [
												{
													displayName: 'Descending',
													name: 'descending',
													type: 'boolean',
													default: true,
													description: 'Sort by descending order',
												},
												{
													displayName: 'Order By',
													name: 'ordering',
													type: 'options',
													default: 'date',
													options: [
														{
															name: 'Date',
															value: 'date',
														},
														{
															name: 'Name',
															value: 'name',
														},
													],
												},
											],
										},
									],
								},
							],
						},
					],
					nodeValues: {
						mode: 'changed',
						options: {
							sort: {
								value: {},
							},
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							mode: 'changed',
							options: {
								sort: {
									value: {},
								},
							},
						},
						defaultsTrue: {
							mode: 'changed',
							options: {
								sort: {
									value: {
										descending: true,
										ordering: 'date',
									},
								},
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							mode: 'changed',
							options: {
								sort: {
									value: {},
								},
							},
						},
						defaultsTrue: {
							mode: 'changed',
							options: {
								sort: {
									value: {
										descending: true,
										ordering: 'date',
									},
								},
							},
						},
					},
				},
			},
			{
				description:
					'complex type "collection" which contains a "fixedCollection" with "multipleValues: false" that has all values set to the default values (by having it as an empty object)',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'Options',
							name: 'options',
							placeholder: 'Add Option',
							type: 'collection',
							default: {},
							options: [
								{
									displayName: 'Sort',
									name: 'sort',
									type: 'fixedCollection',
									typeOptions: {
										multipleValues: false,
									},
									default: {},
									placeholder: 'Add Sort',
									options: [
										{
											displayName: 'Sort',
											name: 'value',
											values: [
												{
													displayName: 'Descending',
													name: 'descending',
													type: 'boolean',
													default: true,
													description: 'Sort by descending order',
												},
												{
													displayName: 'Order By',
													name: 'ordering',
													type: 'options',
													default: 'date',
													options: [
														{
															name: 'Date',
															value: 'date',
														},
														{
															name: 'Name',
															value: 'name',
														},
													],
												},
											],
										},
									],
								},
							],
						},
					],
					nodeValues: {
						options: {
							sort: {
								value: {},
							},
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							options: {
								sort: {
									value: {},
								},
							},
						},
						defaultsTrue: {
							options: {
								sort: {
									value: {
										descending: true,
										ordering: 'date',
									},
								},
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							options: {
								sort: {
									value: {},
								},
							},
						},
						defaultsTrue: {
							options: {
								sort: {
									value: {
										descending: true,
										ordering: 'date',
									},
								},
							},
						},
					},
				},
			},
			{
				description:
					'complex type "collection" which contains a "fixedCollection" with "multipleValues: false" that has all values set to the default values (by having each value set)',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'Options',
							name: 'options',
							placeholder: 'Add Option',
							type: 'collection',
							default: {},
							options: [
								{
									displayName: 'Sort',
									name: 'sort',
									type: 'fixedCollection',
									typeOptions: {
										multipleValues: false,
									},
									default: {},
									options: [
										{
											displayName: 'Sort',
											name: 'value',
											values: [
												{
													displayName: 'Descending',
													name: 'descending',
													type: 'boolean',
													default: true,
												},
												{
													displayName: 'Order By',
													name: 'ordering',
													type: 'options',
													default: 'date',
													options: [
														{
															name: 'Date',
															value: 'date',
														},
														{
															name: 'Name',
															value: 'name',
														},
													],
												},
											],
										},
									],
								},
							],
						},
					],
					nodeValues: {
						options: {
							sort: {
								value: {
									descending: true,
									ordering: 'date',
								},
							},
						},
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {
							options: {
								sort: {
									value: {},
								},
							},
						},
						defaultsTrue: {
							options: {
								sort: {
									value: {
										descending: true,
										ordering: 'date',
									},
								},
							},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {
							options: {
								sort: {
									value: {},
								},
							},
						},
						defaultsTrue: {
							options: {
								sort: {
									value: {
										descending: true,
										ordering: 'date',
									},
								},
							},
						},
					},
				},
			},
			{
				description: 'nodeValues is null (for example when resolving expression fails)',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'Custom Properties',
							name: 'customPropertiesUi',
							placeholder: 'Add Custom Property',
							type: 'fixedCollection',
							typeOptions: {
								multipleValues: true,
							},
							default: {},
							options: [
								{
									name: 'customPropertiesValues',
									displayName: 'Custom Property',
									values: [
										{
											displayName: 'Property Name or ID',
											name: 'property',
											type: 'options',
											typeOptions: {
												loadOptionsMethod: 'getDealCustomProperties',
											},
											default: '',
											description:
												'Name of the property. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code-examples/expressions/">expression</a>.',
										},
										{
											displayName: 'Value',
											name: 'value',
											type: 'string',
											default: '',
											required: true,
											description: 'Value of the property',
										},
									],
								},
							],
						},
					],
					nodeValues: null,
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {},
					},
				},
			},
			{
				description:
					'fixedCollection with multipleValues: true - skip when propertyValues is not an object or is an array',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'Values',
							name: 'values',
							type: 'fixedCollection',
							typeOptions: {
								multipleValues: true,
							},
							default: {},
							options: [
								{
									name: 'option1',
									displayName: 'Option 1',
									values: [
										{
											displayName: 'String',
											name: 'string1',
											type: 'string',
											default: 'default string',
										},
									],
								},
							],
						},
					],
					nodeValues: {
						// This simulates when propertyValues is incorrectly set as an array instead of an object
						values: [] as any,
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							values: {},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {
							values: {},
						},
					},
				},
			},
			{
				description:
					'fixedCollection with multipleValues: true - skip when propertyValues is a string',
				input: {
					nodePropertiesArray: [
						{
							displayName: 'Values',
							name: 'values',
							type: 'fixedCollection',
							typeOptions: {
								multipleValues: true,
							},
							default: {},
							options: [
								{
									name: 'option1',
									displayName: 'Option 1',
									values: [
										{
											displayName: 'String',
											name: 'string1',
											type: 'string',
											default: 'default string',
										},
									],
								},
							],
						},
					],
					nodeValues: {
						// This simulates when propertyValues is incorrectly set as a string
						values: 'invalid value' as any,
					},
				},
				output: {
					noneDisplayedFalse: {
						defaultsFalse: {},
						defaultsTrue: {
							values: {},
						},
					},
					noneDisplayedTrue: {
						defaultsFalse: {},
						defaultsTrue: {
							values: {},
						},
					},
				},
			},
		];

		for (const testData of tests) {
			test(testData.description, () => {
				// returnDefaults: false | returnNoneDisplayed: false
				let result = getNodeParameters(
					testData.input.nodePropertiesArray,
					testData.input.nodeValues,
					false,
					false,
					null,
					null,
				);
				expect(result).toEqual(testData.output.noneDisplayedFalse.defaultsFalse);

				// returnDefaults: true | returnNoneDisplayed: false
				result = getNodeParameters(
					testData.input.nodePropertiesArray,
					testData.input.nodeValues,
					true,
					false,
					null,
					null,
				);
				expect(result).toEqual(testData.output.noneDisplayedFalse.defaultsTrue);

				// returnDefaults: false | returnNoneDisplayed: true
				result = getNodeParameters(
					testData.input.nodePropertiesArray,
					testData.input.nodeValues,
					false,
					true,
					null,
					null,
				);
				expect(result).toEqual(testData.output.noneDisplayedTrue.defaultsFalse);

				// returnDefaults: true | returnNoneDisplayed: true
				result = getNodeParameters(
					testData.input.nodePropertiesArray,
					testData.input.nodeValues,
					true,
					true,
					null,
					null,
				);
				expect(result).toEqual(testData.output.noneDisplayedTrue.defaultsTrue);
			});
		}
	});

	describe('isSubNodeType', () => {
		const tests: Array<[boolean, Pick<INodeTypeDescription, 'outputs'> | null]> = [
			[false, null],
			[false, { outputs: '={{random_expression}}' }],
			[false, { outputs: [] }],
			[false, { outputs: [NodeConnectionTypes.Main] }],
			[true, { outputs: [NodeConnectionTypes.AiAgent] }],
			[true, { outputs: [NodeConnectionTypes.Main, NodeConnectionTypes.AiAgent] }],
		];
		test.each(tests)('should return %p for %o', (expected, nodeType) => {
			expect(isSubNodeType(nodeType)).toBe(expected);
		});
	});

	describe('getParameterIssues', () => {
		const tests: Array<{
			description: string;
			input: {
				nodeProperties: INodeProperties;
				nodeValues: INodeParameters;
				path: string;
				node: INode;
			};
			output: INodeIssues;
		}> = [
			{
				description:
					'Fixed collection::Should not return issues if minimum or maximum field count is not set',
				input: {
					nodeProperties: {
						displayName: 'Workflow Inputs',
						name: 'workflowInputs',
						placeholder: 'Add Field',
						type: 'fixedCollection',
						description:
							'Define expected input fields. If no inputs are provided, all data from the calling workflow will be passed through.',
						typeOptions: {
							multipleValues: true,
							sortable: true,
						},
						displayOptions: {
							show: {
								'@version': [
									{
										_cnd: {
											gte: 1.1,
										},
									},
								],
								inputSource: ['workflowInputs'],
							},
						},
						default: {},
						options: [
							{
								name: 'values',
								displayName: 'Values',
								values: [
									{
										displayName: 'Name',
										name: 'name',
										type: 'string',
										default: '',
										placeholder: 'e.g. fieldName',
										description: 'Name of the field',
										noDataExpression: true,
									},
									{
										displayName: 'Type',
										name: 'type',
										type: 'options',
										description: 'The field value type',
										options: [
											{
												name: 'Allow Any Type',
												value: 'any',
											},
											{
												name: 'String',
												value: 'string',
											},
											{
												name: 'Number',
												value: 'number',
											},
											{
												name: 'Boolean',
												value: 'boolean',
											},
											{
												name: 'Array',
												value: 'array',
											},
											{
												name: 'Object',
												value: 'object',
											},
										],
										default: 'string',
										noDataExpression: true,
									},
								],
							},
						],
					},
					nodeValues: {
						events: 'worklfow_call',
						inputSource: 'workflowInputs',
						workflowInputs: {},
						inputOptions: {},
					},
					path: '',
					node: {
						parameters: {
							events: 'worklfow_call',
							inputSource: 'workflowInputs',
							workflowInputs: {},
							inputOptions: {},
						},
						type: 'n8n-nodes-base.executeWorkflowTrigger',
						typeVersion: 1.1,
						position: [-140, -20],
						id: '9abdbdac-5f32-4876-b4d5-895d8ca4cb00',
						name: 'Test Node',
					} as INode,
				},
				output: {},
			},
			{
				description:
					'Fixed collection::Should not return issues if field count is within the specified range',
				input: {
					nodeProperties: {
						displayName: 'Workflow Inputs',
						name: 'workflowInputs',
						placeholder: 'Add Field',
						type: 'fixedCollection',
						description:
							'Define expected input fields. If no inputs are provided, all data from the calling workflow will be passed through.',
						typeOptions: {
							multipleValues: true,
							sortable: true,
							minRequiredFields: 1,
							maxAllowedFields: 3,
						},
						displayOptions: {
							show: {
								'@version': [
									{
										_cnd: {
											gte: 1.1,
										},
									},
								],
								inputSource: ['workflowInputs'],
							},
						},
						default: {},
						options: [
							{
								name: 'values',
								displayName: 'Values',
								values: [
									{
										displayName: 'Name',
										name: 'name',
										type: 'string',
										default: '',
										placeholder: 'e.g. fieldName',
										description: 'Name of the field',
										noDataExpression: true,
									},
									{
										displayName: 'Type',
										name: 'type',
										type: 'options',
										description: 'The field value type',
										options: [
											{
												name: 'Allow Any Type',
												value: 'any',
											},
											{
												name: 'String',
												value: 'string',
											},
											{
												name: 'Number',
												value: 'number',
											},
											{
												name: 'Boolean',
												value: 'boolean',
											},
											{
												name: 'Array',
												value: 'array',
											},
											{
												name: 'Object',
												value: 'object',
											},
										],
										default: 'string',
										noDataExpression: true,
									},
								],
							},
						],
					},
					nodeValues: {
						events: 'worklfow_call',
						inputSource: 'workflowInputs',
						workflowInputs: {
							values: [
								{
									name: 'field1',
									type: 'string',
								},
								{
									name: 'field2',
									type: 'string',
								},
							],
						},
						inputOptions: {},
					},
					path: '',
					node: {
						parameters: {
							events: 'worklfow_call',
							inputSource: 'workflowInputs',
							workflowInputs: {},
							inputOptions: {},
						},
						type: 'n8n-nodes-base.executeWorkflowTrigger',
						typeVersion: 1.1,
						position: [-140, -20],
						id: '9abdbdac-5f32-4876-b4d5-895d8ca4cb00',
						name: 'Test Node',
					} as INode,
				},
				output: {},
			},
			{
				description:
					'Fixed collection::Should return an issue if field count is lower than minimum specified',
				input: {
					nodeProperties: {
						displayName: 'Workflow Inputs',
						name: 'workflowInputs',
						placeholder: 'Add Field',
						type: 'fixedCollection',
						description:
							'Define expected input fields. If no inputs are provided, all data from the calling workflow will be passed through.',
						typeOptions: {
							multipleValues: true,
							sortable: true,
							minRequiredFields: 1,
						},
						displayOptions: {
							show: {
								'@version': [
									{
										_cnd: {
											gte: 1.1,
										},
									},
								],
								inputSource: ['workflowInputs'],
							},
						},
						default: {},
						options: [
							{
								name: 'values',
								displayName: 'Values',
								values: [
									{
										displayName: 'Name',
										name: 'name',
										type: 'string',
										default: '',
										placeholder: 'e.g. fieldName',
										description: 'Name of the field',
										noDataExpression: true,
									},
									{
										displayName: 'Type',
										name: 'type',
										type: 'options',
										description: 'The field value type',
										options: [
											{
												name: 'Allow Any Type',
												value: 'any',
											},
											{
												name: 'String',
												value: 'string',
											},
											{
												name: 'Number',
												value: 'number',
											},
											{
												name: 'Boolean',
												value: 'boolean',
											},
											{
												name: 'Array',
												value: 'array',
											},
											{
												name: 'Object',
												value: 'object',
											},
										],
										default: 'string',
										noDataExpression: true,
									},
								],
							},
						],
					},
					nodeValues: {
						events: 'worklfow_call',
						inputSource: 'workflowInputs',
						workflowInputs: {},
						inputOptions: {},
					},
					path: '',
					node: {
						parameters: {
							events: 'worklfow_call',
							inputSource: 'workflowInputs',
							workflowInputs: {},
							inputOptions: {},
						},
						type: 'n8n-nodes-base.executeWorkflowTrigger',
						typeVersion: 1.1,
						position: [-140, -20],
						id: '9abdbdac-5f32-4876-b4d5-895d8ca4cb00',
						name: 'Test Node',
					} as INode,
				},
				output: {
					parameters: {
						workflowInputs: ['At least 1 field is required.'],
					},
				},
			},
			{
				description:
					'Fixed collection::Should return an issue if field count is higher than maximum specified',
				input: {
					nodeProperties: {
						displayName: 'Workflow Inputs',
						name: 'workflowInputs',
						placeholder: 'Add Field',
						type: 'fixedCollection',
						description:
							'Define expected input fields. If no inputs are provided, all data from the calling workflow will be passed through.',
						typeOptions: {
							multipleValues: true,
							sortable: true,
							maxAllowedFields: 1,
						},
						displayOptions: {
							show: {
								'@version': [
									{
										_cnd: {
											gte: 1.1,
										},
									},
								],
								inputSource: ['workflowInputs'],
							},
						},
						default: {},
						options: [
							{
								name: 'values',
								displayName: 'Values',
								values: [
									{
										displayName: 'Name',
										name: 'name',
										type: 'string',
										default: '',
										placeholder: 'e.g. fieldName',
										description: 'Name of the field',
										noDataExpression: true,
									},
									{
										displayName: 'Type',
										name: 'type',
										type: 'options',
										description: 'The field value type',
										options: [
											{
												name: 'Allow Any Type',
												value: 'any',
											},
											{
												name: 'String',
												value: 'string',
											},
											{
												name: 'Number',
												value: 'number',
											},
											{
												name: 'Boolean',
												value: 'boolean',
											},
											{
												name: 'Array',
												value: 'array',
											},
											{
												name: 'Object',
												value: 'object',
											},
										],
										default: 'string',
										noDataExpression: true,
									},
								],
							},
						],
					},
					nodeValues: {
						events: 'worklfow_call',
						inputSource: 'workflowInputs',
						workflowInputs: {
							values: [
								{
									name: 'field1',
									type: 'string',
								},
								{
									name: 'field2',
									type: 'string',
								},
							],
						},
						inputOptions: {},
					},
					path: '',
					node: {
						parameters: {
							events: 'worklfow_call',
							inputSource: 'workflowInputs',
							workflowInputs: {},
							inputOptions: {},
						},
						type: 'n8n-nodes-base.executeWorkflowTrigger',
						typeVersion: 1.1,
						position: [-140, -20],
						id: '9abdbdac-5f32-4876-b4d5-895d8ca4cb00',
						name: 'Test Node',
					} as INode,
				},
				output: {
					parameters: {
						workflowInputs: ['At most 1 field is allowed.'],
					},
				},
			},
			{
				description: 'Fixed collection::Should not return issues if the collection is hidden',
				input: {
					nodeProperties: {
						displayName: 'Workflow Inputs',
						name: 'workflowInputs',
						placeholder: 'Add Field',
						type: 'fixedCollection',
						description:
							'Define expected input fields. If no inputs are provided, all data from the calling workflow will be passed through.',
						typeOptions: {
							multipleValues: true,
							sortable: true,
							maxAllowedFields: 1,
						},
						displayOptions: {
							show: {
								'@version': [
									{
										_cnd: {
											gte: 1.1,
										},
									},
								],
								inputSource: ['workflowInputs'],
							},
						},
						default: {},
						options: [
							{
								name: 'values',
								displayName: 'Values',
								values: [
									{
										displayName: 'Name',
										name: 'name',
										type: 'string',
										default: '',
										placeholder: 'e.g. fieldName',
										description: 'Name of the field',
										noDataExpression: true,
									},
									{
										displayName: 'Type',
										name: 'type',
										type: 'options',
										description: 'The field value type',
										options: [
											{
												name: 'Allow Any Type',
												value: 'any',
											},
											{
												name: 'String',
												value: 'string',
											},
											{
												name: 'Number',
												value: 'number',
											},
											{
												name: 'Boolean',
												value: 'boolean',
											},
											{
												name: 'Array',
												value: 'array',
											},
											{
												name: 'Object',
												value: 'object',
											},
										],
										default: 'string',
										noDataExpression: true,
									},
								],
							},
						],
					},
					nodeValues: {
						events: 'worklfow_call',
						inputSource: 'somethingElse',
						workflowInputs: {
							values: [
								{
									name: 'field1',
									type: 'string',
								},
								{
									name: 'field2',
									type: 'string',
								},
							],
						},
						inputOptions: {},
					},
					path: '',
					node: {
						parameters: {
							events: 'worklfow_call',
							inputSource: 'workflowInputs',
							workflowInputs: {},
							inputOptions: {},
						},
						type: 'n8n-nodes-base.executeWorkflowTrigger',
						typeVersion: 1.1,
						position: [-140, -20],
						id: '9abdbdac-5f32-4876-b4d5-895d8ca4cb00',
						name: 'Test Node',
					} as INode,
				},
				output: {},
			},
		];

		for (const testData of tests) {
			test(testData.description, () => {
				const result = getParameterIssues(
					testData.input.nodeProperties,
					testData.input.nodeValues,
					testData.input.path,
					testData.input.node,
					null,
				);
				expect(result).toEqual(testData.output);
			});
		}
	});

	describe('getParameterIssues, required parameters validation', () => {
		const testNode: INode = {
			id: '12345',
			name: 'Test Node',
			typeVersion: 1,
			type: 'n8n-nodes-base.testNode',
			position: [1, 1],
			parameters: {},
		};

		const testNodeType: INodeTypeDescription = {
			name: 'Test Node',
			version: 0,
			defaults: {},
			inputs: [],
			outputs: [],
			properties: [],
			displayName: '',
			group: [],
			description: '',
		};

		it('Should validate required dateTime parameters if empty string', () => {
			const nodeProperties: INodeProperties = {
				displayName: 'Date Time',
				name: 'testDateTime',
				type: 'dateTime',
				default: '',
				required: true,
			};
			const nodeValues: INodeParameters = {
				testDateTime: '',
			};

			const result = getParameterIssues(nodeProperties, nodeValues, '', testNode, null);

			expect(result).toEqual({
				parameters: {
					testDateTime: ['Parameter "Date Time" is required.'],
				},
			});
		});

		it('Should validate required dateTime parameters if empty undefined', () => {
			const nodeProperties: INodeProperties = {
				displayName: 'Date Time',
				name: 'testDateTime',
				type: 'dateTime',
				default: '',
				required: true,
			};
			const nodeValues: INodeParameters = {
				testDateTime: undefined,
			};

			const result = getParameterIssues(nodeProperties, nodeValues, '', testNode, testNodeType);

			expect(result).toEqual({
				parameters: {
					testDateTime: ['Parameter "Date Time" is required.'],
				},
			});
		});
	});

	describe('isTriggerNode', () => {
		const tests: Array<{
			description: string;
			input: INodeTypeDescription;
			expected: boolean;
		}> = [
			{
				description: 'Should return true for node with trigger in group',
				input: {
					name: 'TriggerNode',
					displayName: 'Trigger Node',
					group: ['trigger'],
					description: 'Trigger node description',
					version: 1,
					defaults: {},
					inputs: [],
					outputs: [NodeConnectionTypes.Main],
					properties: [],
				},
				expected: true,
			},
			{
				description: 'Should return true for node with multiple groups including trigger',
				input: {
					name: 'MultiGroupTriggerNode',
					displayName: 'Multi-Group Trigger Node',
					group: ['trigger', 'input'],
					description: 'Multi-group trigger node description',
					version: 1,
					defaults: {},
					inputs: [],
					outputs: [NodeConnectionTypes.Main],
					properties: [],
				},
				expected: true,
			},
			{
				description: 'Should return false for node without trigger in group',
				input: {
					name: 'RegularNode',
					displayName: 'Regular Node',
					group: ['input'],
					description: 'Regular node description',
					version: 1,
					defaults: {},
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main],
					properties: [],
				},
				expected: false,
			},
			{
				description: 'Should return false for node with empty group array',
				input: {
					name: 'EmptyGroupNode',
					displayName: 'Empty Group Node',
					group: [],
					description: 'Empty group node description',
					version: 1,
					defaults: {},
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main],
					properties: [],
				},
				expected: false,
			},
			{
				description:
					'Should return false when trigger is called Trigger, but does not have a trigger group',
				input: {
					name: 'AlmostTriggerNode',
					displayName: 'Almost Trigger Node',
					group: ['transform'],
					description: 'Almost trigger node description',
					version: 1,
					defaults: {},
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main],
					properties: [],
				},
				expected: false,
			},
		];

		for (const testData of tests) {
			test(testData.description, () => {
				const result = isTriggerNode(testData.input);
				expect(result).toEqual(testData.expected);
			});
		}
	});

	describe('isExecutable', () => {
		const workflowMock = {
			expression: {
				getSimpleParameterValue: vi.fn().mockReturnValue([NodeConnectionTypes.Main]),
			},
		} as unknown as Workflow;

		const tests: Array<{
			description: string;
			node: INode;
			nodeTypeData: INodeTypeDescription;
			expected: boolean;
			mockReturnValue?: NodeConnectionType[];
		}> = [
			{
				description: 'Should return true for trigger node',
				node: {
					id: 'triggerNodeId',
					name: 'TriggerNode',
					position: [0, 0],
					type: 'n8n-nodes-base.TriggerNode',
					typeVersion: 1,
					parameters: {},
				},
				nodeTypeData: {
					name: 'TriggerNode',
					displayName: 'Trigger Node',
					group: ['trigger'],
					description: 'Trigger node description',
					version: 1,
					defaults: {},
					inputs: [],
					outputs: [NodeConnectionTypes.Main],
					properties: [],
				},
				expected: true,
			},
			{
				description: 'Should return true for node with Main output',
				node: {
					id: 'mainOutputNodeId',
					name: 'MainOutputNode',
					position: [0, 0],
					type: 'n8n-nodes-base.MainOutputNode',
					typeVersion: 1,
					parameters: {},
				},
				nodeTypeData: {
					name: 'MainOutputNode',
					displayName: 'Main Output Node',
					group: ['transform'],
					description: 'Node with Main output',
					version: 1,
					defaults: {},
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main],
					properties: [],
				},
				expected: true,
			},
			{
				description: 'Should return false for node without Main output and not a trigger',
				node: {
					id: 'nonExecutableNodeId',
					name: 'NonExecutableNode',
					position: [0, 0],
					type: 'n8n-nodes-base.NonExecutableNode',
					typeVersion: 1,
					parameters: {},
				},
				nodeTypeData: {
					name: 'NonExecutableNode',
					displayName: 'Non-Executable Node',
					group: ['output'],
					description: 'Node without Main output and not a trigger',
					version: 1,
					defaults: {},
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.AiAgent],
					properties: [],
				},
				expected: false,
			},
			{
				description: 'Should return true for node with mixed outputs including Main',
				node: {
					id: 'mixedOutputNodeId',
					name: 'MixedOutputNode',
					position: [0, 0],
					type: 'n8n-nodes-base.MixedOutputNode',
					typeVersion: 1,
					parameters: {},
				},
				nodeTypeData: {
					name: 'MixedOutputNode',
					displayName: 'Mixed Output Node',
					group: ['transform'],
					description: 'Node with multiple output types including Main',
					version: 1,
					defaults: {},
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main, NodeConnectionTypes.AiAgent],
					properties: [],
				},
				expected: true,
			},
			{
				description: 'Should return true for node with only AiTool output and not a trigger',
				node: {
					id: 'aiToolOutputNodeId',
					name: 'AiToolOutputNode',
					position: [0, 0],
					type: 'n8n-nodes-base.AiToolOutputNode',
					typeVersion: 1,
					parameters: {},
				},
				nodeTypeData: {
					name: 'AiToolOutputNode',
					displayName: 'AI Tool Output Node',
					group: ['output'],
					description: 'Node with only AiTool output and not a trigger',
					version: 1,
					defaults: {},
					inputs: [],
					outputs: [NodeConnectionTypes.AiTool], // Only AiTool output, no Main
					properties: [],
				},
				expected: true,
			},
			{
				description: 'Should return true for node with dynamic outputs set to AiTool only',
				node: {
					id: 'dynamicAiToolNodeId',
					name: 'DynamicAiToolNode',
					position: [0, 0],
					type: 'n8n-nodes-base.DynamicAiToolNode',
					typeVersion: 1,
					parameters: {},
				},
				nodeTypeData: {
					name: 'DynamicAiToolNode',
					displayName: 'Dynamic AiTool Node',
					group: ['output'],
					description: 'Node with dynamic outputs that resolve to only AiTool',
					version: 1,
					defaults: {},
					inputs: [NodeConnectionTypes.Main],
					outputs: '={{["ai_tool"]}}', // Dynamic expression that resolves to AiTool only
					properties: [],
				},
				expected: true,
				mockReturnValue: [NodeConnectionTypes.AiTool],
			},
		];

		for (const testData of tests) {
			test(testData.description, () => {
				// If this test has a custom mock return value, configure it
				if (testData.mockReturnValue) {
					// eslint-disable-next-line @typescript-eslint/unbound-method
					vi.mocked(workflowMock.expression.getSimpleParameterValue).mockReturnValueOnce(
						testData.mockReturnValue,
					);
				}

				const result = isExecutable(workflowMock, testData.node, testData.nodeTypeData);
				expect(result).toEqual(testData.expected);
			});
		}
	});
	describe('displayParameter', () => {
		const testNode: INode = {
			id: '12345',
			name: 'Test Node',
			typeVersion: 1,
			type: 'n8n-nodes-base.testNode',
			position: [1, 1],
			parameters: {},
		};

		const testNodeType: INodeTypeDescription = {
			name: 'Test Node',
			version: 0,
			defaults: {},
			inputs: [],
			outputs: [],
			properties: [],
			displayName: '',
			group: [],
			description: '',
		};

		const defaultTestInput = {
			nodeValues: {},
			parameter: {
				displayName: 'Test Parameter',
				name: 'testParameter',
				type: 'string',
				default: '',
			} as INodeProperties,
			node: testNode,
			nodeTypeDescription: testNodeType,
			nodeValuesRoot: undefined as undefined | INodeParameters,
			displayKey: 'displayOptions' as 'displayOptions' | 'disabledOptions',
		};

		const tests: Array<[string, typeof defaultTestInput, boolean]> = [
			['Should return true if no displayOptions are defined', { ...defaultTestInput }, true],
			[
				'Should return true if displayOptions.show conditions are met',
				{
					...defaultTestInput,
					nodeValues: { condition: 'value1' },
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							show: {
								condition: ['value1'],
							},
						},
					},
				},
				true,
			],
			[
				'Should return false if displayOptions.show conditions are not met',
				{
					...defaultTestInput,
					nodeValues: { condition: 'value2' },
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							show: {
								condition: ['value1'],
							},
						},
					},
				},
				false,
			],
			[
				'Should return false if displayOptions.hide conditions are met',
				{
					...defaultTestInput,
					nodeValues: { condition: 'value1' },
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							hide: {
								condition: ['value1'],
							},
						},
					},
				},
				false,
			],
			[
				'Should return true if displayOptions.hide conditions are not met',
				{
					...defaultTestInput,
					nodeValues: { condition: 'value2' },
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							hide: {
								condition: ['value1'],
							},
						},
					},
				},
				true,
			],
			[
				'Should return true if displayOptions.show and hide conditions are both met',
				{
					...defaultTestInput,
					nodeValues: { condition: 'value1' },
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							show: {
								condition: ['value1'],
							},
							hide: {
								condition: ['value1'],
							},
						},
					},
				},
				false, // Hide takes precedence over show
			],
			[
				'Should return true if displayOptions.show conditions are met with multiple values',
				{
					...defaultTestInput,
					nodeValues: { condition: 'value2' },
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							show: {
								condition: ['value1', 'value2'],
							},
						},
					},
				},
				true,
			],
			[
				'Should return false if displayOptions.hide conditions are met with multiple values',
				{
					...defaultTestInput,
					nodeValues: { condition: 'value2' },
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							hide: {
								condition: ['value1', 'value2'],
							},
						},
					},
				},
				false,
			],
			[
				'Should return true if @tool is true in nodeTypeDescription of tool',
				{
					...defaultTestInput,
					nodeTypeDescription: {
						...testNodeType,
						name: testNodeType.name + 'Tool',
					},
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							show: {
								'@tool': [true],
							},
						},
					},
				},
				true,
			],
			[
				'Should return false if @tool is true in nodeTypeDescription of non-tool',
				{
					...defaultTestInput,
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							show: {
								'@tool': [true],
							},
						},
					},
				},
				false,
			],
			[
				'Should return true if @version condition is met',
				{
					...defaultTestInput,
					node: {
						...testNode,
						typeVersion: 2,
					},
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							show: {
								'@version': [
									{
										_cnd: {
											gte: 2,
										},
									},
								],
							},
						},
					},
				},
				true,
			],
			[
				'Should return false if @version condition is not met',
				{
					...defaultTestInput,
					node: {
						...testNode,
						typeVersion: 1,
					},
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							show: {
								'@version': [
									{
										_cnd: {
											gte: 2,
										},
									},
								],
							},
						},
					},
				},
				false,
			],
			[
				'Should return true if @tool and @version conditions are both met',
				{
					...defaultTestInput,
					node: {
						...testNode,
						typeVersion: 2,
					},
					nodeTypeDescription: {
						...testNodeType,
						name: testNodeType.name + 'Tool',
					},
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							show: {
								'@tool': [true],
								'@version': [
									{
										_cnd: {
											gte: 2,
										},
									},
								],
							},
						},
					},
				},
				true,
			],
			[
				'Should return false if @tool is true but @version condition is not met',
				{
					...defaultTestInput,
					node: {
						...testNode,
						typeVersion: 1,
					},
					nodeTypeDescription: {
						...testNodeType,
						name: testNodeType.name + 'Tool',
					},
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							show: {
								'@tool': [true],
								'@version': [
									{
										_cnd: {
											gte: 2,
										},
									},
								],
							},
						},
					},
				},
				false,
			],
			[
				'Should return true if no disabledOptions are defined',
				{
					...defaultTestInput,
					displayKey: 'disabledOptions',
				},
				true,
			],
			[
				'Should return false if disabledOptions.hide conditions are met',
				{
					...defaultTestInput,
					nodeValues: { condition: 'value1' },
					parameter: {
						...defaultTestInput.parameter,
						disabledOptions: {
							hide: {
								condition: ['value1'],
							},
						},
					},
					displayKey: 'disabledOptions',
				},
				false,
			],
			[
				'Should return true if disabledOptions.hide conditions are not met',
				{
					...defaultTestInput,
					nodeValues: { condition: 'value2' },
					parameter: {
						...defaultTestInput.parameter,
						disabledOptions: {
							hide: {
								condition: ['value1'],
							},
						},
					},
					displayKey: 'disabledOptions',
				},
				true,
			],
			[
				'Should return true if nodeValuesRoot contains a matching value for displayOptions.show',
				{
					...defaultTestInput,
					nodeValues: {},
					nodeValuesRoot: { condition: 'value1' },
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							show: {
								'/condition': ['value1'],
							},
						},
					},
				},
				true,
			],
			[
				'Should return false if nodeValuesRoot does not contain a matching value for displayOptions.show',
				{
					...defaultTestInput,
					nodeValues: { condition: 'value1' },
					nodeValuesRoot: { anotherKey: 'value1' },
					parameter: {
						...defaultTestInput.parameter,
						displayOptions: {
							show: {
								'/condition': ['value1'],
							},
						},
					},
				},
				false,
			],
		];

		for (const [description, input, expected] of tests) {
			test(description, () => {
				const result = displayParameter(
					input.nodeValues,
					input.parameter,
					input.node,
					input.nodeTypeDescription,
					input.nodeValuesRoot,
					input.displayKey,
				);
				expect(result).toEqual(expected);
			});
		}
<<<<<<< HEAD
=======

		describe('_cnd string operators with undefined property value', () => {
			const node: INode = { ...testNode };
			const nodeTypeDescription: INodeTypeDescription = { ...testNodeType };

			const baseParam: INodeProperties = {
				displayName: 'Test',
				name: 'test',
				type: 'string',
				default: '',
			};

			test('includes returns false when property is undefined', () => {
				const param: INodeProperties = {
					...baseParam,
					displayOptions: { show: { '/missingParam': [{ _cnd: { includes: 'foo' } }] } },
				};
				expect(displayParameter({}, param, node, nodeTypeDescription)).toBe(false);
			});

			test('startsWith returns false when property is undefined', () => {
				const param: INodeProperties = {
					...baseParam,
					displayOptions: { show: { '/missingParam': [{ _cnd: { startsWith: 'foo' } }] } },
				};
				expect(displayParameter({}, param, node, nodeTypeDescription)).toBe(false);
			});

			test('endsWith returns false when property is undefined', () => {
				const param: INodeProperties = {
					...baseParam,
					displayOptions: { show: { '/missingParam': [{ _cnd: { endsWith: 'foo' } }] } },
				};
				expect(displayParameter({}, param, node, nodeTypeDescription)).toBe(false);
			});

			test('regex returns false when property is undefined', () => {
				const param: INodeProperties = {
					...baseParam,
					displayOptions: { show: { '/missingParam': [{ _cnd: { regex: 'foo' } }] } },
				};
				expect(displayParameter({}, param, node, nodeTypeDescription)).toBe(false);
			});

			test('includes returns true when property matches', () => {
				const param: INodeProperties = {
					...baseParam,
					displayOptions: { show: { '/missingParam': [{ _cnd: { includes: 'foo' } }] } },
				};
				expect(displayParameter({ missingParam: 'foobar' }, param, node, nodeTypeDescription)).toBe(
					true,
				);
			});
		});
	});

	describe('getRequestedCredentialTypes', () => {
		const makeNode = (node: Partial<INode> = {}): INode => ({
			id: '12345',
			name: 'Test Node',
			typeVersion: 1,
			type: 'n8n-nodes-base.httpRequest',
			position: [1, 1],
			parameters: {},
			...node,
		});

		const description: INodeTypeDescription = {
			name: 'n8n-nodes-base.httpRequest',
			version: 1,
			defaults: {},
			inputs: [],
			outputs: [],
			properties: [],
			displayName: '',
			group: [],
			description: '',
		};

		it('should return the credentials map keys, a named type, and the extended type in order', () => {
			const node = makeNode({
				credentials: { slackApi: { id: '1', name: 'Slack' } },
				parameters: { authentication: 'predefinedCredentialType', nodeCredentialType: 'githubApi' },
				extendsCredential: 'virusTotalApi',
			});

			expect(getRequestedCredentialTypes(node, () => description)).toEqual([
				'slackApi',
				'githubApi',
				'virusTotalApi',
			]);
		});

		it('should skip a named type it cannot resolve without a description', () => {
			const node = makeNode({ parameters: { nodeCredentialType: 'githubApi' } });

			expect(getRequestedCredentialTypes(node, () => null)).toEqual([]);
		});

		it('should not read the description when no parameter names a type', () => {
			const getDescription = vi.fn(() => description);

			expect(
				getRequestedCredentialTypes(
					makeNode({ extendsCredential: 'virusTotalApi' }),
					getDescription,
				),
			).toEqual(['virusTotalApi']);
			expect(getDescription).not.toHaveBeenCalled();
		});
	});

	describe('getActiveCredentialTypes', () => {
		const makeNode = (parameters: INodeParameters): INode => ({
			id: '12345',
			name: 'Test Node',
			typeVersion: 1,
			type: 'n8n-nodes-base.testNode',
			position: [1, 1],
			parameters,
		});

		const makeNodeType = (
			credentials: INodeTypeDescription['credentials'],
		): INodeTypeDescription => ({
			name: 'Test Node',
			version: 1,
			defaults: {},
			inputs: [],
			outputs: [],
			properties: [],
			displayName: '',
			group: [],
			description: '',
			credentials,
		});

		it('should return null when the node type description is unavailable', () => {
			expect(getActiveCredentialTypes(makeNode({}), null)).toBeNull();
		});

		it('should include declared credentials without display options', () => {
			const nodeType = makeNodeType([{ name: 'testApi' }]);
			expect(getActiveCredentialTypes(makeNode({}), nodeType)).toEqual(new Set(['testApi']));
		});

		it('should include only declared credentials whose display options match', () => {
			const nodeType = makeNodeType([
				{ name: 'oauthApi', displayOptions: { show: { authentication: ['oAuth2'] } } },
				{ name: 'tokenApi', displayOptions: { show: { authentication: ['accessToken'] } } },
			]);
			expect(getActiveCredentialTypes(makeNode({ authentication: 'oAuth2' }), nodeType)).toEqual(
				new Set(['oauthApi']),
			);
		});

		it('should include the type referenced by the nodeCredentialType parameter', () => {
			const nodeType = makeNodeType([]);
			const node = makeNode({
				authentication: 'predefinedCredentialType',
				nodeCredentialType: 'slackApi',
			});
			expect(getActiveCredentialTypes(node, nodeType)).toEqual(new Set(['slackApi']));
		});

		it('should include the type referenced by the genericAuthType parameter', () => {
			const nodeType = makeNodeType([]);
			const node = makeNode({
				authentication: 'genericCredentialType',
				genericAuthType: 'httpBasicAuth',
			});
			expect(getActiveCredentialTypes(node, nodeType)).toEqual(new Set(['httpBasicAuth']));
		});

		it('should ignore a stale genericAuthType value left over after switching to predefinedCredentialType', () => {
			const nodeType: INodeTypeDescription = {
				...makeNodeType([]),
				properties: [
					{
						displayName: 'Credential Type',
						name: 'nodeCredentialType',
						type: 'credentialsSelect',
						default: '',
						credentialTypes: ['extends:oAuth2Api'],
						displayOptions: { show: { authentication: ['predefinedCredentialType'] } },
					},
					{
						displayName: 'Generic Auth Type',
						name: 'genericAuthType',
						type: 'credentialsSelect',
						default: '',
						credentialTypes: ['has:genericAuth'],
						displayOptions: { show: { authentication: ['genericCredentialType'] } },
					},
				],
			};
			// User switched authentication from generic to predefined; genericAuthType's
			// previous value is still stored on the node even though it's now hidden.
			const node = makeNode({
				authentication: 'predefinedCredentialType',
				nodeCredentialType: 'slackApi',
				genericAuthType: 'httpBasicAuth',
			});
			expect(getActiveCredentialTypes(node, nodeType)).toEqual(new Set(['slackApi']));
		});

		it('should union declared and parameter-referenced credential types', () => {
			const nodeType = makeNodeType([
				{ name: 'httpSslAuth', displayOptions: { show: { provideSslCertificates: [true] } } },
			]);
			const node = makeNode({
				provideSslCertificates: true,
				authentication: 'genericCredentialType',
				genericAuthType: 'httpHeaderAuth',
			});
			expect(getActiveCredentialTypes(node, nodeType)).toEqual(
				new Set(['httpSslAuth', 'httpHeaderAuth']),
			);
		});

		it('should ignore empty credential-type parameter values', () => {
			const nodeType = makeNodeType([{ name: 'testApi' }]);
			const node = makeNode({ nodeCredentialType: '', genericAuthType: '' });
			expect(getActiveCredentialTypes(node, nodeType)).toEqual(new Set(['testApi']));
		});

		it.each(['nodeCredentialType', 'genericAuthType'])(
			'should return null when %s is an expression',
			(paramName) => {
				const nodeType = makeNodeType([{ name: 'testApi' }]);
				const node = makeNode({ [paramName]: '={{ $json.credType }}' });
				expect(getActiveCredentialTypes(node, nodeType)).toBeNull();
			},
		);

		it('should ignore an expression left in a hidden credential-type parameter', () => {
			const nodeType: INodeTypeDescription = {
				...makeNodeType([]),
				properties: [
					{
						displayName: 'Credential Type',
						name: 'nodeCredentialType',
						type: 'credentialsSelect',
						default: '',
						credentialTypes: ['extends:oAuth2Api'],
						displayOptions: { show: { authentication: ['predefinedCredentialType'] } },
					},
					{
						displayName: 'Generic Auth Type',
						name: 'genericAuthType',
						type: 'credentialsSelect',
						default: '',
						credentialTypes: ['has:genericAuth'],
						displayOptions: { show: { authentication: ['genericCredentialType'] } },
					},
				],
			};
			// The hidden genericAuthType holds an expression from a previous setup. It
			// resolves to nothing while hidden, so it must not make the active set
			// indeterminable and stop callers from cleaning up.
			const node = makeNode({
				authentication: 'predefinedCredentialType',
				nodeCredentialType: 'slackApi',
				genericAuthType: '={{ $json.authType }}',
			});
			expect(getActiveCredentialTypes(node, nodeType)).toEqual(new Set(['slackApi']));
		});

		it('should return null when an expression sits in a displayed credential-type parameter', () => {
			const nodeType: INodeTypeDescription = {
				...makeNodeType([]),
				properties: [
					{
						displayName: 'Generic Auth Type',
						name: 'genericAuthType',
						type: 'credentialsSelect',
						default: '',
						credentialTypes: ['has:genericAuth'],
						displayOptions: { show: { authentication: ['genericCredentialType'] } },
					},
				],
			};
			const node = makeNode({
				authentication: 'genericCredentialType',
				genericAuthType: '={{ $json.authType }}',
			});
			expect(getActiveCredentialTypes(node, nodeType)).toBeNull();
		});

		describe('with a default-valued authentication parameter', () => {
			const nodeType: INodeTypeDescription = {
				...makeNodeType([
					{ name: 'passwordApi', displayOptions: { show: { authentication: ['password'] } } },
					{ name: 'tokenApi', displayOptions: { show: { authentication: ['token'] } } },
				]),
				properties: [
					{
						displayName: 'Authentication',
						name: 'authentication',
						type: 'options',
						options: [
							{ name: 'Password', value: 'password' },
							{ name: 'Token', value: 'token' },
						],
						default: 'password',
					},
				],
			};

			it('should resolve the default when the parameter is not stored', () => {
				// Saved nodes omit parameters left at their default value
				expect(getActiveCredentialTypes(makeNode({ resource: 'entry' }), nodeType)).toEqual(
					new Set(['passwordApi']),
				);
			});

			it('should use the stored value when it is not the default', () => {
				expect(getActiveCredentialTypes(makeNode({ authentication: 'token' }), nodeType)).toEqual(
					new Set(['tokenApi']),
				);
			});

			it('should not change the node parameters', () => {
				const node = makeNode({ resource: 'entry' });
				getActiveCredentialTypes(node, nodeType);
				expect(node.parameters).toEqual({ resource: 'entry' });
			});
		});

		it('should resolve a default-valued parameter that shows a credential-type selector', () => {
			const nodeType: INodeTypeDescription = {
				...makeNodeType([]),
				properties: [
					{
						displayName: 'Authentication',
						name: 'authentication',
						type: 'options',
						options: [
							{ name: 'None', value: 'none' },
							{ name: 'Predefined', value: 'predefinedCredentialType' },
						],
						default: 'predefinedCredentialType',
					},
					{
						displayName: 'Credential Type',
						name: 'nodeCredentialType',
						type: 'credentialsSelect',
						default: '',
						credentialTypes: ['extends:oAuth2Api'],
						displayOptions: { show: { authentication: ['predefinedCredentialType'] } },
					},
				],
			};
			const node = makeNode({ nodeCredentialType: 'slackApi' });
			expect(getActiveCredentialTypes(node, nodeType)).toEqual(new Set(['slackApi']));
		});

		it('should evaluate a noDataExpression discriminator by its resolved value', () => {
			// A discriminator with noDataExpression stored as "=value" resolves to the
			// literal at execution. The check must see the same literal, not treat the
			// leading "=" as an expression and report every gated credential.
			const nodeType: INodeTypeDescription = {
				...makeNodeType([
					{ name: 'aApi', displayOptions: { show: { authentication: ['aApi'] } } },
					{ name: 'bApi', displayOptions: { show: { authentication: ['bApi'] } } },
				]),
				properties: [
					{
						displayName: 'Authentication',
						name: 'authentication',
						type: 'options',
						noDataExpression: true,
						options: [
							{ name: 'A', value: 'aApi' },
							{ name: 'B', value: 'bApi' },
						],
						default: 'aApi',
					},
				],
			};
			expect(getActiveCredentialTypes(makeNode({ authentication: '=bApi' }), nodeType)).toEqual(
				new Set(['bApi']),
			);
		});

		it('should return null when evaluating the node configuration throws', () => {
			const nodeType = makeNodeType([{ name: 'testApi' }]);
			const throwingParameters = new Proxy(
				{},
				{
					get() {
						throw new Error('malformed parameters');
					},
					ownKeys() {
						throw new Error('malformed parameters');
					},
				},
			) as INodeParameters;
			expect(getActiveCredentialTypes(makeNode(throwingParameters), nodeType)).toBeNull();
		});

		describe('when a display condition value has an unexpected type', () => {
			const withProperties = (
				credentials: INodeTypeDescription['credentials'],
				properties: INodeTypeDescription['properties'],
			): INodeTypeDescription => ({ ...makeNodeType(credentials), properties });
			const nodeWith = (parameters: Record<string, unknown>) =>
				makeNode(parameters as INodeParameters);

			const booleanGatedType = withProperties(
				[{ name: 'gatedApi', displayOptions: { show: { useGatedAuth: [true] } } }],
				[{ displayName: 'Use Auth', name: 'useGatedAuth', type: 'boolean', default: false }],
			);

			it.each([
				[{}, []],
				[{ useGatedAuth: false }, []],
				[{ useGatedAuth: true }, ['gatedApi']],
				[{ useGatedAuth: '={{ $json.enabled }}' }, ['gatedApi']],
			])('should keep matching boolean values exactly for %j', (parameters, expected) => {
				expect(getActiveCredentialTypes(nodeWith(parameters), booleanGatedType)).toEqual(
					new Set(expected),
				);
			});

			it.each([
				[1],
				[0],
				['true'],
				['false'],
				[''],
				[{}],
				[[]],
				[[false]],
				[{ __rl: true, value: false }],
				[{ __rl: true, mode: 'id', value: false }],
				[null],
			])('should treat the credential as active when a boolean parameter holds %j', (value) => {
				expect(
					getActiveCredentialTypes(nodeWith({ useGatedAuth: value }), booleanGatedType),
				).toEqual(new Set(['gatedApi']));
			});

			it.each([[1], ['true'], [{}], [[false]], [null]])(
				'should treat the credential as active when an undeclared parameter holds %j',
				(value) => {
					const nodeType = makeNodeType([
						{ name: 'gatedApi', displayOptions: { show: { useGatedAuth: [true] } } },
					]);
					expect(getActiveCredentialTypes(nodeWith({ useGatedAuth: value }), nodeType)).toEqual(
						new Set(['gatedApi']),
					);
				},
			);

			it.each([
				[true, []],
				[false, ['gatedApi']],
				[1, ['gatedApi']],
				[[true], ['gatedApi']],
				[{ __rl: true, value: true }, ['gatedApi']],
				[{ __rl: true, mode: 'id', value: true }, ['gatedApi']],
			])(
				'should treat the credential as active for hide rules when the value is %j',
				(value, expected) => {
					const nodeType = withProperties(
						[{ name: 'gatedApi', displayOptions: { hide: { disableAuth: [true] } } }],
						[{ displayName: 'Disable Auth', name: 'disableAuth', type: 'boolean', default: false }],
					);
					expect(getActiveCredentialTypes(nodeWith({ disableAuth: value }), nodeType)).toEqual(
						new Set(expected),
					);
				},
			);

			it.each([
				['none', []],
				['oAuth2', ['oAuth2Api']],
				[1, ['oAuth2Api']],
				[true, ['oAuth2Api']],
				[['none'], ['oAuth2Api']],
				[null, ['oAuth2Api']],
			])('should check option values by type when authentication is %j', (value, expected) => {
				const nodeType = makeNodeType([
					{ name: 'oAuth2Api', displayOptions: { show: { authentication: ['oAuth2'] } } },
				]);
				expect(getActiveCredentialTypes(nodeWith({ authentication: value }), nodeType)).toEqual(
					new Set(expected),
				);
			});

			it('should treat the credential as active when the declared type conflicts with the condition values', () => {
				const nodeType = withProperties(
					[{ name: 'gatedApi', displayOptions: { show: { enabled: ['on'] } } }],
					[{ displayName: 'Enabled', name: 'enabled', type: 'boolean', default: false }],
				);
				expect(getActiveCredentialTypes(nodeWith({ enabled: 'unexpected' }), nodeType)).toEqual(
					new Set(['gatedApi']),
				);
			});

			it('should accept arrays only for multiOptions parameters', () => {
				const nodeType = withProperties(
					[{ name: 'adminApi', displayOptions: { show: { scopes: ['admin'] } } }],
					[
						{
							displayName: 'Scopes',
							name: 'scopes',
							type: 'multiOptions',
							options: [
								{ name: 'Read', value: 'read' },
								{ name: 'Admin', value: 'admin' },
							],
							default: [],
						},
					],
				);
				expect(getActiveCredentialTypes(nodeWith({ scopes: ['read'] }), nodeType)).toEqual(
					new Set(),
				);
				expect(getActiveCredentialTypes(nodeWith({ scopes: ['admin'] }), nodeType)).toEqual(
					new Set(['adminApi']),
				);
				expect(getActiveCredentialTypes(nodeWith({ scopes: [1] }), nodeType)).toEqual(
					new Set(['adminApi']),
				);
			});

			it('should check the inner value only for resource locator parameters', () => {
				const nodeType = withProperties(
					[{ name: 'gatedApi', displayOptions: { show: { target: ['protected'] } } }],
					[
						{
							displayName: 'Target',
							name: 'target',
							type: 'resourceLocator',
							default: { mode: 'id', value: '' },
						},
					],
				);
				expect(
					getActiveCredentialTypes(
						nodeWith({ target: { __rl: true, mode: 'id', value: 'public' } }),
						nodeType,
					),
				).toEqual(new Set());
				expect(
					getActiveCredentialTypes(
						nodeWith({ target: { __rl: true, mode: 'id', value: 1 } }),
						nodeType,
					),
				).toEqual(new Set(['gatedApi']));
				expect(
					getActiveCredentialTypes(
						nodeWith({ target: { __rl: false, mode: 'id', value: 'public' } }),
						nodeType,
					),
				).toEqual(new Set(['gatedApi']));
			});

			it('should normalize slash-prefixed display paths when resolving declared property types', () => {
				const rlNodeType = withProperties(
					[{ name: 'gatedApi', displayOptions: { show: { '/target': ['protected'] } } }],
					[
						{
							displayName: 'Target',
							name: 'target',
							type: 'resourceLocator',
							default: { mode: 'id', value: '' },
						},
					],
				);
				expect(
					getActiveCredentialTypes(
						nodeWith({ target: { __rl: true, mode: 'id', value: 'public' } }),
						rlNodeType,
					),
				).toEqual(new Set());
				expect(
					getActiveCredentialTypes(
						nodeWith({ target: { __rl: true, mode: 'id', value: 1 } }),
						rlNodeType,
					),
				).toEqual(new Set(['gatedApi']));

				const multiOptionsNodeType = withProperties(
					[{ name: 'adminApi', displayOptions: { show: { '/scopes': ['admin'] } } }],
					[
						{
							displayName: 'Scopes',
							name: 'scopes',
							type: 'multiOptions',
							options: [
								{ name: 'Read', value: 'read' },
								{ name: 'Admin', value: 'admin' },
							],
							default: [],
						},
					],
				);
				expect(
					getActiveCredentialTypes(nodeWith({ scopes: ['read'] }), multiOptionsNodeType),
				).toEqual(new Set());
				expect(getActiveCredentialTypes(nodeWith({ scopes: [1] }), multiOptionsNodeType)).toEqual(
					new Set(['adminApi']),
				);

				const conflictingNodeType = withProperties(
					[{ name: 'gatedApi', displayOptions: { show: { '/enabled': ['on'] } } }],
					[{ displayName: 'Enabled', name: 'enabled', type: 'boolean', default: false }],
				);
				expect(
					getActiveCredentialTypes(nodeWith({ enabled: 'unexpected' }), conflictingNodeType),
				).toEqual(new Set(['gatedApi']));
			});

			it('should treat the selected credential type as active when its selector condition uses an operator', () => {
				const nodeType = withProperties(
					[],
					[
						{
							displayName: 'Generic Auth Type',
							name: 'genericAuthType',
							type: 'credentialsSelect',
							default: '',
							credentialTypes: ['has:genericAuth'],
							displayOptions: { show: { mode: [{ _cnd: { eq: 'secure' } }] } },
						},
					],
				);
				expect(
					getActiveCredentialTypes(
						nodeWith({ mode: 'plain', genericAuthType: 'httpHeaderAuth' }),
						nodeType,
					),
				).toEqual(new Set(['httpHeaderAuth']));
			});

			it('should not check the type of node metadata conditions', () => {
				const selectorNodeType = withProperties(
					[],
					[
						{
							displayName: 'Generic Auth Type',
							name: 'genericAuthType',
							type: 'credentialsSelect',
							default: '',
							credentialTypes: ['has:genericAuth'],
							displayOptions: { show: { '@version': [{ _cnd: { gte: 2 } }] } },
						},
					],
				);
				expect(
					getActiveCredentialTypes(
						nodeWith({ genericAuthType: 'httpHeaderAuth' }),
						selectorNodeType,
					),
				).toEqual(new Set());

				const credentialNodeType = makeNodeType([
					{ name: 'gatedApi', displayOptions: { show: { '@version': [2] } } },
				]);
				expect(getActiveCredentialTypes(nodeWith({ '@version': '2' }), credentialNodeType)).toEqual(
					new Set(),
				);
			});

			it('should report the selected credential type when its selector is gated by an unexpected type', () => {
				const nodeType = withProperties(
					[],
					[
						{
							displayName: 'Generic Auth Type',
							name: 'genericAuthType',
							type: 'credentialsSelect',
							default: '',
							credentialTypes: ['has:genericAuth'],
							displayOptions: { show: { authentication: ['genericCredentialType'] } },
						},
					],
				);
				expect(
					getActiveCredentialTypes(
						nodeWith({ authentication: 'none', genericAuthType: 'httpHeaderAuth' }),
						nodeType,
					),
				).toEqual(new Set());
				expect(
					getActiveCredentialTypes(
						nodeWith({ authentication: 1, genericAuthType: 'httpHeaderAuth' }),
						nodeType,
					),
				).toEqual(new Set(['httpHeaderAuth']));
			});

			it.each([[['slackApi']], [1], [{}]])(
				'should return null when a displayed credential selector holds non-string value %j',
				(value) => {
					const nodeType = withProperties(
						[],
						[
							{
								displayName: 'Credential Type',
								name: 'nodeCredentialType',
								type: 'credentialsSelect',
								default: '',
								credentialTypes: ['extends:oAuth2Api'],
								displayOptions: { show: { authentication: ['predefinedCredentialType'] } },
							},
						],
					);
					expect(
						getActiveCredentialTypes(
							nodeWith({
								authentication: 'predefinedCredentialType',
								nodeCredentialType: value,
							}),
							nodeType,
						),
					).toBeNull();
					expect(
						getActiveCredentialTypes(
							nodeWith({
								authentication: 'none',
								nodeCredentialType: value,
							}),
							nodeType,
						),
					).toEqual(new Set());
				},
			);
		});
>>>>>>> 889fa9b2 (fix(core): Check display value types when resolving active credentials (#45472))
	});

	describe('makeDescription', () => {
		let mockNodeTypeDescription: INodeTypeDescription;

		beforeEach(() => {
			// Arrange a basic mock node type description
			mockNodeTypeDescription = {
				displayName: 'Test Node',
				name: 'testNode',
				icon: 'fa:test',
				group: ['transform'],
				version: 1,
				description: 'This is a test node',
				defaults: {
					name: 'Test Node',
				},
				inputs: ['main'],
				outputs: ['main'],
				properties: [],
			};
		});

		test('should return action-based description when action is available', () => {
			// Arrange
			const nodeParameters: INodeParameters = {
				resource: 'user',
				operation: 'create',
			};

			mockNodeTypeDescription.properties = [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: {
						show: {
							resource: ['user'],
						},
					},
					options: [
						{
							name: 'Create',
							value: 'create',
							action: 'Create a new user',
						},
					],
					default: 'create',
				},
			];

			// Act
			const result = makeDescription(nodeParameters, mockNodeTypeDescription);

			// Assert
			expect(result).toBe('Create a new user in Test Node');
		});

		test('should return resource-operation-based description when action is not available', () => {
			// Arrange
			const nodeParameters: INodeParameters = {
				resource: 'user',
				operation: 'create',
			};

			mockNodeTypeDescription.properties = [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: {
						show: {
							resource: ['user'],
						},
					},
					options: [
						{
							name: 'Create',
							value: 'create',
							// No action property
						},
					],
					default: 'create',
				},
			];

			// Act
			const result = makeDescription(nodeParameters, mockNodeTypeDescription);

			// Assert
			expect(result).toBe('create user in Test Node');
		});

		test('should return default description when resource or operation is missing', () => {
			// Arrange
			const nodeParameters: INodeParameters = {
				// No resource or operation
			};

			// Act
			const result = makeDescription(nodeParameters, mockNodeTypeDescription);

			// Assert
			expect(result).toBe('This is a test node');
		});

		test('should handle case where nodeTypeOperation is not found', () => {
			// Arrange
			const nodeParameters: INodeParameters = {
				resource: 'user',
				operation: 'create',
			};

			mockNodeTypeDescription.properties = [
				// No matching operation property
			];

			// Act
			const result = makeDescription(nodeParameters, mockNodeTypeDescription);

			// Assert
			expect(result).toBe('create user in Test Node');
		});

		test('should handle case where options are not a list of INodePropertyOptions', () => {
			// Arrange
			const nodeParameters: INodeParameters = {
				resource: 'user',
				operation: 'create',
			};

			mockNodeTypeDescription.properties = [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: {
						show: {
							resource: ['user'],
						},
					},
					// Options are not INodePropertyOptions[]
					options: [
						//@ts-expect-error
						{},
					],
					default: 'create',
				},
			];

			// Act
			const result = makeDescription(nodeParameters, mockNodeTypeDescription);

			// Assert
			expect(result).toBe('create user in Test Node');
		});
	});

	describe('getUpdatedToolDescription', () => {
		let mockNodeTypeDescription: INodeTypeDescription;

		beforeEach(() => {
			// Arrange a basic mock node type description
			mockNodeTypeDescription = {
				displayName: 'Test Node',
				name: 'testNode',
				icon: 'fa:test',
				group: ['transform'],
				version: 1,
				description: 'This is a test node',
				defaults: {
					name: 'Test Node',
				},
				inputs: ['main'],
				outputs: ['main'],
				properties: [],
				usableAsTool: true,
			};
		});

		test('should return undefined when descriptionType is not manual', () => {
			// Arrange
			const newParameters: INodeParameters = {
				descriptionType: 'automatic',
				resource: 'user',
				operation: 'create',
			};
			const currentParameters: INodeParameters = {
				descriptionType: 'automatic',
				resource: 'user',
				operation: 'create',
			};

			// Act
			const result = getUpdatedToolDescription(
				mockNodeTypeDescription,
				newParameters,
				currentParameters,
			);

			// Assert
			expect(result).toBeUndefined();
		});

		test('should return new description when toolDescription matches previous description', () => {
			// Arrange
			mockNodeTypeDescription.properties = [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: {
						show: {
							resource: ['user'],
						},
					},
					options: [
						{
							name: 'Create',
							value: 'create',
							action: 'Create a new user',
						},
					],
					default: 'create',
				},
			];

			const currentParameters: INodeParameters = {
				descriptionType: 'manual',
				resource: 'user',
				operation: 'create',
			};

			const newParameters: INodeParameters = {
				descriptionType: 'manual',
				resource: 'user',
				operation: 'update',
				toolDescription: 'Create a new user in Test Node', // Matches the previous description
			};

			// Act
			const result = getUpdatedToolDescription(
				mockNodeTypeDescription,
				newParameters,
				currentParameters,
			);

			// Assert
			expect(result).toBe('update user in Test Node');
		});

		test('should return new description when toolDescription matches node type description', () => {
			// Arrange
			const currentParameters: INodeParameters = {
				descriptionType: 'manual',
				resource: 'user',
				operation: 'create',
			};

			const newParameters: INodeParameters = {
				descriptionType: 'manual',
				resource: 'user',
				operation: 'update',
				toolDescription: 'This is a test node', // Matches the node type description
			};

			// Act
			const result = getUpdatedToolDescription(
				mockNodeTypeDescription,
				newParameters,
				currentParameters,
			);

			// Assert
			expect(result).toBe('update user in Test Node');
		});

		test('should return undefined when toolDescription is custom', () => {
			// Arrange
			const currentParameters: INodeParameters = {
				descriptionType: 'manual',
				resource: 'user',
				operation: 'create',
			};

			const newParameters: INodeParameters = {
				descriptionType: 'manual',
				resource: 'user',
				operation: 'update',
				toolDescription: 'My custom description', // Custom description
			};

			// Act
			const result = getUpdatedToolDescription(
				mockNodeTypeDescription,
				newParameters,
				currentParameters,
			);

			// Assert
			expect(result).toBeUndefined();
		});

		test('should return undefined for null inputs', () => {
			// Act
			const result = getUpdatedToolDescription(null, null);

			// Assert
			expect(result).toBeUndefined();
		});

		test('should return new description when toolDescription is empty or whitespace', () => {
			// Arrange
			const currentParameters: INodeParameters = {
				descriptionType: 'manual',
				resource: 'user',
				operation: 'create',
			};

			const newParameters: INodeParameters = {
				descriptionType: 'manual',
				resource: 'user',
				operation: 'update',
				toolDescription: '   ', // Empty/whitespace description
			};

			// Act
			const result = getUpdatedToolDescription(
				mockNodeTypeDescription,
				newParameters,
				currentParameters,
			);

			// Assert
			expect(result).toBe('update user in Test Node');
		});
	});

	describe('getToolDescriptionForNode', () => {
		let mockNode: INode;
		let mockNodeType: INodeType;

		beforeEach(() => {
			// Arrange a basic mock node
			mockNode = {
				id: 'test-node-id',
				name: 'Test Node',
				typeVersion: 1,
				type: 'test-node-type',
				position: [0, 0],
				parameters: {},
			};

			// Arrange a basic mock node type
			mockNodeType = {
				description: {
					displayName: 'Test Node Type',
					name: 'testNodeType',
					icon: 'fa:test',
					group: ['transform'],
					version: 1,
					description: 'This is the default node description',
					defaults: {
						name: 'Test Node Type',
					},
					inputs: ['main'],
					outputs: ['main'],
					properties: [],
				},
			} as INodeType;
		});

		test('should use generated description when descriptionType is auto', () => {
			// Arrange
			mockNode.parameters = {
				descriptionType: 'auto',
				resource: 'user',
				operation: 'create',
			};

			mockNodeType.description.properties = [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: {
						show: {
							resource: ['user'],
						},
					},
					options: [
						{
							name: 'Create',
							value: 'create',
							action: 'Create a new user',
						},
					],
					default: 'create',
				},
			];

			// Act
			const result = getToolDescriptionForNode(mockNode, mockNodeType);

			// Assert
			expect(result).toBe('Create a new user in Test Node Type');
		});

		test('should use generated description when toolDescription is empty', () => {
			// Arrange
			mockNode.parameters = {
				descriptionType: 'manual',
				resource: 'user',
				operation: 'create',
				toolDescription: '',
			};

			// Act
			const result = getToolDescriptionForNode(mockNode, mockNodeType);

			// Assert
			expect(result).toBe('create user in Test Node Type');
		});

		test('should use generated description when toolDescription is only whitespace', () => {
			// Arrange
			mockNode.parameters = {
				descriptionType: 'manual',
				resource: 'user',
				operation: 'create',
				toolDescription: '   ',
			};

			// Act
			const result = getToolDescriptionForNode(mockNode, mockNodeType);

			// Assert
			expect(result).toBe('create user in Test Node Type');
		});

		test('should use custom toolDescription when it exists', () => {
			// Arrange
			mockNode.parameters = {
				descriptionType: 'manual',
				resource: 'user',
				operation: 'create',
				toolDescription: 'My custom description',
			};

			// Act
			const result = getToolDescriptionForNode(mockNode, mockNodeType);

			// Assert
			expect(result).toBe('My custom description');
		});

		test('should fall back to node type description when toolDescription is undefined', () => {
			// Arrange
			mockNode.parameters = {
				descriptionType: 'manual',
			};

			// Act
			const result = getToolDescriptionForNode(mockNode, mockNodeType);

			// Assert
			expect(result).toBe('This is the default node description');
		});
	});
	describe('isDefaultNodeName', () => {
		let mockNodeTypeDescription: INodeTypeDescription;

		beforeEach(() => {
			// Arrange a basic mock node type description
			mockNodeTypeDescription = {
				displayName: 'Test Node',
				name: 'testNode',
				icon: 'fa:test',
				group: ['transform'],
				version: 1,
				description: 'This is a test node',
				defaults: {
					name: 'Test Node',
				},
				inputs: ['main'],
				outputs: ['main'],
				properties: [],
				usableAsTool: true,
			};
		});

		it.each([
			['Create a new user', true],
			['Test Node', false],
			['Test Node1', false],
			['Create a new user5', true],
			['Create a new user in Test Node5', false],
			['Create a new user 5', false],
			['Update user', false],
			['Update user5', false],
			['TestNode', false],
		])('should detect default names for input %s', (input, expected) => {
			// Arrange
			const name = input;

			mockNodeTypeDescription.properties = [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: {
						show: {
							resource: ['user'],
						},
					},
					options: [
						{
							name: 'Create',
							value: 'create',
							action: 'Create a new user',
						},
						{
							name: 'Update',
							value: 'update',
							action: 'Update a new user',
						},
					],
					default: 'create',
				},
			];

			const parameters: INodeParameters = {
				descriptionType: 'manual',
				resource: 'user',
				operation: 'create',
			};

			// Act
			const result = isDefaultNodeName(name, mockNodeTypeDescription, parameters);

			// Assert
			expect(result).toBe(expected);
		});
		it('should detect default names for tool node types', () => {
			// Arrange
			const name = 'Create user in Test Node';
			mockNodeTypeDescription.outputs = [NodeConnectionTypes.AiTool];

			const parameters: INodeParameters = {
				resource: 'user',
				operation: 'create',
			};

			// Act
			const result = isDefaultNodeName(name, mockNodeTypeDescription, parameters);

			// Assert
			expect(result).toBe(true);
		});
		it('should detect non-default names for tool node types', () => {
			// Arrange
			// The default for tools would include ` in Test Node`
			const name = 'Create user';
			mockNodeTypeDescription.outputs = [NodeConnectionTypes.AiTool];

			const parameters: INodeParameters = {
				resource: 'user',
				operation: 'create',
			};

			// Act
			const result = isDefaultNodeName(name, mockNodeTypeDescription, parameters);

			// Assert
			expect(result).toBe(false);
		});
	});
	describe('makeNodeName', () => {
		let mockNodeTypeDescription: INodeTypeDescription;

		beforeEach(() => {
			// Arrange a basic mock node type description
			mockNodeTypeDescription = {
				displayName: 'Test Node',
				name: 'testNode',
				icon: 'fa:test',
				group: ['transform'],
				version: 1,
				description: 'This is a test node',
				defaults: {
					name: 'Test Node',
				},
				inputs: ['main'],
				outputs: ['main'],
				properties: [],
			};
		});

		test('should return action-based name when action is available', () => {
			// Arrange
			const nodeParameters: INodeParameters = {
				resource: 'user',
				operation: 'create',
			};

			mockNodeTypeDescription.properties = [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: {
						show: {
							resource: ['user'],
						},
					},
					options: [
						{
							name: 'Create',
							value: 'create',
							action: 'Create a new user',
						},
					],
					default: 'create',
				},
			];

			// Act
			const result = makeNodeName(nodeParameters, mockNodeTypeDescription);

			// Assert
			expect(result).toBe('Create a new user');
		});

		test('should return resource-operation-based name when action is not available', () => {
			// Arrange
			const nodeParameters: INodeParameters = {
				resource: 'user',
				operation: 'create',
			};

			mockNodeTypeDescription.properties = [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: {
						show: {
							resource: ['user'],
						},
					},
					options: [
						{
							name: 'Create',
							value: 'create',
							// No action property
						},
					],
					default: 'create',
				},
			];

			// Act
			const result = makeNodeName(nodeParameters, mockNodeTypeDescription);

			// Assert
			expect(result).toBe('Create user');
		});

		test('should return default name when resource or operation is missing', () => {
			// Arrange
			const nodeParameters: INodeParameters = {
				// No resource or operation
			};

			// Act
			const result = makeNodeName(nodeParameters, mockNodeTypeDescription);

			// Assert
			expect(result).toBe('Test Node');
		});

		test('should handle case where nodeTypeOperation is not found', () => {
			// Arrange
			const nodeParameters: INodeParameters = {
				resource: 'user',
				operation: 'create',
			};

			mockNodeTypeDescription.properties = [
				// No matching operation property
			];

			// Act
			const result = makeNodeName(nodeParameters, mockNodeTypeDescription);

			// Assert
			expect(result).toBe('Create user');
		});

		test('should handle case where options are not a list of INodePropertyOptions', () => {
			// Arrange
			const nodeParameters: INodeParameters = {
				resource: 'user',
				operation: 'create',
			};

			mockNodeTypeDescription.properties = [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: {
						show: {
							resource: ['user'],
						},
					},
					// Options are not INodePropertyOptions[]
					options: [
						//@ts-expect-error
						{},
					],
					default: 'create',
				},
			];

			// Act
			const result = makeNodeName(nodeParameters, mockNodeTypeDescription);

			// Assert
			expect(result).toBe('Create user');
		});
		test('should handle case where node is a tool', () => {
			// Arrange
			const nodeParameters: INodeParameters = {
				resource: 'user',
				operation: 'create',
			};

			mockNodeTypeDescription.outputs = [NodeConnectionTypes.AiTool];
			mockNodeTypeDescription.properties = [
				// No matching operation property
			];

			// Act
			const result = makeNodeName(nodeParameters, mockNodeTypeDescription);

			// Assert
			expect(result).toBe('Create user in Test Node');
		});

		test.each([
			['javaScript', 'Code in JavaScript'],
			['python', 'Code in Python (Beta)'],
			['pythonNative', 'Code in Python (Native) (Beta)'],
		])(
			'should return action-based name for Code node with %s language',
			(language, expectedAction) => {
				mockNodeTypeDescription.name = 'n8n-nodes-base.code';
				mockNodeTypeDescription.properties = [
					{
						displayName: 'Language',
						name: 'language',
						type: 'options',
						options: [
							{
								name: 'JavaScript',
								value: 'javaScript',
								action: 'Code in JavaScript',
							},
							{
								name: 'Python (Beta)',
								value: 'python',
								action: 'Code in Python (Beta)',
							},
							{
								name: 'Python (Native) (Beta)',
								value: 'pythonNative',
								action: 'Code in Python (Native) (Beta)',
							},
						],
						default: 'javaScript',
					},
				];
				const result = makeNodeName({ language }, mockNodeTypeDescription);
				expect(result).toBe(expectedAction);
			},
		);
	});
	describe('isTool', () => {
		it('should return true for a node with AiTool output', () => {
			const description = {
				outputs: [NodeConnectionTypes.AiTool],
				version: 0,
				defaults: {
					name: '',
					color: '',
				},
				inputs: [NodeConnectionTypes.Main],
				properties: [],
				displayName: '',
				group: [],
				description: '',
				name: 'n8n-nodes-base.someTool',
			};
			const parameters = {};
			const result = isTool(description, parameters);
			expect(result).toBe(true);
		});

		it('should return true for a node with AiTool output in NodeOutputConfiguration', () => {
			const description = {
				outputs: [{ type: NodeConnectionTypes.AiTool }, { type: NodeConnectionTypes.Main }],
				version: 0,
				defaults: {
					name: '',
					color: '',
				},
				inputs: [NodeConnectionTypes.Main],
				properties: [],
				displayName: '',
				group: [],
				description: '',
				name: 'n8n-nodes-base.someTool',
			};
			const parameters = {};
			const result = isTool(description, parameters);
			expect(result).toBe(true);
		});

		it('returns true for a vector store node in retrieve-as-tool mode', () => {
			const description = {
				outputs: [NodeConnectionTypes.Main],
				version: 0,
				defaults: {
					name: '',
					color: '',
				},
				inputs: [NodeConnectionTypes.Main],
				properties: [],
				displayName: '',
				description: '',
				group: [],
				name: 'n8n-nodes-base.vectorStore',
			};
			const parameters = { mode: 'retrieve-as-tool' };
			const result = isTool(description, parameters);
			expect(result).toBe(true);
		});

		it('returns false for node with no AiTool output', () => {
			const description = {
				outputs: [NodeConnectionTypes.Main],
				version: 0,
				defaults: {
					name: '',
					color: '',
				},
				inputs: [NodeConnectionTypes.Main],
				properties: [],
				displayName: '',
				group: [],
				description: '',
				name: 'n8n-nodes-base.someTool',
			};
			const parameters = { mode: 'retrieve-as-tool' };
			const result = isTool(description, parameters);
			expect(result).toBe(false);
		});
	});
	describe('getNodeWebhookPath', () => {
		const mockWorkflowId = 'workflow-123';
		const mockPath = 'test-path';

		it('should return path when restartWebhook is true', () => {
			const node = mock<INode>({ name: 'TestNode' });

			const result = getNodeWebhookPath(mockWorkflowId, node, mockPath, false, true);

			expect(result).toBe(mockPath);
		});

		it('should return path when node has webhookId and isFullPath is true', () => {
			const node = mock<INode>({ name: 'TestNode', webhookId: 'webhook-456' });

			const result = getNodeWebhookPath(mockWorkflowId, node, mockPath, true, false);

			expect(result).toBe(mockPath);
		});

		it('should return webhookId when node has webhookId, isFullPath is true, and path is empty', () => {
			const node = mock<INode>({ name: 'TestNode', webhookId: 'webhook-456' });

			const result = getNodeWebhookPath(mockWorkflowId, node, '', true, false);

			expect(result).toBe('webhook-456');
		});

		it('should return webhookId/path when node has webhookId and isFullPath is false', () => {
			const node = mock<INode>({ name: 'TestNode', webhookId: 'webhook-456' });

			const result = getNodeWebhookPath(mockWorkflowId, node, mockPath, false, false);

			expect(result).toBe('webhook-456/test-path');
		});

		it('should return workflowId/nodename/path when node has no webhookId', () => {
			const node = mock<INode>({ name: 'TestNode', webhookId: undefined });

			const result = getNodeWebhookPath(mockWorkflowId, node, mockPath, false, false);

			expect(result).toBe('workflow-123/testnode/test-path');
		});
	});

	describe('getNodeParameters - noDataExpression handling', () => {
		it('should strip expression prefix when noDataExpression is true and value is an expression', () => {
			const nodePropertiesArray: INodeProperties[] = [
				{
					name: 'resource',
					displayName: 'Resource',
					type: 'string',
					default: '',
					noDataExpression: true,
				},
			];

			const nodeValues: Record<string, string> = {
				resource: '=users',
			};

			const node: INode = {
				id: 'test-123',
				name: 'Test',
				type: 'n8n-nodes-base.test',
				typeVersion: 1,
				position: [0, 0],
				parameters: nodeValues,
				credentials: {},
			};
			const description: INodeTypeDescription = {
				name: 'Test',
				displayName: 'Test',
				group: [],
				version: 1,
				description: 'Test',
				defaults: {},
				inputs: [],
				outputs: [],
				properties: nodePropertiesArray,
			};

			const nodeType: INodeType = {
				description,
			};

			const result = getNodeParameters(
				nodeType.description.properties,
				nodeValues,
				true,
				false,
				node,
				nodeType.description,
			);

			expect(result?.resource).toBe('users');
		});

		it('should not strip expression prefix when noDataExpression is false', () => {
			const nodePropertiesArray: INodeProperties[] = [
				{
					name: 'resource',
					displayName: 'Resource',
					type: 'string',
					default: '',
					noDataExpression: false,
				},
			];

			const nodeValues: Record<string, string> = {
				resource: '=users',
			};

			const node: INode = {
				id: 'test-123',
				name: 'Test',
				type: 'n8n-nodes-base.test',
				typeVersion: 1,
				position: [0, 0],
				parameters: nodeValues,
				credentials: {},
			};

			const nodeType: INodeType = {
				description: {
					displayName: 'Test',
					name: 'Test',
					group: [],
					version: 1,
					description: 'Test',
					defaults: {},
					inputs: [],
					outputs: [],
					properties: nodePropertiesArray,
				},
			};

			const result = getNodeParameters(
				nodeType.description.properties,
				nodeValues,
				true,
				false,
				node,
				nodeType.description,
			);

			expect(result?.resource).toBe('=users');
		});

		it('should not modify non-expression values when noDataExpression is true', () => {
			const nodePropertiesArray: INodeProperties[] = [
				{
					name: 'resource',
					displayName: 'Resource',
					type: 'string',
					default: '',
					noDataExpression: true,
				},
			];

			const nodeValues: Record<string, string> = {
				resource: 'users',
			};

			const node: INode = {
				id: 'test-123',
				name: 'Test',
				type: 'n8n-nodes-base.test',
				typeVersion: 1,
				position: [0, 0],
				parameters: nodeValues,
				credentials: {},
			};

			const nodeType: INodeType = {
				description: {
					displayName: 'Test',
					name: 'Test',
					group: [],
					version: 1,
					description: 'Test',
					defaults: {},
					inputs: [],
					outputs: [],
					properties: nodePropertiesArray,
				},
			};

			const result = getNodeParameters(
				nodeType.description.properties,
				nodeValues,
				true,
				false,
				node,
				nodeType.description,
			);

			expect(result?.resource).toBe('users');
		});

		it('should handle undefined values when noDataExpression is true', () => {
			const nodePropertiesArray: INodeProperties[] = [
				{
					name: 'resource',
					displayName: 'Resource',
					type: 'string',
					default: '',
					noDataExpression: true,
				},
			];

			const nodeValues: NodeParameterValueType = {
				resource: undefined,
			};

			const node: INode = {
				id: 'test-123',
				name: 'Test',
				type: 'n8n-nodes-base.test',
				typeVersion: 1,
				position: [0, 0],
				parameters: nodeValues,
				credentials: {},
			};

			const nodeType: INodeType = {
				description: {
					displayName: 'Test',
					name: 'Test',
					group: [],
					version: 1,
					description: 'Test',
					defaults: {},
					inputs: [],
					outputs: [],
					properties: nodePropertiesArray,
				},
			};

			const result = getNodeParameters(
				nodeType.description.properties,
				nodeValues,
				true,
				false,
				node,
				nodeType.description,
			);

			// When undefined, the default value (empty string) is used
			expect(result?.resource).toBe('');
		});
	});

	describe('findDisplayedProperty', () => {
		const routingFor = (url: string) => ({
			typeOptions: { loadOptions: { routing: { request: { url } } } },
		});
		const resolve = (
			path: string,
			properties: INodeProperties[],
			nodeValues: INodeParameters = {},
			node: Pick<INode, 'typeVersion'> | null = null,
		) =>
			findDisplayedProperty(path, properties, nodeValues, node, null) as
				| INodeProperties
				| undefined;
		const routingUrl = (property: INodeProperties | undefined) =>
			property?.typeOptions?.loadOptions?.routing?.request?.url;

		it('resolves a top-level property', () => {
			const properties = [
				{
					displayName: 'Model',
					name: 'model',
					type: 'options',
					default: '',
					...routingFor('/models'),
				},
			] as INodeProperties[];

			expect(resolve('parameters.model', properties)?.name).toBe('model');
		});

		it('resolves a property nested in a collection', () => {
			const properties = [
				{
					displayName: 'Options',
					name: 'options',
					type: 'collection',
					default: {},
					options: [
						{
							displayName: 'Model',
							name: 'model',
							type: 'options',
							default: '',
							...routingFor('/m'),
						},
					],
				},
			] as INodeProperties[];

			expect(resolve('parameters.options.model', properties)?.name).toBe('model');
		});

		it('resolves a field in a fixedCollection section, ignoring the array index', () => {
			const properties = [
				{
					displayName: 'Create',
					name: 'createContactAttributes',
					type: 'fixedCollection',
					default: {},
					options: [
						{
							displayName: 'Attr',
							name: 'attributesValues',
							values: [
								{
									displayName: 'Field',
									name: 'fieldName',
									type: 'options',
									default: '',
									...routingFor('/create'),
								},
							],
						},
					],
				},
			] as INodeProperties[];

			expect(
				routingUrl(
					resolve('parameters.createContactAttributes.attributesValues[0].fieldName', properties),
				),
			).toBe('/create');
		});

		it('picks the displayed variant when two properties share a name (param-gated)', () => {
			const properties = [
				{
					displayName: 'Model',
					name: 'model',
					type: 'options',
					default: '',
					displayOptions: { show: { modelSource: ['a'] } },
					...routingFor('/a'),
				},
				{
					displayName: 'Model',
					name: 'model',
					type: 'options',
					default: '',
					displayOptions: { show: { modelSource: ['b'] } },
					...routingFor('/b'),
				},
			] as INodeProperties[];

			expect(routingUrl(resolve('parameters.model', properties, { modelSource: 'a' }))).toBe('/a');
			expect(routingUrl(resolve('parameters.model', properties, { modelSource: 'b' }))).toBe('/b');
		});

		it('picks the displayed variant by node type version', () => {
			const properties = [
				{
					displayName: 'Model',
					name: 'model',
					type: 'options',
					default: '',
					displayOptions: { show: { '@version': [1] } },
					...routingFor('/v1'),
				},
				{
					displayName: 'Model',
					name: 'model',
					type: 'options',
					default: '',
					displayOptions: { show: { '@version': [2] } },
					...routingFor('/v2'),
				},
			] as INodeProperties[];

			expect(routingUrl(resolve('parameters.model', properties, {}, { typeVersion: 2 }))).toBe(
				'/v2',
			);
		});

		it('returns undefined for an unknown path', () => {
			const properties = [
				{
					displayName: 'Model',
					name: 'model',
					type: 'options',
					default: '',
					...routingFor('/models'),
				},
			] as INodeProperties[];

			expect(resolve('parameters.unknown', properties)).toBeUndefined();
		});

		it('returns undefined when a collection property has no options', () => {
			const properties = [
				{ displayName: 'Options', name: 'options', type: 'collection', default: {} },
			] as INodeProperties[];

			expect(resolve('parameters.options.model', properties)).toBeUndefined();
		});
	});
});

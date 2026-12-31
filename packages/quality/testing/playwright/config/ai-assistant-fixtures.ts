import type { TestRequirements } from '../Types';

// #region Mock AI Responses

export const simpleAssistantResponse = {
	sessionId: '1',
	messages: [
		{
			role: 'assistant',
			type: 'message',
			text: 'Hey, this is an assistant message',
		},
	],
};

const codeDiffSuggestionResponse = {
	sessionId: '1',
	messages: [
		{
			role: 'assistant',
			type: 'message',
			text: 'Hi there! Here is my top solution to fix the error in your **Code** node 👇',
		},
		{
			role: 'assistant',
			type: 'code-diff',
			description:
				"Fix the syntax error by changing '1asd' to a valid value. In this case, it seems like '1' was intended.",
			suggestionId: '1',
			codeDiff:
				'@@ -2,2 +2,2 @@\\n   item.json.myNewField = 1asd;\\n+  item.json.myNewField = 1;\\n',
			quickReplies: [
				{
					text: 'Give me another solution',
					type: 'new-suggestion',
				},
			],
		},
	],
};

export const applyCodeDiffResponse = {
	data: {
		sessionId:
			'f9130bd7-c078-4862-a38a-369b27b0ff20-e96eb9f7-d581-4684-b6a9-fd3dfe9fe1fb-emTezIGat7bQsDdtIlbti',
		parameters: {
			jsCode:
				"// Loop over input items and add a new field called 'myNewField' to the JSON of each one\\nfor (export const item of $input.all()) {\\n  item.json.myNewField = 1;\\n}\\n\\nreturn $input.all();",
		},
	},
};

// #endregion

// #region Test Requirements for different scenarios

/**
 * The legacy AI Assistant entry points (canvas action button, node error view
 * button, credential help) only render while Instance AI is off, so these
 * suites pin the module off. Instance AI's own entry points are covered by
 * `tests/e2e/instance-ai`.
 */
export const INSTANCE_AI_DISABLED: NonNullable<TestRequirements['config']>['moduleSettings'] = {
	'instance-ai': { enabled: false },
};

export const aiEnabledRequirements: TestRequirements = {
	config: {
		settings: {
			aiAssistant: { enabled: true, setup: true, cloudUbbEnabled: false },
		},
		moduleSettings: INSTANCE_AI_DISABLED,
		features: { aiAssistant: true, setup: true },
	},
};

export const aiEnabledWithWorkflowRequirements: TestRequirements = {
	config: {
		settings: {
			aiAssistant: { enabled: true, setup: true, cloudUbbEnabled: false },
		},
		moduleSettings: INSTANCE_AI_DISABLED,
		features: { aiAssistant: true, setup: true },
	},
	workflow: {
		'ai_assistant_test_workflow.json': 'AI_Assistant_Test_Workflow',
	},
	intercepts: {
		aiChat: {
			url: '**/rest/ai/chat',
			response: simpleAssistantResponse,
		},
	},
};

export const aiEnabledWithQuickRepliesRequirements: TestRequirements = {
	config: {
		settings: {
			aiAssistant: { enabled: true, setup: true, cloudUbbEnabled: false },
		},
		moduleSettings: INSTANCE_AI_DISABLED,
		features: { aiAssistant: true },
	},
	workflow: {
		'ai_assistant_test_workflow.json': 'AI_Assistant_Test_Workflow',
	},
	intercepts: {
		aiChat: {
			url: '**/rest/ai/chat',
			response: {
				sessionId: '1',
				messages: [
					{
						role: 'assistant',
						type: 'message',
						text: 'Hey, this is an assistant message',
						quickReplies: [
							{
								text: "Sure, let's do it",
								type: 'yes',
							},
							{
								text: "Nah, doesn't sound good",
								type: 'no',
							},
						],
					},
				],
			},
		},
	},
};

export const aiEnabledWithEndSessionRequirements: TestRequirements = {
	config: {
		settings: {
			aiAssistant: { enabled: true, setup: true, cloudUbbEnabled: false },
		},
		moduleSettings: INSTANCE_AI_DISABLED,
		features: { aiAssistant: true },
	},
	workflow: {
		'ai_assistant_test_workflow.json': 'AI_Assistant_Test_Workflow',
	},
	intercepts: {
		aiChat: {
			url: '**/rest/ai/chat',
			response: {
				sessionId: '1',
				messages: [
					{
						role: 'assistant',
						type: 'message',
						title: 'Glad to Help',
						text: "I'm glad I could help. If you have any more questions or need further assistance with your n8n workflows, feel free to ask!",
					},
					{
						role: 'assistant',
						type: 'event',
						eventName: 'end-session',
					},
				],
			},
		},
	},
};

const aiEnabledWorkflowBaseRequirements: TestRequirements = {
	config: {
		settings: {
			aiAssistant: { enabled: true, setup: true, cloudUbbEnabled: false },
		},
		moduleSettings: INSTANCE_AI_DISABLED,
		features: { aiAssistant: true, setup: true },
	},
	workflow: {
		'ai_assistant_test_workflow.json': 'AI_Assistant_Test_Workflow',
	},
};

export const aiEnabledWithCodeDiffRequirements: TestRequirements = {
	...aiEnabledWorkflowBaseRequirements,
	intercepts: {
		aiChat: {
			url: '**/rest/ai/chat',
			response: codeDiffSuggestionResponse,
		},
	},
};

export const aiEnabledWithSimpleChatRequirements: TestRequirements = {
	config: {
		settings: {
			aiAssistant: { enabled: true, setup: true, cloudUbbEnabled: false },
		},
		moduleSettings: INSTANCE_AI_DISABLED,
		features: { aiAssistant: true, setup: true },
	},
	intercepts: {
		aiChat: {
			url: '**/rest/ai/chat',
			response: simpleAssistantResponse,
		},
	},
};

// #endregion

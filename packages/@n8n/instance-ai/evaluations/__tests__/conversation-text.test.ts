import type { InstanceAiRunDebugResponse } from '@n8n/api-types';

import type { CaseSeed } from '../harness/schema';
import type { ConversationTurn, TranscriptTurn } from '../types';
import {
	agentTurnsAsText,
	caseDisplayPrompt,
	conversationUserTurnsAsText,
	lastAgentText,
	perTurnToolCallCounts,
	transcriptAsText,
	userTurnsAsText,
	usageTokens,
} from '../utils/conversation-text';

describe('userTurnsAsText', () => {
	it('returns empty string on empty transcript', () => {
		expect(userTurnsAsText([])).toBe('');
	});

	it('returns the lone user message as plain text on single-turn', () => {
		const transcript: TranscriptTurn[] = [
			{ userMessage: 'build a webhook', steps: [{ kind: 'agent-text', text: 'sure' }] },
		];
		expect(userTurnsAsText(transcript)).toBe('build a webhook');
	});

	it('numbers user turns on multi-turn and drops empty/agent-only turns', () => {
		const transcript: TranscriptTurn[] = [
			{ userMessage: 'build it', steps: [{ kind: 'agent-text', text: 'what kind?' }] },
			{ userMessage: undefined, steps: [{ kind: 'agent-text', text: 'thinking…' }] },
			{ userMessage: '', steps: [{ kind: 'agent-text', text: 'plan emitted' }] },
			{ userMessage: 'a webhook', steps: [{ kind: 'agent-text', text: 'done' }] },
		];
		expect(userTurnsAsText(transcript)).toBe('Turn 1: build it\n\nTurn 2: a webhook');
	});
});

describe('agentTurnsAsText', () => {
	it('returns empty string on empty transcript', () => {
		expect(agentTurnsAsText([])).toBe('');
	});

	it('returns the lone narration as plain text when only one turn narrates', () => {
		const transcript: TranscriptTurn[] = [
			{ userMessage: 'build a webhook', steps: [{ kind: 'agent-text', text: 'Added a webhook.' }] },
		];
		expect(agentTurnsAsText(transcript)).toBe('Added a webhook.');
	});

	it('numbers narration by conversation turn, dropping turns with no agent text', () => {
		const transcript: TranscriptTurn[] = [
			{ userMessage: 'build it', steps: [{ kind: 'agent-text', text: 'Added a webhook.' }] },
			{
				userMessage: 'tweak',
				steps: [{ kind: 'tool-call', toolName: 'workflow_builder_build_workflow', args: {} }],
			},
			{ userMessage: 'add a filter', steps: [{ kind: 'agent-text', text: 'Added a filter.' }] },
		];
		// Turn 2 has no narration, so it's skipped — but turn 3 keeps its turn number
		// so each claim still aligns with the user turn that prompted it.
		expect(agentTurnsAsText(transcript)).toBe(
			'Turn 1: Added a webhook.\n\nTurn 3: Added a filter.',
		);
	});
});

describe('conversationUserTurnsAsText', () => {
	it('returns empty string on empty conversation', () => {
		expect(conversationUserTurnsAsText([])).toBe('');
	});

	it('returns empty string when conversation is undefined (replay-seeded case)', () => {
		expect(conversationUserTurnsAsText(undefined)).toBe('');
	});

	it('returns the lone user message as plain text on a single user turn', () => {
		const conversation: ConversationTurn[] = [{ role: 'user', text: 'build a webhook' }];
		expect(conversationUserTurnsAsText(conversation)).toBe('build a webhook');
	});

	it('numbers user turns on multi-turn and drops assistant/empty turns', () => {
		const conversation: ConversationTurn[] = [
			{ role: 'user', text: 'build it' },
			{ role: 'assistant', text: 'what kind?' },
			{ role: 'user', text: '' },
			{ role: 'user', text: 'a webhook' },
		];
		expect(conversationUserTurnsAsText(conversation)).toBe('Turn 1: build it\n\nTurn 2: a webhook');
	});

	it('returns empty string when there are no non-empty user turns', () => {
		const conversation: ConversationTurn[] = [{ role: 'assistant', text: 'hello' }];
		expect(conversationUserTurnsAsText(conversation)).toBe('');
	});

	// The editor hands the agent a resource reference, not text, so the faithful
	// hand-off is `text: '' + attach`. Filtered as empty, it would hand the
	// prompt-aware checks (fulfills-user-request) an EMPTY prompt.
	it('names an attached workflow so a text-less hand-off is not dropped', () => {
		const conversation: ConversationTurn[] = [
			{ role: 'user', text: '', attach: { workflow: 'Batch loop' } },
		];
		expect(conversationUserTurnsAsText(conversation)).toBe('[attached workflow: Batch loop]');
	});

	it('keeps both the attachment and the text when the user typed something', () => {
		const conversation: ConversationTurn[] = [
			{ role: 'user', text: 'why is this failing?', attach: { workflow: 'Batch loop' } },
		];
		expect(conversationUserTurnsAsText(conversation)).toBe(
			'[attached workflow: Batch loop] why is this failing?',
		);
	});

	// `attach.workflow` is an id; the id means nothing to a prompt-aware check, so
	// the note carries the name the seed declares for it (what the live path shows).
	it('names the attachment by the seed workflow name, not its id', () => {
		const conversation: ConversationTurn[] = [
			{ role: 'user', text: '', attach: { workflow: 'wKk3RmT9xQ2bVn7L' } },
		];
		expect(conversationUserTurnsAsText(conversation, seedDeclaring('Batch loop'))).toBe(
			'[attached workflow: Batch loop]',
		);
	});

	it('names an attached Agent by the name declared in its seed config', () => {
		const conversation: ConversationTurn[] = [
			{ role: 'user', text: '', attach: { agent: 'AgentMcpRepairSeed01' } },
		];
		expect(conversationUserTurnsAsText(conversation, seedDeclaringAgent())).toBe(
			'[attached agent: Notion research]',
		);
	});
});

/** An inline seed declaring one workflow under the id the tests attach. */
function seedDeclaring(name: string): CaseSeed {
	return {
		mode: 'inline',
		messages: [
			{
				id: 'm1',
				type: 'llm',
				role: 'user',
				createdAt: '2020-01-01T00:00:00.000Z',
				content: [{ type: 'text', text: 'earlier' }],
			},
		],
		workflows: [{ id: 'wKk3RmT9xQ2bVn7L', name, nodes: [], connections: {} }],
		dataTables: [],
		agents: [],
		folders: [],
		projects: [],
	};
}

function seedDeclaringAgent(): CaseSeed {
	return {
		mode: 'inline',
		messages: [],
		workflows: [],
		dataTables: [],
		folders: [],
		projects: [],
		agents: [
			{
				id: 'AgentMcpRepairSeed01',
				config: {
					name: 'Notion research',
					model: 'anthropic/claude-sonnet-5-5',
					instructions: 'Research company notes.',
				},
			},
		],
	};
}

describe('caseDisplayPrompt', () => {
	it('uses the first authored turn', () => {
		expect(caseDisplayPrompt({ conversation: [{ role: 'user', text: 'build a webhook' }] })).toBe(
			'build a webhook',
		);
	});

	// Without this the report labels, the comparison table and `Running case: ""`
	// all come out empty for the faithful hand-off shape.
	it('names the attachment when the opening turn carries no text', () => {
		expect(
			caseDisplayPrompt({
				conversation: [{ role: 'user', text: '', attach: { workflow: 'wKk3RmT9xQ2bVn7L' } }],
				seed: seedDeclaring('Batch loop'),
			}),
		).toBe('[attached workflow: Batch loop]');
	});

	describe('a direct Agent run, which has no conversation', () => {
		const directRun = { agentRun: {} };

		it('uses the case description', () => {
			expect(
				caseDisplayPrompt({
					...directRun,
					description: 'Quotes the trial price',
					seed: seedDeclaringAgent(),
				}),
			).toBe('Quotes the trial price');
		});

		it('falls back to the name of the Agent under test', () => {
			expect(caseDisplayPrompt({ ...directRun, seed: seedDeclaringAgent() })).toBe(
				'[agent: Notion research]',
			);
		});

		it('names the Agent agentRun.agent picks', () => {
			const seed = seedDeclaringAgent();
			if (seed.mode !== 'inline') throw new Error('inline seed expected');
			const second = {
				...seed.agents[0],
				id: 'AgentBillingSeed0002',
				config: { ...seed.agents[0].config, name: 'Billing' },
			};

			expect(
				caseDisplayPrompt({
					agentRun: { agent: 'AgentBillingSeed0002' },
					seed: { ...seed, agents: [...seed.agents, second] },
				}),
			).toBe('[agent: Billing]');
		});
	});
});

describe('transcriptAsText', () => {
	it('puts a turn heading before the turn, so sessions read as separate threads', () => {
		const transcript: TranscriptTurn[] = [
			{ heading: '## Session 1', userMessage: 'hi', steps: [] },
			{ userMessage: 'still here', steps: [] },
			{ heading: '## Session 2', userMessage: 'back again', steps: [] },
		];
		const lines = transcriptAsText(transcript).split('\n');
		expect(lines.indexOf('## Session 2')).toBe(lines.indexOf('User: back again') - 2);
		expect(lines[0]).toBe('## Session 1');
	});

	it('surfaces tool-call args and result so the judge sees what each call did', () => {
		const transcript: TranscriptTurn[] = [
			{
				userMessage: 'fetch the rows',
				steps: [
					{
						kind: 'tool-call',
						toolName: 'add-nodes',
						args: { nodeType: 'n8n-nodes-base.httpRequest' },
						result: { added: 1 },
					},
				],
			},
		];
		const text = transcriptAsText(transcript);
		expect(text).toContain('Tool: add-nodes');
		expect(text).toContain('n8n-nodes-base.httpRequest');
		expect(text).toContain('"added":1');
	});

	it('prefers the error over the result and caps long fields', () => {
		const transcript: TranscriptTurn[] = [
			{
				steps: [
					{
						kind: 'tool-call',
						toolName: 'httpRequest',
						args: { url: 'x'.repeat(5000) },
						error: 'boom',
					},
				],
			},
		];
		const text = transcriptAsText(transcript);
		expect(text).toContain('error: boom');
		expect(text).not.toContain('result:');
		expect(text).toContain('more chars)');
	});

	it('surfaces the confirmation prompt and the user feedback on a decision', () => {
		const transcript: TranscriptTurn[] = [
			{
				steps: [
					{
						kind: 'confirmation',
						toolName: 'workflow_builder_build_workflow',
						resumeReason: 'approval',
						approved: false,
						message: 'Build this workflow?',
						feedback: 'No — use a Webhook trigger, not a Schedule',
					},
				],
			},
		];
		const text = transcriptAsText(transcript);
		expect(text).toContain('(rejected)');
		expect(text).toContain('prompt: Build this workflow?');
		expect(text).toContain('user feedback: No — use a Webhook trigger, not a Schedule');
	});

	it('surfaces ask_user question types for process expectations', () => {
		const transcript: TranscriptTurn[] = [
			{
				steps: [
					{
						kind: 'ask-user',
						questions: [
							{
								id: 'service',
								question: 'Which service?',
								type: 'single',
								options: ['RocketChat', 'Zulip'],
							},
						],
					},
				],
			},
		];

		expect(transcriptAsText(transcript)).toContain(
			'Q (single): Which service? [RocketChat / Zulip]',
		);
	});

	it('inlines a turn heading with tokens summed across its runs (main + resume)', () => {
		const transcript: TranscriptTurn[] = [
			{
				userMessage: 'build it',
				steps: [{ kind: 'agent-text', text: 'Done.' }],
				runIds: ['run-1', 'run-2'],
			},
		];
		const runDebug: InstanceAiRunDebugResponse[] = [
			{
				threadId: 't1',
				runId: 'run-1',
				startedAt: 0,
				workflowCode: [],
				steps: [{ stepNumber: 0, output: { usage: { inputTokens: 100, outputTokens: 20 } } }],
			},
			{
				threadId: 't1',
				runId: 'run-2',
				startedAt: 1,
				workflowCode: [],
				steps: [{ stepNumber: 0, output: { usage: { inputTokens: 300, outputTokens: 40 } } }],
			},
		];
		const text = transcriptAsText(transcript, runDebug);
		expect(text).toContain('### Turn 1 (2 steps, 400 tokens in, 60 tokens out)');
	});

	it('adds a cached clause to the heading only when the provider reported cache reads', () => {
		const transcript: TranscriptTurn[] = [
			{ userMessage: 'follow-up', steps: [], runIds: ['run-1'] },
			{ userMessage: 'another', steps: [], runIds: ['run-2'] },
		];
		const runDebug: InstanceAiRunDebugResponse[] = [
			{
				threadId: 't1',
				runId: 'run-1',
				startedAt: 0,
				workflowCode: [],
				steps: [
					{
						stepNumber: 0,
						output: {
							usage: {
								inputTokens: 60000,
								outputTokens: 500,
								inputTokenDetails: { cacheReadTokens: 58000, cacheWriteTokens: 0 },
							},
						},
					},
				],
			},
			{
				threadId: 't1',
				runId: 'run-2',
				startedAt: 1,
				workflowCode: [],
				steps: [{ stepNumber: 0, output: { usage: { inputTokens: 900, outputTokens: 30 } } }],
			},
		];
		const text = transcriptAsText(transcript, runDebug);
		expect(text).toContain('### Turn 1 (1 step, 60000 tokens in [58000 cached], 500 tokens out)');
		// No cache reads reported for run-2 — no clause, rather than "[0 cached]".
		expect(text).toContain('### Turn 2 (1 step, 900 tokens in, 30 tokens out)');
	});

	it('leaves the heading plain when no run-debug matches the turn', () => {
		const transcript: TranscriptTurn[] = [
			{ userMessage: 'build it', steps: [{ kind: 'agent-text', text: 'Done.' }] },
		];
		expect(transcriptAsText(transcript)).toContain('### Turn 1\n');
	});
});

describe('perTurnToolCallCounts', () => {
	it('counts each tool per turn and omits turns with no tool calls', () => {
		const transcript: TranscriptTurn[] = [
			{ userMessage: 'go', steps: [{ kind: 'agent-text', text: 'ok' }] },
			{
				steps: [
					{ kind: 'tool-call', toolName: 'workflow_builder_build_workflow' },
					{ kind: 'tool-call', toolName: 'workflow_builder_build_workflow' },
					{ kind: 'tool-call', toolName: 'add-nodes' },
				],
			},
			{ steps: [{ kind: 'tool-call', toolName: 'workflow_builder_build_workflow' }] },
		];
		expect(perTurnToolCallCounts(transcript)).toBe(
			'Turn 2: workflow_builder_build_workflow×2, add-nodes×1\nTurn 3: workflow_builder_build_workflow×1',
		);
	});

	it('returns a sentinel when no turn called a tool', () => {
		expect(perTurnToolCallCounts([{ steps: [{ kind: 'agent-text', text: 'hi' }] }])).toBe(
			'(no tool calls in any turn)',
		);
	});
});

describe('lastAgentText', () => {
	it('returns the most recent turn agent narration, skipping trailing turns with none', () => {
		expect(lastAgentText([])).toBe('');
		const transcript: TranscriptTurn[] = [
			{ steps: [{ kind: 'agent-text', text: 'first' }], seeded: true },
			{ steps: [{ kind: 'agent-text', text: 'latest' }], seeded: true },
			// Live turn that produced no narration (the no-op fallback case).
			{ userMessage: 'and now?', steps: [] },
		];
		expect(lastAgentText(transcript)).toBe('latest');
	});

	// An analysis case lost a legitimate green here: the agent's closing
	// "which should I build?" sat past a 2000-char cut while the stored
	// transcript held it in full, so the judge graded an answer that had no
	// ask in it. Narration is what process expectations read; tool payloads
	// are what cost tokens.
	it('keeps a long assistant answer whole while still capping tool payloads', () => {
		const answer = `${'a'.repeat(2400)} SO WHICH ONE SHOULD I BUILD?`;
		const transcript: TranscriptTurn[] = [
			{
				userMessage: 'analyse this',
				steps: [
					{ kind: 'agent-text', text: answer },
					{
						kind: 'tool-call',
						toolName: 'workflow-connections',
						args: {},
						result: { blob: 'z'.repeat(9000) },
					},
				],
			},
		];
		const text = transcriptAsText(transcript);

		expect(text).toContain('SO WHICH ONE SHOULD I BUILD?');
		expect(text).toContain('more chars');
		expect(text.length).toBeLessThan(answer.length + 6000);
	});
});

describe('usageTokens', () => {
	it('reads cache tokens from the AI SDK details when present', () => {
		expect(
			usageTokens({
				inputTokens: 100,
				outputTokens: 5,
				inputTokenDetails: { cacheReadTokens: 80, cacheWriteTokens: 10 },
			}),
		).toEqual({ input: 100, output: 5, cacheRead: 80, cacheWrite: 10 });
	});

	it("falls back to OpenAI's cachedPromptTokens, the way toTokenUsage does", () => {
		// OpenAI reports cache hits only through provider metadata; without this the
		// judge reads "0 tokens read" on a run that cached most of its prompt.
		expect(
			usageTokens({ inputTokens: 100, outputTokens: 5 }, { openai: { cachedPromptTokens: 80 } }),
		).toEqual({ input: 100, output: 5, cacheRead: 80, cacheWrite: 0 });
	});

	it('prefers the SDK details over the provider fallback', () => {
		expect(
			usageTokens(
				{ inputTokens: 100, outputTokens: 5, inputTokenDetails: { cacheReadTokens: 30 } },
				{ openai: { cachedPromptTokens: 80 } },
			).cacheRead,
		).toBe(30);
	});
});

describe('turn labels with background wakes', () => {
	const transcript: TranscriptTurn[] = [
		{
			userMessage: 'research Bend',
			steps: [
				{ kind: 'tool-call', toolName: 'delegate_subagent' },
				{ kind: 'agent-text', text: 'Research started.' },
			],
		},
		{
			heading: 'Background jobs settled.',
			backgroundWake: true,
			steps: [
				{ kind: 'tool-call', toolName: 'update_plan' },
				{ kind: 'agent-text', text: 'Final report.' },
			],
		},
		{ userMessage: 'thanks', steps: [{ kind: 'agent-text', text: 'You are welcome.' }] },
	];

	it('gives a wake the number of the user turn it follows', () => {
		const headings = transcriptAsText(transcript)
			.split('\n')
			.filter((line) => line.startsWith('### '));
		expect(headings).toEqual(['### Turn 1', '### Turn 1, background wake', '### Turn 2']);
	});

	it('labels agent narration and tool counts the same way', () => {
		expect(agentTurnsAsText(transcript)).toBe(
			'Turn 1: Research started.\n\nTurn 1, background wake: Final report.\n\nTurn 2: You are welcome.',
		);
		expect(perTurnToolCallCounts(transcript)).toBe(
			'Turn 1: delegate_subagent×1\nTurn 1, background wake: update_plan×1',
		);
	});
});

/**
 * The engine section exists only with the `engine-v2` module. Without the module, the
 * prompt must stay byte-identical, so instances without v2 keep their prompt cache.
 */

import { getEngineV2BuildRules } from '@n8n/workflow-sdk/prompts/sdk-reference';

import { getSystemPrompt } from '../system-prompt';
import {
	getSelfHealingWorkflowEngineSection,
	getWorkflowEngineSection,
} from '../workflow-engine-prompt';

describe('getSystemPrompt — workflow engine', () => {
	it('does not change the prompt without the engine-v2 module', () => {
		const withoutSetup = getSystemPrompt({ projectId: 'p1' });

		expect(
			getSystemPrompt({
				projectId: 'p1',
				engineSetup: { engineV2Available: false, newWorkflowEngine: 'v1' },
			}),
		).toBe(withoutSetup);
		expect(withoutSetup).not.toContain('## Workflow Engine');
		expect(withoutSetup).not.toContain('engineType');
	});

	it('adds the engine section with v1 as the default for new workflows', () => {
		const prompt = getSystemPrompt({
			engineSetup: { engineV2Available: true, newWorkflowEngine: 'v1' },
		});

		expect(prompt).toContain('## Workflow Engine');
		expect(prompt).toContain('New workflows run on engine v1 by default.');
		expect(prompt).toContain('Keep an existing workflow on its engine.');
		expect(prompt).toContain(
			'Do not set `engineType` on a new workflow, unless the user asks for an engine or the workflow is the error workflow of a v2 workflow.',
		);
		// A new workflow already gets v1, so the prompt does not tell the model to opt out.
		expect(prompt).not.toContain("`workflow('id', 'Name', { engineType: 'v1' })`");
		expect(prompt).toContain('ask the user before you move it to engine v1');
		expect(prompt).toContain(getEngineV2BuildRules());
	});

	it('adds the engine section with v2 as the default for new workflows', () => {
		const prompt = getSystemPrompt({
			engineSetup: { engineV2Available: true, newWorkflowEngine: 'v2' },
		});

		expect(prompt).toContain('New workflows run on engine v2 by default.');
		expect(prompt).toContain('Execute Once (`executeOnce`) on a Loop Over Items node');
		expect(prompt).toContain("`onError: 'continueRegularOutput'` is v2-safe");
		expect(prompt).toContain('`n8n-nodes-base.formTrigger`');
		expect(prompt).toContain('every node whose type starts with `@n8n/n8n-nodes-langchain.`');
		expect(prompt).toContain('ask the user before you move it to engine v1');
	});

	it('lets a new workflow on a v2 default opt out to engine v1', () => {
		const prompt = getSystemPrompt({
			engineSetup: { engineV2Available: true, newWorkflowEngine: 'v2' },
		});

		// The rule against `engineType` on a new workflow must allow the v1 opt-out.
		expect(prompt).toContain(
			'Do not set `engineType` on a new workflow, unless the user asks for an engine or the workflow needs engine v1.',
		);
		expect(prompt).toContain("`workflow('id', 'Name', { engineType: 'v1' })`");
	});

	it.each(['v1', 'v2'] as const)(
		'requires an error workflow on engine v2 for a v2 workflow with %s as the default',
		(newWorkflowEngine) => {
			const prompt = getSystemPrompt({
				engineSetup: { engineV2Available: true, newWorkflowEngine },
			});

			expect(prompt).toContain(
				'A workflow on engine v2 can only use an error workflow that runs on engine v2.',
			);
			expect(prompt).not.toContain('engine v2 does not support error workflows');
		},
	);

	it('opts a new error workflow of a v2 workflow in to engine v2 on a v1 default', () => {
		const onV1Default = getSystemPrompt({
			engineSetup: { engineV2Available: true, newWorkflowEngine: 'v1' },
		});
		const onV2Default = getSystemPrompt({
			engineSetup: { engineV2Available: true, newWorkflowEngine: 'v2' },
		});
		const optIn = "For that error workflow, set `engineType: 'v2'` in its `workflow()` settings.";

		expect(onV1Default).toContain(optIn);
		// A new workflow already gets v2, so the prompt does not tell the model to opt in.
		expect(onV2Default).not.toContain(optIn);
	});

	it.each(['v1', 'v2'] as const)(
		'keeps the engine out of user-facing text with %s as the default',
		(newWorkflowEngine) => {
			const section = getWorkflowEngineSection({ engineV2Available: true, newWorkflowEngine });

			expect(section).toContain('### Talking to the user about engines');
			expect(section).toContain(
				'Do not mention engine v1, engine v2, `engineType` or `targetEngine` in your replies',
			);
			expect(section).not.toContain('tell the user why');
		},
	);

	it('changes nothing else in the prompt', () => {
		const engineSetup = { engineV2Available: true, newWorkflowEngine: 'v2' } as const;
		const withEngine = getSystemPrompt({ engineSetup });

		expect(withEngine.replace(getWorkflowEngineSection(engineSetup), '')).toBe(getSystemPrompt({}));
	});
});

describe('getSelfHealingWorkflowEngineSection', () => {
	it.each([undefined, { engineV2Available: false, newWorkflowEngine: 'v1' } as const])(
		'is empty without the engine-v2 module (%p)',
		(engineSetup) => {
			expect(getSelfHealingWorkflowEngineSection(engineSetup)).toBe('');
		},
	);

	it.each(['v1', 'v2'] as const)(
		'keeps each workflow on its engine with %s as the default',
		(newWorkflowEngine) => {
			const section = getSelfHealingWorkflowEngineSection({
				engineV2Available: true,
				newWorkflowEngine,
			});

			expect(section).toContain('## Workflow Engine');
			expect(section).toContain('Do not add, change or remove `engineType`.');
			expect(section).toContain('`verify_candidate` is the build check');
			expect(section).toContain('Use `needs_you`');
			expect(section).toContain(getEngineV2BuildRules());
			// The agent works without a user and does not create workflows.
			expect(section).not.toContain('New workflows run on engine');
			expect(section).not.toContain('ask the user');
		},
	);
});

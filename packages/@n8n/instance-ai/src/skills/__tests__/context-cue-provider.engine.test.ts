import { type ContextCueSet, createContextCueProvider } from '@n8n/agents';

import { createInstanceAiContextCueProvider, getInstanceAiContextCueSets } from '../context-cues';
import { POST_BUILD_FLOW_CUES } from '../context-cues/post-build-flow.cues';
import {
	getWorkflowBuilderCues,
	WORKFLOW_BUILDER_CUES,
} from '../context-cues/workflow-builder.cues';

vi.mock('@n8n/agents', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/agents')>()),
	createContextCueProvider: vi.fn(() => vi.fn()),
}));

const engineSetup = { engineV2Available: true, newWorkflowEngine: 'v2' } as const;

function errorWorkflowCue(sets: readonly ContextCueSet[]) {
	return sets
		.find((set) => set.id === POST_BUILD_FLOW_CUES.id)
		?.cues.find((cue) => cue.id === 'error-workflow-opt-in');
}

describe('createInstanceAiContextCueProvider — workflow engine', () => {
	beforeEach(() => vi.mocked(createContextCueProvider).mockClear());

	it('gives the provider the v1 cues without the engine-v2 module', () => {
		createInstanceAiContextCueProvider();

		const { sets } = vi.mocked(createContextCueProvider).mock.calls[0][0];
		expect(sets).toEqual(getInstanceAiContextCueSets());
		expect(sets[0]).toBe(WORKFLOW_BUILDER_CUES);
		expect(sets[2]).toBe(POST_BUILD_FLOW_CUES);
		expect(errorWorkflowCue(sets)?.phase).toBeUndefined();
	});

	it('gives the provider the engine-aware cues with the engine-v2 module', () => {
		createInstanceAiContextCueProvider(engineSetup);

		const { sets } = vi.mocked(createContextCueProvider).mock.calls[0][0];
		expect(sets[0]).toBe(getWorkflowBuilderCues(engineSetup));
		expect(sets[0].cues.find((cue) => cue.id === 'on-error-one-handler')?.text).toContain(
			'On engine v2:',
		);
		expect(sets[2]).toBe(POST_BUILD_FLOW_CUES);
	});

	it.each(['v1', 'v2'] as const)(
		'offers an error workflow after every build with the module and %s as the default',
		(newWorkflowEngine) => {
			const sets = getInstanceAiContextCueSets({ engineV2Available: true, newWorkflowEngine });

			const cue = errorWorkflowCue(sets);

			expect(sets[2]).toBe(POST_BUILD_FLOW_CUES);
			expect(cue).toBeDefined();
			expect(cue?.phase).toBeUndefined();
		},
	);
});

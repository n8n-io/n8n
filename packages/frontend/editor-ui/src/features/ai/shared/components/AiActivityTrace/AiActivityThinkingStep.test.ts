import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import { ThinkingStreamsProgressKey } from '../../composables/useThinkingWords';
import AiActivityThinkingStep from './AiActivityThinkingStep.vue';

const draftPreviewEnabled = ref(true);

const renderComponent = createComponentRenderer(AiActivityThinkingStep, {
	global: { provide: { [ThinkingStreamsProgressKey]: draftPreviewEnabled } },
});

describe('AiActivityThinkingStep', () => {
	beforeEach(() => {
		createTestingPinia();
	});

	afterEach(() => {
		vi.useRealTimers();
		draftPreviewEnabled.value = true;
	});

	it('shows a thinking word, not the trace text, while active', () => {
		const { getByTestId } = renderComponent({
			props: {
				active: true,
				segments: [{ content: 'Planning the response for the user. Then' }],
			},
		});

		expect(getByTestId('ai-thinking-step')).not.toHaveTextContent('Planning the response');
	});

	it('shows the idle label before the trace has text', () => {
		const { getByTestId } = renderComponent({
			props: { active: true, segments: [], idleLabel: 'Joining the dots' },
		});

		expect(getByTestId('ai-thinking-step')).toHaveTextContent('Joining the dots');
	});

	it('updates a streamed activity label in place', async () => {
		const { getAllByTestId, getByTestId, rerender } = renderComponent({
			props: { active: true, segments: [], activityLabel: "I'll" },
		});
		const labelElement = getByTestId('ai-thinking-step-label');

		await rerender({ activityLabel: "I'll pull" });
		await rerender({ activityLabel: "I'll pull up the skill" });

		expect(getAllByTestId('ai-thinking-step-label')).toHaveLength(1);
		expect(getByTestId('ai-thinking-step-label')).toBe(labelElement);
		expect(labelElement).toHaveTextContent("I'll pull up the skill");
	});

	it('shows the elapsed time after the label while active', async () => {
		vi.useFakeTimers();
		const { getByTestId } = renderComponent({
			props: { active: true, segments: [{ content: 'Reading the workflow nodes.' }] },
		});

		vi.advanceTimersByTime(72_000);
		await nextTick();

		expect(getByTestId('ai-activity-step-meta')).toHaveTextContent('1m 12s');
	});

	it('reads "Thought" when done', () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: { active: false, segments: [{ content: 'Done.' }] },
		});

		expect(getByTestId('ai-thinking-step-label')).toHaveTextContent(/^Thought$/);
		expect(queryByTestId('ai-activity-step-meta')).toBeNull();
	});

	it('reads "Thinking…" and then "Thought" for the draft workflow preview control group', async () => {
		draftPreviewEnabled.value = false;
		const { getByTestId, queryByTestId, rerender } = renderComponent({
			props: { active: true, segments: [], idleLabel: 'Joining the dots' },
		});

		expect(getByTestId('ai-thinking-step')).toHaveTextContent('Thinking…');
		expect(queryByTestId('ai-activity-step-meta')).toBeNull();

		await rerender({ active: false });

		expect(getByTestId('ai-thinking-step-label')).toHaveTextContent(/^Thought$/);
	});

	it('does not run a timer for the simple label', () => {
		draftPreviewEnabled.value = false;
		const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
		renderComponent({ props: { active: true, segments: [{ content: 'Reading.' }] } });

		expect(setIntervalSpy).not.toHaveBeenCalledWith(expect.any(Function), 1000);
		setIntervalSpy.mockRestore();
	});

	it('keeps a caller activity label for the draft workflow preview control group', () => {
		draftPreviewEnabled.value = false;
		const { getByTestId } = renderComponent({
			props: { active: true, segments: [], activityLabel: 'Preparing your first question' },
		});

		expect(getByTestId('ai-thinking-step')).toHaveTextContent('Preparing your first question');
	});

	it('says that it waits for input and hides the timer', () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: { active: true, awaitingInput: true, segments: [{ content: 'Asking.' }] },
		});

		expect(getByTestId('ai-thinking-step')).toHaveTextContent('Waiting for your input');
		expect(queryByTestId('ai-activity-step-meta')).toBeNull();
	});

	it('shows the segments as plain text when expanded, without empty segments', async () => {
		const { getByRole, getAllByTestId } = renderComponent({
			props: {
				active: false,
				segments: [{ content: 'First thought.' }, { content: '  ' }, { content: 'Second.' }],
			},
		});

		await userEvent.click(getByRole('button', { name: /Thought/ }));

		expect(
			getAllByTestId('ai-thinking-step-segment').map((node) => node.textContent?.trim()),
		).toEqual(['First thought.', 'Second.']);
	});
});

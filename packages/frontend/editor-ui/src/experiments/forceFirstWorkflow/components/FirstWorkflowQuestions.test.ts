import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';

import type { QuestionAnswer, QuestionId } from '../questions';
import FirstWorkflowQuestions from './FirstWorkflowQuestions.vue';

const renderComponent = createComponentRenderer(FirstWorkflowQuestions);

function renderCard(props: {
	questionId: QuestionId;
	answers?: Partial<Record<QuestionId, QuestionAnswer>>;
	reachable?: number;
}) {
	return renderComponent({
		props: { answers: {}, reachable: 0, ...props },
		pinia: createTestingPinia(),
	});
}

/** The card shows the answer for a moment, and then reports it. */
const answered = (emitted: ReturnType<typeof renderCard>['emitted']) => async () =>
	expect(emitted('answer')).toBeTruthy();

describe('FirstWorkflowQuestions', () => {
	it('shows the question and the progress', () => {
		const { getByRole, getByText } = renderCard({ questionId: 'provider' });

		expect(getByText('Which email do you use?')).toBeInTheDocument();
		expect(getByRole('navigation', { name: 'Question 3 of 3' })).toBeInTheDocument();
	});

	it('introduces the questions on the first one only', () => {
		const first = renderCard({ questionId: 'format' });
		expect(first.getByText(/A few quick questions/)).toBeInTheDocument();
		first.unmount();

		const second = renderCard({ questionId: 'provider' });
		expect(second.queryByText(/A few quick questions/)).not.toBeInTheDocument();
	});

	it('answers as soon as the user picks an option', async () => {
		const { getByTestId, emitted } = renderCard({ questionId: 'provider' });

		await fireEvent.click(getByTestId('first-workflow-option-outlook'));

		await waitFor(answered(emitted));
		expect(emitted('answer')).toEqual([[{ id: 'provider', value: 'outlook' }]]);
	});

	it('answers with the key of the option', async () => {
		const { emitted } = renderCard({ questionId: 'format' });
		vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
			{},
		] as unknown as DOMRectList);

		await fireEvent.keyDown(document.body, { key: '2' });

		await waitFor(answered(emitted));
		expect(emitted('answer')).toEqual([[{ id: 'format', value: 'bullets' }]]);
		vi.restoreAllMocks();
	});

	it('reports one answer, however often the user picks', async () => {
		const { getByTestId, emitted } = renderCard({ questionId: 'provider' });

		await fireEvent.click(getByTestId('first-workflow-option-gmail'));
		await fireEvent.click(getByTestId('first-workflow-option-outlook'));

		await waitFor(answered(emitted));
		expect(emitted('answer')).toEqual([[{ id: 'provider', value: 'gmail' }]]);
	});

	it('shows the earlier answer as chosen', () => {
		const { getByTestId } = renderCard({
			questionId: 'format',
			answers: { format: { id: 'format', value: 'briefing' } },
		});

		expect(getByTestId('first-workflow-option-briefing')).toHaveAttribute('aria-pressed', 'true');
		expect(getByTestId('first-workflow-option-priority')).toHaveAttribute('aria-pressed', 'false');
	});

	describe('the preview', () => {
		it('stays empty until the user has answered', () => {
			const { getAllByText } = renderCard({ questionId: 'schedule' });

			expect(getAllByText('Not chosen yet')).toHaveLength(3);
		});

		it('fills in with the answers, and with the option that was just picked', async () => {
			const { getByTestId, getByText } = renderCard({
				questionId: 'provider',
				answers: {
					format: { id: 'format', value: 'priority' },
					schedule: { id: 'schedule', hour: 18, minute: 0, weekdaysOnly: true },
				},
				reachable: 1,
			});

			expect(getByText(/6:00 PM, Weekdays only/)).toBeInTheDocument();
			expect(getByText('Grouped by priority', { selector: '[title]' })).toBeInTheDocument();

			await fireEvent.click(getByTestId('first-workflow-option-outlook'));

			expect(getByText('Outlook', { selector: '[title]' })).toBeInTheDocument();
		});
	});

	describe('the steps', () => {
		it('only lets the user go to the questions that they can come back to', () => {
			const { getByTestId } = renderCard({
				questionId: 'provider',
				answers: {
					format: { id: 'format', value: 'priority' },
					schedule: { id: 'schedule', hour: 8, minute: 0, weekdaysOnly: false },
				},
				reachable: 1,
			});

			expect(getByTestId('first-workflow-step-1')).toBeEnabled();
			expect(getByTestId('first-workflow-step-2')).toBeEnabled();
			// This is the question on screen.
			expect(getByTestId('first-workflow-step-3')).toBeDisabled();
		});

		it('goes to an earlier question', async () => {
			const { getByTestId, emitted } = renderCard({
				questionId: 'provider',
				answers: {
					format: { id: 'format', value: 'priority' },
					schedule: { id: 'schedule', hour: 8, minute: 0, weekdaysOnly: false },
				},
				reachable: 1,
			});

			await fireEvent.click(getByTestId('first-workflow-step-1'));

			expect(emitted('visit')).toEqual([[0]]);
		});

		it('does not go to a question that has no answer yet', async () => {
			const { getByTestId } = renderCard({ questionId: 'schedule', reachable: 0 });

			expect(getByTestId('first-workflow-step-2')).toBeDisabled();
			expect(getByTestId('first-workflow-step-3')).toBeDisabled();
		});
	});

	describe('the schedule', () => {
		it('answers with the time that the user picks, every day by default', async () => {
			const { getByTestId, emitted } = renderCard({ questionId: 'schedule' });

			await fireEvent.click(getByTestId('first-workflow-time-18-0'));

			await waitFor(answered(emitted));
			expect(emitted('answer')).toEqual([
				[{ id: 'schedule', hour: 18, minute: 0, weekdaysOnly: false }],
			]);
		});

		it('answers with weekdays when the user chose them first', async () => {
			const { getByTestId, emitted } = renderCard({ questionId: 'schedule' });

			await fireEvent.click(getByTestId('first-workflow-repeat-weekdays'));
			await fireEvent.click(getByTestId('first-workflow-time-8-0'));

			await waitFor(answered(emitted));
			expect(emitted('answer')).toEqual([
				[{ id: 'schedule', hour: 8, minute: 0, weekdaysOnly: true }],
			]);
		});

		it('answers with a custom time, once the user has entered one', async () => {
			const { getByTestId, queryByTestId, emitted } = renderCard({ questionId: 'schedule' });
			expect(queryByTestId('first-workflow-custom-time-next')).not.toBeInTheDocument();

			await fireEvent.update(getByTestId('first-workflow-custom-time-input'), '07:45');
			await fireEvent.click(getByTestId('first-workflow-custom-time-next'));

			await waitFor(answered(emitted));
			expect(emitted('answer')).toEqual([
				[{ id: 'schedule', hour: 7, minute: 45, weekdaysOnly: false }],
			]);
		});

		it('opens on an earlier custom time and cadence', () => {
			const { getByTestId } = renderCard({
				questionId: 'schedule',
				answers: { schedule: { id: 'schedule', hour: 7, minute: 45, weekdaysOnly: true } },
			});

			expect(getByTestId('first-workflow-custom-time-input')).toHaveValue('07:45');
			expect(getByTestId('first-workflow-repeat-weekdays')).toHaveAttribute('aria-checked', 'true');
		});

		describe('the cadence of an answered question', () => {
			const earlier = { id: 'schedule', hour: 18, minute: 0, weekdaysOnly: false } as const;

			it('changes the answer at once, and keeps the time', async () => {
				const { getByTestId, emitted } = renderCard({
					questionId: 'schedule',
					answers: { schedule: earlier },
				});

				await fireEvent.click(getByTestId('first-workflow-repeat-weekdays'));

				await waitFor(answered(emitted));
				expect(emitted('answer')).toEqual([
					[{ id: 'schedule', hour: 18, minute: 0, weekdaysOnly: true }],
				]);
			});

			it('keeps a custom time when the cadence changes', async () => {
				const { getByTestId, emitted } = renderCard({
					questionId: 'schedule',
					answers: { schedule: { id: 'schedule', hour: 7, minute: 45, weekdaysOnly: false } },
				});

				await fireEvent.click(getByTestId('first-workflow-repeat-weekdays'));

				await waitFor(answered(emitted));
				expect(emitted('answer')).toEqual([
					[{ id: 'schedule', hour: 7, minute: 45, weekdaysOnly: true }],
				]);
			});

			it('does not answer again when the user picks the cadence that is chosen already', async () => {
				const { getByTestId, emitted } = renderCard({
					questionId: 'schedule',
					answers: { schedule: earlier },
				});

				await fireEvent.click(getByTestId('first-workflow-repeat-every-day'));

				expect(emitted('answer')).toBeUndefined();
			});

			it('waits for a time when there is no answer yet', async () => {
				const { getByTestId, emitted } = renderCard({ questionId: 'schedule' });

				await fireEvent.click(getByTestId('first-workflow-repeat-weekdays'));

				expect(emitted('answer')).toBeUndefined();
				expect(getByTestId('first-workflow-repeat-weekdays')).toHaveAttribute(
					'aria-checked',
					'true',
				);
			});
		});
	});
});

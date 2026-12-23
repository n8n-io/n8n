import { createComponentRenderer } from '@/__tests__/render';
import userEvent from '@testing-library/user-event';
import { reactive } from 'vue';
import MicroSurveyCard from './MicroSurveyCard.vue';

type Step = Record<string, unknown> & { type: 'scale' | 'text' | 'choice' | 'call' | 'link' };

const store = vi.hoisted(() => ({
	state: null as null | {
		activeSurvey: unknown;
		stage: string;
		stepIndex: number;
		currentStep: Step | null;
		isLastStep: boolean;
		interact: ReturnType<typeof vi.fn>;
		respond: ReturnType<typeof vi.fn>;
		respondChoice: ReturnType<typeof vi.fn>;
		submitText: ReturnType<typeof vi.fn>;
		skipStep: ReturnType<typeof vi.fn>;
		linkOpened: ReturnType<typeof vi.fn>;
		optOut: ReturnType<typeof vi.fn>;
		dismiss: ReturnType<typeof vi.fn>;
	},
}));

vi.mock('@/experiments/microSurveys/stores/microSurveys.store', () => ({
	useMicroSurveysStore: () => store.state,
}));

const scaleStep: Step = {
	type: 'scale',
	question: 'How easy was it to publish this workflow?',
	start: 1,
	scale: 5,
	lowLabel: 'Hard',
	highLabel: 'Easy',
};
const textStep: Step = {
	type: 'text',
	question: 'What made it hard?',
	placeholder: 'Tell us what happened',
	required: false,
};
const callStep: Step = { type: 'call', url: 'https://calendly.com/acme/20min' };

const survey = {
	id: 'publish-ease-1',
	trigger: 'workflow_published',
	sender: 'research',
	delayMs: 0,
	steps: [scaleStep, textStep, callStep],
};

const renderComponent = createComponentRenderer(MicroSurveyCard);

function showStep(step: Step, isLastStep = false) {
	store.state!.stage = 'step';
	store.state!.currentStep = step;
	store.state!.isLastStep = isLastStep;
}

describe('MicroSurveyCard', () => {
	beforeEach(() => {
		store.state = reactive({
			activeSurvey: survey,
			stage: 'step',
			stepIndex: 0,
			currentStep: scaleStep,
			isLastStep: false,
			interact: vi.fn(),
			respond: vi.fn(),
			respondChoice: vi.fn(),
			submitText: vi.fn(),
			skipStep: vi.fn(),
			linkOpened: vi.fn(),
			optOut: vi.fn(),
			dismiss: vi.fn(),
		});
	});

	it('shows the first question straight away, without taking focus', async () => {
		const { getByTestId, getByText } = renderComponent();

		expect(getByText('How easy was it to publish this workflow?')).toBeInTheDocument();
		expect(getByText('Hard')).toBeInTheDocument();
		expect(document.activeElement).not.toBe(getByTestId('micro-survey-score-1'));

		await userEvent.click(getByTestId('micro-survey-score-3'));
		expect(store.state!.respond).toHaveBeenCalledWith(3);
		expect(store.state!.interact).toHaveBeenCalled();
	});

	it('moves focus to the next step once the user answers', async () => {
		const { container } = renderComponent();

		store.state!.stepIndex = 1;
		showStep(textStep);

		await vi.waitFor(() =>
			expect(document.activeElement).toBe(container.querySelector('textarea')),
		);
	});

	it('shows the thanks text the survey sets', () => {
		store.state!.activeSurvey = { ...survey, thanks: 'Gracias!' };
		store.state!.stage = 'thanks';
		store.state!.currentStep = null;
		const { getByText } = renderComponent();

		expect(getByText('Gracias!')).toBeInTheDocument();
	});

	it('shows the opt-out and the privacy policy on every step', () => {
		showStep(scaleStep);
		const { getByTestId } = renderComponent();

		expect(getByTestId('micro-survey-opt-out')).toHaveTextContent('Stop research messages');
		const privacy = getByTestId('micro-survey-privacy-policy');
		expect(privacy).toHaveTextContent('Privacy policy');
		expect(privacy).toHaveAttribute('href', 'https://n8n.io/legal/privacy');
		expect(privacy).toHaveAttribute('target', '_blank');
	});

	it('asks for no personal data under the answer box, and links the hint to it', () => {
		showStep(textStep);
		const { getByTestId } = renderComponent();

		const hint = getByTestId('micro-survey-feedback-hint');
		expect(hint).toHaveTextContent("Please don't include personal or sensitive information");
		expect(getByTestId('micro-survey-feedback')).toHaveAttribute('aria-describedby', hint.id);
	});

	it('lets the user skip an optional open question, and says Next when more steps follow', async () => {
		showStep(textStep);
		const { getByTestId, getByPlaceholderText } = renderComponent();

		expect(getByTestId('micro-survey-send')).toHaveTextContent('Next');

		await userEvent.click(getByTestId('micro-survey-skip'));
		expect(store.state!.skipStep).toHaveBeenCalled();

		await userEvent.type(getByPlaceholderText('Tell us what happened'), 'Credentials');
		await userEvent.click(getByTestId('micro-survey-send'));
		expect(store.state!.submitText).toHaveBeenCalledWith('Credentials');
	});

	it('hides Skip on a required question and says Send on the last step', () => {
		showStep({ ...textStep, required: true }, true);
		const { getByTestId, queryByTestId } = renderComponent();

		expect(queryByTestId('micro-survey-skip')).not.toBeInTheDocument();
		expect(getByTestId('micro-survey-send')).toHaveTextContent('Send');
	});

	it('says what is missing when the user sends an empty answer, and moves focus to the answer box', async () => {
		showStep(textStep);
		const { getByTestId, queryByTestId, getByPlaceholderText } = renderComponent();
		const answerBox = getByPlaceholderText('Tell us what happened');

		await userEvent.type(answerBox, '   ');
		await userEvent.click(getByTestId('micro-survey-send'));

		const missing = getByTestId('micro-survey-missing-answer');
		expect(missing).toHaveTextContent('Write an answer first.');
		expect(store.state!.submitText).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(answerBox);
		expect(getByTestId('micro-survey-feedback')).toHaveAttribute('aria-invalid', 'true');
		expect(getByTestId('micro-survey-feedback')).toHaveAttribute(
			'aria-describedby',
			`${missing.id} ${getByTestId('micro-survey-feedback-hint').id}`,
		);

		await userEvent.type(answerBox, 'Credentials');
		expect(queryByTestId('micro-survey-missing-answer')).not.toBeInTheDocument();
		expect(getByTestId('micro-survey-feedback')).not.toHaveAttribute('aria-invalid');
	});

	it('clears the missing answer message on the next step', async () => {
		showStep(textStep);
		const { getByTestId, queryByTestId } = renderComponent();

		await userEvent.click(getByTestId('micro-survey-send'));
		expect(getByTestId('micro-survey-missing-answer')).toBeInTheDocument();

		store.state!.stepIndex = 2;
		showStep({ ...textStep, question: 'Anything else?' });
		await vi.waitFor(() =>
			expect(queryByTestId('micro-survey-missing-answer')).not.toBeInTheDocument(),
		);
	});

	it('puts Skip before Send, so the main button is last in the row', () => {
		showStep(textStep);
		const { getByTestId } = renderComponent();

		expect(
			getByTestId('micro-survey-skip').compareDocumentPosition(getByTestId('micro-survey-send')),
		).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
	});

	it('offers a call with only a heading and a button when the survey sets no text', async () => {
		showStep(callStep, true);
		const { getByTestId, getByText, queryByTestId } = renderComponent();

		expect(getByText('Want to talk it through with us?')).toBeInTheDocument();
		expect(queryByTestId('micro-survey-call-body')).not.toBeInTheDocument();
		expect(getByTestId('micro-survey-link')).toHaveTextContent('Pick a time');
	});

	describe('link of a call or link step', () => {
		// The test page cannot leave, so stop the browser from following the link.
		function stopNavigation(event: Event) {
			event.preventDefault();
		}
		beforeEach(() => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			document.addEventListener('click', stopNavigation);
		});
		afterEach(() => {
			document.removeEventListener('click', stopNavigation);
			vi.useRealTimers();
		});

		it('is a real link that opens in a new tab', () => {
			showStep(callStep, true);
			const link = renderComponent().getByTestId('micro-survey-link');

			expect(link.tagName).toBe('A');
			expect(link).toHaveAttribute('href', 'https://calendly.com/acme/20min');
			expect(link).toHaveAttribute('target', '_blank');
			expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
		});

		it('moves on only after the browser follows the link', () => {
			showStep(callStep, true);
			const { getByTestId } = renderComponent();

			// A plain click, so no fake time passes during it.
			getByTestId('micro-survey-link').click();
			expect(store.state!.linkOpened).not.toHaveBeenCalled();
			vi.advanceTimersByTime(0);
			expect(store.state!.linkOpened).toHaveBeenCalledTimes(1);
		});

		it('counts a middle-click, but not a right-click', async () => {
			showStep(callStep, true);
			const { getByTestId } = renderComponent();
			const link = getByTestId('micro-survey-link');

			link.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 2 }));
			vi.advanceTimersByTime(0);
			expect(store.state!.linkOpened).not.toHaveBeenCalled();

			link.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 }));
			vi.advanceTimersByTime(0);
			expect(store.state!.linkOpened).toHaveBeenCalledTimes(1);
		});
	});

	it('shows the call text the survey sets, and nothing more', () => {
		showStep(
			{
				...callStep,
				question: 'Got 20 minutes?',
				body: 'We pay $50 for your time.',
				buttonLabel: 'Book an interview',
			},
			true,
		);
		const { getByTestId, getByText } = renderComponent();

		expect(getByText('Got 20 minutes?')).toBeInTheDocument();
		expect(getByTestId('micro-survey-call-body')).toHaveTextContent(
			/^We pay \$50 for your time\.$/,
		);
		expect(getByTestId('micro-survey-link')).toHaveTextContent('Book an interview');
	});

	it('shows an announcement with its own text and a link button', async () => {
		showStep(
			{
				type: 'link',
				question: 'Join our webinar',
				body: 'Thursday at 5 pm CET.',
				url: 'https://example.com/w',
			},
			true,
		);
		const { getByTestId, getByText } = renderComponent();

		expect(getByText('Join our webinar')).toBeInTheDocument();
		expect(getByTestId('micro-survey-call-body')).toHaveTextContent(/^Thursday at 5 pm CET\.$/);
		expect(getByTestId('micro-survey-link')).toHaveTextContent('Learn more');
		expect(getByTestId('micro-survey-link')).toHaveAttribute('href', 'https://example.com/w');
	});

	it('shows the general opt-out text for a CS message', () => {
		store.state!.activeSurvey = { ...survey, sender: 'cs' };
		showStep(scaleStep);
		const { getByTestId } = renderComponent();

		expect(getByTestId('micro-survey-opt-out')).toHaveTextContent('Stop messages like this');
	});

	it('says which messages stop in the opt-out confirmation', () => {
		store.state!.activeSurvey = { ...survey, sender: 'cs' };
		store.state!.stage = 'opted_out';
		store.state!.currentStep = null;
		const { getByTestId, unmount } = renderComponent();

		expect(getByTestId('micro-survey-opted-out')).toHaveTextContent(
			"Done. We won't send you messages like this again.",
		);
		unmount();

		store.state!.activeSurvey = { ...survey, sender: 'research' };
		expect(renderComponent().getByTestId('micro-survey-opted-out')).toHaveTextContent(
			"Done. We won't send you research messages again.",
		);
	});

	it('moves above n8n messages in the same corner, and back down when they close', async () => {
		const { getByTestId } = renderComponent();
		const card = getByTestId('micro-survey-card');
		expect(card.style.getPropertyValue('--micro-survey--toasts-height')).toBe('');

		const toast = document.createElement('div');
		toast.className = 'el-notification right';
		toast.getBoundingClientRect = () => ({ top: window.innerHeight - 150, height: 120 }) as DOMRect;
		document.body.appendChild(toast);
		await vi.waitFor(() =>
			expect(card.style.getPropertyValue('--micro-survey--toasts-height')).toBe('150px'),
		);

		toast.remove();
		await vi.waitFor(() =>
			expect(card.style.getPropertyValue('--micro-survey--toasts-height')).toBe(''),
		);
	});

	it('returns focus to where the user was when the card closes', async () => {
		const outside = document.createElement('button');
		document.body.appendChild(outside);
		outside.focus();
		const { getByTestId } = renderComponent();

		getByTestId('micro-survey-score-1').focus();
		store.state!.activeSurvey = null;

		await vi.waitFor(() => expect(document.activeElement).toBe(outside));
		outside.remove();
	});

	it('shows a scale that starts at 0', async () => {
		showStep({ ...scaleStep, start: 0, scale: 10 });
		const { getByTestId } = renderComponent();

		const buttons = getByTestId('micro-survey-scores').querySelectorAll('button');
		expect([...buttons].map((button) => button.textContent?.trim())).toEqual(
			Array.from({ length: 11 }, (_, index) => String(index)),
		);
		await userEvent.click(getByTestId('micro-survey-score-0'));
		expect(store.state!.respond).toHaveBeenCalledWith(0);
	});

	describe('choice questions', () => {
		const choiceStep: Step = {
			type: 'choice',
			question: 'What were you building?',
			options: ['An AI agent', 'A sync between apps', 'A report'],
			multiple: false,
			other: true,
			shuffle: false,
			required: false,
		};

		it('answers with one click, and lists "Other" last', async () => {
			showStep(choiceStep);
			const { getByTestId, getAllByTestId } = renderComponent();

			const options = getAllByTestId(/^micro-survey-choice-/).map((el) => el.textContent?.trim());
			expect(options).toEqual(['An AI agent', 'A sync between apps', 'A report', 'Other']);

			await userEvent.click(getByTestId('micro-survey-choice-1'));
			expect(store.state!.respondChoice).toHaveBeenCalledWith(['A sync between apps']);

			await userEvent.click(getByTestId('micro-survey-choice-3'));
			expect(store.state!.respondChoice).toHaveBeenLastCalledWith(['$other']);
			expect(getByTestId('micro-survey-skip')).toBeInTheDocument();
		});

		it('keeps "Other" last when the options are shuffled', () => {
			vi.spyOn(Math, 'random').mockReturnValue(0);
			showStep({ ...choiceStep, shuffle: true });
			const { getAllByTestId } = renderComponent();

			const options = getAllByTestId(/^micro-survey-choice-/).map((el) => el.textContent?.trim());
			expect(options.at(-1)).toBe('Other');
			expect(options.slice(0, 3)).not.toEqual(['An AI agent', 'A sync between apps', 'A report']);
			vi.restoreAllMocks();
		});

		it('lets the user pick several options, then send', async () => {
			showStep({ ...choiceStep, multiple: true, required: true }, true);
			const { getByTestId, getByText, queryByTestId } = renderComponent();

			expect(getByText('Pick all that apply')).toBeInTheDocument();
			expect(queryByTestId('micro-survey-skip')).not.toBeInTheDocument();

			await userEvent.click(getByTestId('micro-survey-send'));
			expect(getByTestId('micro-survey-missing-answer')).toHaveTextContent(
				'Pick at least one option first.',
			);
			expect(store.state!.respondChoice).not.toHaveBeenCalled();
			expect(document.activeElement).toBe(getByTestId('micro-survey-choice-0'));

			await userEvent.click(getByTestId('micro-survey-choice-2'));
			expect(queryByTestId('micro-survey-missing-answer')).not.toBeInTheDocument();
			await userEvent.click(getByTestId('micro-survey-choice-0'));
			await userEvent.click(getByTestId('micro-survey-send'));

			expect(store.state!.respondChoice).toHaveBeenCalledWith(['A report', 'An AI agent']);
		});
	});

	it('shows only the thanks and the close button once the survey is answered', () => {
		store.state!.stage = 'thanks';
		store.state!.currentStep = null;
		const { queryByTestId, getByTestId, getByText } = renderComponent();

		expect(getByText('Thanks for your feedback!')).toBeInTheDocument();
		expect(queryByTestId('micro-survey-opt-out')).not.toBeInTheDocument();
		expect(getByTestId('micro-survey-close')).toBeInTheDocument();
	});
});

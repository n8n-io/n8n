import { createComponentRenderer } from '@/__tests__/render';
import userEvent from '@testing-library/user-event';
import { reactive } from 'vue';
import MicroSurveyCard from './MicroSurveyCard.vue';

type Step = Record<string, unknown> & { type: 'scale' | 'text' | 'call' | 'link' };

const store = vi.hoisted(() => ({
	state: null as null | {
		activeSurvey: unknown;
		stage: string;
		stepIndex: number;
		currentStep: Step | null;
		isLastStep: boolean;
		open: ReturnType<typeof vi.fn>;
		respond: ReturnType<typeof vi.fn>;
		submitText: ReturnType<typeof vi.fn>;
		skipStep: ReturnType<typeof vi.fn>;
		openBooking: ReturnType<typeof vi.fn>;
		optOut: ReturnType<typeof vi.fn>;
		dismiss: ReturnType<typeof vi.fn>;
	},
}));

vi.mock('../microSurveys.store', () => ({
	useMicroSurveysStore: () => store.state,
}));

const scaleStep: Step = {
	type: 'scale',
	question: 'How easy was it to publish this workflow?',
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
	teaser: 'Quick question about publishing?',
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
			stage: 'nudge',
			stepIndex: 0,
			currentStep: null,
			isLastStep: false,
			open: vi.fn(),
			respond: vi.fn(),
			submitText: vi.fn(),
			skipStep: vi.fn(),
			openBooking: vi.fn(),
			optOut: vi.fn(),
			dismiss: vi.fn(),
		});
	});

	it('shows only the small prompt until the user opens it', async () => {
		const { getByTestId, queryByTestId } = renderComponent();

		expect(getByTestId('micro-survey-nudge')).toHaveTextContent('Quick question about publishing?');
		expect(queryByTestId('micro-survey-scores')).not.toBeInTheDocument();
		expect(document.activeElement).not.toBe(getByTestId('micro-survey-nudge'));

		await userEvent.click(getByTestId('micro-survey-nudge'));
		expect(store.state!.open).toHaveBeenCalled();
	});

	it('shows a scale step with its labels and answers with the clicked score', async () => {
		const { getByTestId, getByText } = renderComponent();
		showStep(scaleStep);
		await vi.waitFor(() => expect(getByTestId('micro-survey-scores')).toBeInTheDocument());

		expect(getByText('How easy was it to publish this workflow?')).toBeInTheDocument();
		expect(getByText('Hard')).toBeInTheDocument();
		await vi.waitFor(() =>
			expect(document.activeElement).toBe(getByTestId('micro-survey-score-1')),
		);

		await userEvent.click(getByTestId('micro-survey-score-3'));
		expect(store.state!.respond).toHaveBeenCalledWith(3);
	});

	it('shows the opt-out and the privacy policy on every step', () => {
		showStep(scaleStep);
		const { getByTestId } = renderComponent();

		expect(getByTestId('micro-survey-opt-out')).toHaveTextContent("Don't show again");
		const privacy = getByTestId('micro-survey-privacy-policy');
		expect(privacy).toHaveTextContent('Privacy policy');
		expect(privacy).toHaveAttribute('href', 'https://n8n.io/legal/privacy');
		expect(privacy).toHaveAttribute('target', '_blank');
	});

	it('lets the user skip an optional open question, and says Next when more steps follow', async () => {
		showStep(textStep);
		const { getByTestId, getByPlaceholderText } = renderComponent();

		expect(getByTestId('micro-survey-send')).toHaveTextContent('Next');
		expect(getByTestId('micro-survey-send')).toBeDisabled();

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

	it('offers a call with one short button and says where the booking happens', async () => {
		showStep(callStep, true);
		const { getByTestId, getByText } = renderComponent();

		expect(getByText('Want to talk it through with us?')).toBeInTheDocument();
		expect(getByTestId('micro-survey-call-body')).toHaveTextContent(
			"A short video call with our research team, whenever suits you. You'll pick a time on Calendly.",
		);
		expect(getByTestId('micro-survey-link')).toHaveTextContent('Pick a time');

		await userEvent.click(getByTestId('micro-survey-link'));
		expect(store.state!.openBooking).toHaveBeenCalled();
	});

	it('keeps the Calendly sentence when the survey sets its own call text', () => {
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
			"We pay $50 for your time. You'll pick a time on Calendly.",
		);
		expect(getByTestId('micro-survey-link')).toHaveTextContent('Book an interview');
	});

	it('shows an announcement with its own text and a link button, without the Calendly line', async () => {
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

		await userEvent.click(getByTestId('micro-survey-link'));
		expect(store.state!.openBooking).toHaveBeenCalled();
	});

	it('names the team in the opt-out confirmation', () => {
		store.state!.activeSurvey = { ...survey, sender: 'cs' };
		store.state!.stage = 'opted_out';
		const { getByTestId } = renderComponent();

		expect(getByTestId('micro-survey-opted-out')).toHaveTextContent(
			"Got it. We won't ask you again for customer success purposes.",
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

	it('shows only the thanks and the close button once the survey is answered', () => {
		store.state!.stage = 'thanks';
		const { queryByTestId, getByTestId, getByText } = renderComponent();

		expect(getByText('Thanks for your feedback!')).toBeInTheDocument();
		expect(queryByTestId('micro-survey-opt-out')).not.toBeInTheDocument();
		expect(getByTestId('micro-survey-close')).toBeInTheDocument();
	});
});

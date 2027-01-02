import { createTestingPinia } from '@pinia/testing';
import { fireEvent } from '@testing-library/vue';
import { afterEach } from 'vitest';
import { i18nInstance, setLanguage } from '@n8n/i18n';

import { createComponentRenderer } from '@/__tests__/render';

import { ASSISTANT_RUNTIME } from '../../assistantRuntime';
import GatewayResourceDecision from '../GatewayResourceDecision.vue';

const { telemetryTrack } = vi.hoisted(() => ({ telemetryTrack: vi.fn() }));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: telemetryTrack }),
}));

const render = createComponentRenderer(GatewayResourceDecision, { pinia: createTestingPinia() });

const props = {
	resource: '/tmp/a.txt',
	description: 'Read /tmp/a.txt',
	options: ['denyOnce', 'allowOnce', 'allowForSession'] as const,
	threadId: 'thread-1',
	inputThreadId: 'input-thread-1',
};

describe('GatewayResourceDecision', () => {
	beforeEach(() => {
		telemetryTrack.mockReset();
	});

	afterEach(() => {
		setLanguage('en');
	});

	it('uses the localized label for the approve dropdown caret', () => {
		i18nInstance.global.setLocaleMessage('de', {
			...i18nInstance.global.getLocaleMessage('en'),
			'instanceAi.gatewayConfirmation.moreApproveOptions': 'Weitere Genehmigungsoptionen',
		});
		setLanguage('de');

		const { getByRole } = render({ props: { ...props, options: [...props.options] } });

		expect(getByRole('button', { name: 'Weitere Genehmigungsoptionen' })).toBeInTheDocument();
	});

	it('emits the decision, and reports the thread that it is given', async () => {
		const { getByTestId, emitted } = render({ props: { ...props, options: [...props.options] } });

		await fireEvent.click(getByTestId('gateway-decision-deny'));

		expect(emitted().decide).toEqual([['denyOnce']]);
		expect(telemetryTrack).toHaveBeenCalledWith(
			'User finished providing input',
			expect.objectContaining({
				thread_id: 'thread-1',
				input_thread_id: 'input-thread-1',
				type: 'resource-decision',
				runtime: 'instance-ai',
			}),
		);
	});

	it('reports the runtime that an Assistant agent thread provides', async () => {
		const { getByTestId } = render({
			props: { ...props, options: [...props.options] },
			global: { provide: { [ASSISTANT_RUNTIME as symbol]: 'agents' } },
		});

		await fireEvent.click(getByTestId('gateway-decision-deny'));

		expect(telemetryTrack).toHaveBeenCalledWith(
			'User finished providing input',
			expect.objectContaining({ type: 'resource-decision', runtime: 'agents' }),
		);
	});
});

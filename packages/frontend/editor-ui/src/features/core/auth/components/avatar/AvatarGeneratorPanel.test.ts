import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import AvatarGeneratorPanel from './AvatarGeneratorPanel.vue';

const renderPanel = createComponentRenderer(AvatarGeneratorPanel, {
	props: { modelValue: { hue: 347, tone: 88, seed: 'seed' }, busy: false },
});

describe('AvatarGeneratorPanel', () => {
	it('should expose the selected preset and apply a new one with the keyboard', async () => {
		const { getByRole, emitted } = renderPanel();

		expect(getByRole('button', { name: 'Pink', pressed: true })).toBeVisible();
		const sea = getByRole('button', { name: 'Sea', pressed: false });
		sea.focus();
		await userEvent.keyboard(' ');

		expect(emitted('update:modelValue')).toEqual([
			[{ hue: 176, tone: 88, seed: 'seed' }, { discrete: true }],
		]);
	});

	it('should disable presets while saving', () => {
		const { getByRole } = renderPanel({ props: { busy: true } });

		expect(getByRole('button', { name: 'Sea' })).toBeDisabled();
	});
});

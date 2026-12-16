import { fitCheck } from '../fit-check';

const model = (index: number) => ({ model: `openai/model-${index}`, credential: 'c1' });
const models = (count: number) => Array.from({ length: count }, (_, index) => model(index));

describe('fitCheck', () => {
	it('keeps a check that fits the run limit', () => {
		expect(fitCheck(models(2), 3, 10)).toEqual({ models: models(2), repeats: 3 });
	});

	it('lowers the repeats first, so every tried model stays', () => {
		// (1 + 3) x 3 x 20 = 240 runs. With 2 repeats it is 160.
		expect(fitCheck(models(3), 3, 20)).toEqual({ models: models(3), repeats: 2 });
	});

	it('then drops the oldest models', () => {
		// (1 + 5) x 1 x 40 = 240 runs. With 4 models it is 200.
		expect(fitCheck(models(5), 3, 40)).toEqual({ models: models(4), repeats: 1 });
	});

	it('keeps at most 10 models, the newest ones', () => {
		expect(fitCheck(models(12), 1, 1)?.models).toEqual(models(10));
	});

	it('gives nothing when one model on one repeat is above the limit', () => {
		// (1 + 1) x 1 x 101 = 202 runs.
		expect(fitCheck(models(1), 1, 101)).toBeNull();
	});
});

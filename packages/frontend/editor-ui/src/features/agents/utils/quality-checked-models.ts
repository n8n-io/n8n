/**
 * DESIGN PREVIEW ONLY. NOT CONNECTED TO THE BACKEND.
 *
 * A later idea for the Quality tab: background checks try other models on the examples. The models
 * that did not beat now collect in a collapsed, dimmed group at the bottom of the table
 * ("N models checked"), each with a re-run button. The rows here are mock data.
 *
 * Note for the backend team: to ship this, the scheduled check needs to keep the models it checked
 * that did not beat now (model key, numbers, when it ran), and a way to re-run one. Then replace
 * `CHECKED_MODELS_MOCK` with that data and remove this flag.
 *
 * The preview shows only in a dev build, and only when you set this in the browser console:
 *   localStorage.setItem('N8N_DEV_QUALITY_CHECKED_MODELS_PREVIEW', 'true')
 */
import type { ModelNumbers } from './quality-landing';

export const CHECKED_MODELS_PREVIEW_STORAGE_KEY = 'N8N_DEV_QUALITY_CHECKED_MODELS_PREVIEW';

function readPreviewToggle(): boolean {
	if (!import.meta.env.DEV) return false;
	try {
		return globalThis.localStorage?.getItem(CHECKED_MODELS_PREVIEW_STORAGE_KEY) === 'true';
	} catch {
		return false;
	}
}

export const SHOW_CHECKED_MODELS_PREVIEW = readPreviewToggle();

export interface CheckedModelMock {
	id: string;
	model: string;
	numbers: ModelNumbers;
	/** The numbers of now when the check ran. */
	now: ModelNumbers;
}

const now: ModelNumbers = { reached: 4, total: 5, costUsd: 0.021, durationMs: 14_000 };

export const CHECKED_MODELS_MOCK: CheckedModelMock[] = [
	{
		id: 'mock-1',
		model: 'openai/gpt-5-mini',
		numbers: { reached: 3, total: 5, costUsd: 0.006, durationMs: 9_000 },
		now,
	},
	{
		id: 'mock-2',
		model: 'google/gemini-2.5-flash',
		numbers: { reached: 4, total: 5, costUsd: 0.009, durationMs: 21_000 },
		now,
	},
	{
		id: 'mock-3',
		model: 'mistral/mistral-large',
		numbers: { reached: 2, total: 5, costUsd: 0.018, durationMs: 16_000 },
		now,
	},
];

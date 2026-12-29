/**
 * Tests that `visual-setup.ts` takes no screenshot before the icons load. They
 * run with the visual tests, in the `visual-setup` project.
 *
 * The name does not end in `.test.ts`, because the root `vitest.workspace.ts`
 * would then also run this file in jsdom.
 */
import { N8nIcon } from '@n8n/design-system';
import { IconBodyLoaderKey } from '@n8n/design-system/icons/lucide';
import { getBucketIndex } from '@n8n/design-system/icons/lucide/bucket';
import { sleep } from '@n8n/utils/sleep';
import { composeStory } from '@storybook/vue3';
import bucketLoaders from 'virtual:lucide-icons';
import { afterAll, describe, expect, onTestFinished, test, vi, type TestContext } from 'vitest';
import { inject, nextTick, ref } from 'vue';

import * as preview from './preview';

const SLOW_LOAD_MS = 500;

/** For each screenshot of the current test: was the icon in the page? */
let iconInScreenshots: boolean[] = [];

expect.extend({
	toMatchScreenshot() {
		iconInScreenshots.push(document.querySelector('svg[data-icon]') !== null);
		return { pass: true, message: () => '' };
	},
});

vi.mock(import('@n8n/design-system/components/N8nIcon/node-icons'), async (importOriginal) => {
	await sleep(SLOW_LOAD_MS);
	return await importOriginal();
});

/**
 * Replaces the load of the icon's bucket. The loader keeps a loaded bucket, so
 * each test needs an icon from a different bucket.
 */
function mockIconLoad(icon: string, load: (typeof bucketLoaders)[number]) {
	Object.assign(bucketLoaders, { [getBucketIndex(icon)]: load });
}

function slowDownIconLoad(icon: string) {
	const loadBucket = bucketLoaders[getBucketIndex(icon)];
	mockIconLoad(icon, async () => {
		await sleep(SLOW_LOAD_MS);
		return await loadBucket();
	});
}

/** Renders the template as a story, in the way that the Storybook test runner does. */
async function runStory(
	context: TestContext,
	template: string,
	{ setup, visual }: { setup?: () => object; visual?: unknown } = {},
) {
	iconInScreenshots = [];
	const story = composeStory(
		{
			render: () => ({ components: { N8nIcon }, setup, template }),
			parameters: { visual },
		},
		{ title: 'Visual setup' },
		preview,
		'Icon',
	);
	Object.assign(context, { story });
	await story.run();
}

describe('an icon that loads slowly', () => {
	/** `onTestFinished` runs after the `afterEach` hook that takes the screenshots. */
	const expectIconInScreenshots = (expected: boolean[]) =>
		onTestFinished(() => expect(iconInScreenshots).toEqual(expected));

	test('is in the screenshot when it is a Lucide icon', async (context) => {
		slowDownIconLoad('share-2');
		expectIconInScreenshots([true]);

		await runStory(context, '<N8nIcon icon="share-2" />');
	});

	test('is in the screenshot when it is a node icon', async (context) => {
		expectIconInScreenshots([true]);

		await runStory(context, '<N8nIcon icon="node:ai-agent" />');
	});

	test('is in the screenshot when its load starts some renders after another load', async (context) => {
		slowDownIconLoad('rocket');
		slowDownIconLoad('sailboat');
		expectIconInScreenshots([true]);

		await runStory(context, '<div><N8nIcon v-if="isShown" icon="sailboat" /></div>', {
			setup: () => {
				const isShown = ref(false);
				void inject(IconBodyLoaderKey)?.('rocket').then(async () => {
					for (let render = 0; render < 10; render++) await nextTick();
					isShown.value = true;
				});
				return { isShown };
			},
		});
	});

	test('is in the screenshot of the state that shows it', async (context) => {
		slowDownIconLoad('ship');
		expectIconInScreenshots([false, true]);

		await runStory(
			context,
			'<button @mouseenter="isHovered = true">Hover<N8nIcon v-if="isHovered" icon="ship" /></button>',
			{
				setup: () => ({ isHovered: ref(false) }),
				visual: { states: [{ name: 'hover', action: 'hover', selector: 'button' }] },
			},
		);
	});
});

describe('an icon that does not load', () => {
	interface Outcome {
		errors: string[];
		screenshots: number;
	}
	const outcomes: Array<{ actual: Outcome; expected: Outcome }> = [];

	/** `test.fails` accepts every error, so `afterAll` compares the errors. */
	function expectStoryError({ task }: TestContext, message: string) {
		onTestFinished(() => {
			outcomes.push({
				actual: {
					errors: (task.result?.errors ?? []).map((error) => error.message),
					screenshots: iconInScreenshots.length,
				},
				expected: { errors: [message], screenshots: 0 },
			});
		});
	}

	test.fails('fails the story when the load is rejected', async (context) => {
		mockIconLoad('anchor', async () => await Promise.reject(new Error('no network')));
		expectStoryError(context, 'Story "visual-setup--icon": icon "anchor" failed: no network');

		await runStory(context, '<N8nIcon icon="anchor" />');
	});

	test.fails('fails the story when the load does not end', async (context) => {
		mockIconLoad('cake', async () => await new Promise(() => {}));
		expectStoryError(
			context,
			'Story "visual-setup--icon": icon "cake" failed: did not load in 10 s',
		);

		await runStory(context, '<N8nIcon icon="cake" />');
	});

	afterAll(() => {
		expect(outcomes.map(({ actual }) => actual)).toEqual(outcomes.map(({ expected }) => expected));
	});
});

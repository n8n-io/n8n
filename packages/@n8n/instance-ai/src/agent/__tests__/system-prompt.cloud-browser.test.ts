import { ASK_USER_TOOL_ID, ORCHESTRATION_TOOL_IDS } from '../../tools/tool-ids';
import type { BrowserUseState } from '../../types';
import { getSystemPrompt } from '../system-prompt';

const ASK_WHICH_BROWSER = "The user's browser is connected";
const USE_CLOUD_BROWSER = "The user's browser is not connected";
const BROWSER_USE_NOTE = "The Browser Use section is about the user's own browser";

function cloudBrowserSection(browserUseState?: BrowserUseState): string {
	const prompt = getSystemPrompt({ cloudBrowserEnabled: true, browserUseState });
	return prompt.slice(prompt.indexOf('## Virtual Browser'));
}

describe('getSystemPrompt — cloud browser', () => {
	it('omits the section when the cloud browser is off', () => {
		expect(getSystemPrompt({})).not.toContain('## Virtual Browser');
	});

	it('tells the model the browser agent can get the user to sign in', () => {
		const section = cloudBrowserSection();

		expect(section).toContain('**The browser agent can get the user to sign in.**');
		expect(section).toContain('Never tell the browser agent to stop at a sign-in');
		expect(section).toContain('never ask the user for a password');
		expect(section).not.toContain('The browser agent cannot sign in for them');
	});

	it('tells the model what to say about the login results of a task', () => {
		const section = cloudBrowserSection();

		expect(section).toContain('**Login results:**');
		expect(section).toContain('n8n writes them, not the browser agent');
		expect(section).toContain('Your login for example.com is saved, so I can use it next time.');
		expect(section).toContain('[Saved logins](/settings/personal?savedLogins=open)');
		expect(section).toContain('Sign in again next time to save it.');
		expect(section).toContain('`Saved logins removed:`');
		expect(section).toContain("it couldn't be updated, so it's no longer saved");
		expect(section).not.toContain('n8n Assistant can reuse');
	});

<<<<<<< HEAD
=======
	it('tells the model to ask before it continues a partial task', () => {
		expect(cloudBrowserSection()).toContain(
			'Say what is done and what is not done, and ask the user before you start another task for the rest.',
		);
	});

	it('explains each state that a running browser task can have', () => {
		const section = cloudBrowserSection();

		// The names must match the states in the `<running-tasks>` block.
		expect(section).toContain('`state`, `hostname` and `since`');
		for (const state of [
			'working',
			'waitingForApproval',
			'waitingForSignIn',
			'waitingForUserAction',
			'userInControl',
		]) {
			expect(section).toContain(`  - \`${state}\`: `);
		}
	});

	it('tells the model to keep one task for each goal', () => {
		expect(cloudBrowserSection()).toContain(
			'When a listed task has the same goal, do not start a second one',
		);
	});

	it('tells the model when to cancel a task', () => {
		const section = cloudBrowserSection();

		expect(section).toContain(
			'call `workflow_builder_task_control` with `action: "cancel-task"` and the `taskId` from `<running-tasks>`',
		);
		expect(section).toContain('In all other cases, ask the user before you cancel');
		expect(section).toContain('Never cancel a task only because it has waited for a long time');
	});

>>>>>>> a1abd8bc4 (fix(ai-builder): Accept a partial outcome in Assistant browser task reports (#49002))
	it('names the start tool when the cloud browser is on', () => {
		expect(cloudBrowserSection()).toContain(ORCHESTRATION_TOOL_IDS.START_CLOUD_BROWSER_TASK);
	});

	it('tells the model to just say "browser" when it talks to the user', () => {
		const section = cloudBrowserSection();

		expect(section).toContain('**When you talk to the user, just say "browser".**');
		expect(section).toContain('Never say "cloud browser"');
	});

	describe("the user's own browser", () => {
		it('asks which browser to use when it is connected', () => {
			const section = cloudBrowserSection({ status: 'connected' });

			expect(section).toContain(BROWSER_USE_NOTE);
			expect(section).toContain(ASK_WHICH_BROWSER);
			expect(section).toContain(ASK_USER_TOOL_ID);
			expect(section).toContain(
				'"Your browser: runs directly in Chrome. The chat is paused while the Assistant completes the task."',
			);
			expect(section).toContain(
				'"Virtual browser: runs in the background. You can keep chatting while the Assistant completes the task."',
			);
			expect(section).toContain('`required: true`');
			expect(section).toContain('a saved preference');
			expect(section).not.toContain(USE_CLOUD_BROWSER);
		});

		it('uses the cloud browser without telling the user how to connect when it is not connected', () => {
			const section = cloudBrowserSection({ status: 'disconnected' });

			expect(section).toContain(BROWSER_USE_NOTE);
			expect(section).toContain(USE_CLOUD_BROWSER);
			// The UI shows this tip, so the agent does not repeat it.
			expect(section).not.toContain('select "Connect browser"');
			expect(section).not.toContain(ASK_WHICH_BROWSER);
		});

		it.each<[string, BrowserUseState | undefined]>([
			['not offered', { status: 'unavailable' }],
			['unknown', undefined],
		])('says nothing about it when it is %s', (_, browserUseState) => {
			const section = cloudBrowserSection(browserUseState);

			expect(section).not.toContain(BROWSER_USE_NOTE);
			expect(section).not.toContain(ASK_WHICH_BROWSER);
			expect(section).not.toContain(USE_CLOUD_BROWSER);
		});
	});
});

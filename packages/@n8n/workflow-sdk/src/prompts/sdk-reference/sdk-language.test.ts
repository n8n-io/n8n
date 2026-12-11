import {
	GROUP_DESCRIPTION_MAX_LENGTH,
	NODE_GROUPING_RULES,
	TOP_LEVEL_ITEM_CEILING,
} from 'n8n-workflow';

import { GROUPING_GUIDANCE, NODE_GROUPS_REFERENCE, SDK_LANGUAGE_REFERENCE } from './sdk-language';
import {
	SDK_METHODS,
	SAFE_JSON_METHOD_NAMES,
	SAFE_STRING_METHOD_NAMES,
	BUILDER_BLOCKED_GLOBALS,
	SDK_INLINE_CONSTRAINTS,
	DANGEROUS_GLOBALS,
	ALLOWED_METHODS,
} from '../../ast-interpreter';

const publicMethods = SDK_METHODS.filter((m) => m.public);
const internalMethods = SDK_METHODS.filter((m) => !m.public);

describe('SDK language source-of-truth alignment', () => {
	it('derives ALLOWED_METHODS from the SDK_METHODS table', () => {
		expect([...ALLOWED_METHODS].sort()).toEqual(SDK_METHODS.map((m) => m.name).sort());
	});

	it('derives the blocked globals reference from the enforced globals', () => {
		const renderedNames = BUILDER_BLOCKED_GLOBALS.map((g) => g.name).sort();
		expect(renderedNames).toEqual([...DANGEROUS_GLOBALS].sort());
	});
});

describe('SDK_LANGUAGE_REFERENCE rendering', () => {
	it('documents the compact API helpers and plain string expressions', () => {
		for (const token of [
			'n(spec',
			'fields(',
			'when(',
			'cases(',
			'rl(',
			'ph(',
			'ref(',
			'fromAi(',
			'creds:',
			"'={{ $json.field }}'",
		]) {
			expect(SDK_LANGUAGE_REFERENCE).toContain(token);
		}
	});

	it('lists every public builder method', () => {
		for (const m of publicMethods) {
			expect(SDK_LANGUAGE_REFERENCE).toContain(`.${m.name}()`);
		}
	});

	it('does not present internal methods as builder methods', () => {
		const methodsSection = SDK_LANGUAGE_REFERENCE.split('## Constraints & Runtime Logic')[0];
		for (const m of internalMethods) {
			expect(methodsSection).not.toContain(`.${m.name}()`);
		}
	});

	it('documents forbidden language constructs and the fromAi() arrow-function guardrail', () => {
		expect(SDK_LANGUAGE_REFERENCE).toContain('functions/arrows');
		expect(SDK_LANGUAGE_REFERENCE).toContain(
			'write `fromAi()` directly, never `($) => $.fromAi()`',
		);
		for (const construct of [
			'classes',
			'`new`',
			'loops',
			'`try`/`catch`/`throw`',
			'`++`/`--`',
			'`async`/`await`',
			'named exports',
		]) {
			expect(SDK_LANGUAGE_REFERENCE).toContain(construct);
		}
	});

	it('names the safe non-builder methods', () => {
		for (const name of SAFE_JSON_METHOD_NAMES) {
			expect(SDK_LANGUAGE_REFERENCE).toContain(`JSON.${name}`);
		}
		for (const name of SAFE_STRING_METHOD_NAMES) {
			expect(SDK_LANGUAGE_REFERENCE).toContain(`.${name}()`);
		}
		expect(SDK_LANGUAGE_REFERENCE).toContain('static array `.join()`');
	});

	it('documents blocked runtime globals and every inline constraint', () => {
		for (const globalName of [
			'eval',
			'Function',
			'require',
			'process',
			'fetch',
			'console',
			'Object',
			'Array',
			'Math',
			'Date',
			'RegExp',
			'Promise',
			'Map',
			'Set',
		]) {
			expect(SDK_LANGUAGE_REFERENCE).toContain(`\`${globalName}\``);
		}
		expect(SDK_LANGUAGE_REFERENCE).toContain('$now`/`$today');
		for (const c of SDK_INLINE_CONSTRAINTS) {
			expect(SDK_LANGUAGE_REFERENCE).toContain(c);
		}
	});

	it('steers runtime logic to a native node first and reserves the Code node', () => {
		const runtimeIndex = SDK_LANGUAGE_REFERENCE.indexOf('- Native nodes first:');
		expect(runtimeIndex).toBeGreaterThan(-1);
		const section = SDK_LANGUAGE_REFERENCE.slice(runtimeIndex);
		for (const node of [
			'Edit Fields (Set)',
			'Filter',
			'IF',
			'Switch',
			'Sort',
			'Remove Duplicates',
			'Aggregate',
			'Summarize',
			'Split Out',
			'Limit',
			'Merge',
		]) {
			expect(section).toContain(`**${node}**`);
		}
		expect(section.indexOf('Edit Fields (Set)')).toBeLessThan(section.indexOf('Code node'));
		expect(section).toContain('Expressions run full JS');
		expect(section).toContain('\'={{ [$json.title, $json.category].filter(Boolean).join(" ") }}\'');
		expect(section).toContain('Use a **Code node** only for');
		expect(section).toContain('three or more native nodes');
		expect(section).not.toContain('counters or state kept across runs');
		expect(section).toContain('Keep state between runs in a Data Table');
		expect(section).toContain('manual runs do not');
	});

	it('scopes the method restriction to builder code, not expressions', () => {
		expect(SDK_LANGUAGE_REFERENCE).toContain('are NOT available in builder code');
		expect(SDK_LANGUAGE_REFERENCE).toContain(
			'n8n expressions (`{{ ... }}`) run full JavaScript at runtime',
		);
	});
});

describe('NODE_GROUPS_REFERENCE', () => {
	it('explains what a group is and that it still matters', () => {
		// A build called grouping "a finishing touch" and skipped it, echoing the word
		// "cosmetic" this doc used to use.
		expect(NODE_GROUPS_REFERENCE).toContain('## Node groups');
		expect(NODE_GROUPS_REFERENCE).toMatch(/no execution\s+semantics/is);
		expect(NODE_GROUPS_REFERENCE).toMatch(/part of the deliverable, not decoration/i);
		expect(NODE_GROUPS_REFERENCE).not.toMatch(/cosmetic|purely organisational/i);
	});

	it('explains how to declare a group', () => {
		// The worked example: .group(name, members, description) declared on the workflow.
		expect(NODE_GROUPS_REFERENCE).toMatch(/\.group\('[^']+', \[/);
	});

	it('documents the description and its length limit without calling it optional', () => {
		expect(NODE_GROUPS_REFERENCE).toContain('.group(name, members, description)');
		expect(NODE_GROUPS_REFERENCE).toMatch(/always set `description`/i);
		expect(NODE_GROUPS_REFERENCE).toContain(`${GROUP_DESCRIPTION_MAX_LENGTH} characters`);
		expect(NODE_GROUPS_REFERENCE).not.toMatch(/`description` is optional/i);
	});

	it('tells an editing agent to keep existing descriptions', () => {
		expect(NODE_GROUPS_REFERENCE).toMatch(/keep the .+ and their descriptions\s+intact/is);
	});

	it('names the two shapes that are cut wrong most often', () => {
		// Case 8 (gates in a row) and case 3 (two-node stages) failed on every eval run
		// while the abstract rule was present, so the guidance names the shape.
		expect(GROUPING_GUIDANCE).toMatch(/first node of the next group, never loose/i);
		expect(GROUPING_GUIDANCE).toMatch(/merge the small stage into its neighbour/i);
	});

	it('tells agents to fix what a dropped-group warning reports, not the boundary', () => {
		// A build took two dropped-group warnings as licence to publish the stage
		// ungrouped instead of fixing the group.
		expect(NODE_GROUPS_REFERENCE).toMatch(/drop an invalid group.+report a warning/is);
		expect(NODE_GROUPS_REFERENCE).toMatch(/never means the stage should\s+stay ungrouped/is);
		// The warning also fires for a duplicate name or a missing member, so telling the
		// agent to redraw the boundary would misdirect it.
		expect(NODE_GROUPS_REFERENCE).toMatch(/fix what it reports/i);
		expect(NODE_GROUPS_REFERENCE).not.toMatch(/the boundary was wrong/i);
		expect(NODE_GROUPS_REFERENCE).toMatch(/never re-emit the\s+same invalid group/is);
		expect(NODE_GROUPS_REFERENCE).not.toContain('rejected on save');
	});

	it('states the single entry/exit boundary rule that grouping enforces', () => {
		// reason: 'invalid-subgraph' — grouping rejects a group with more than one
		// incoming or outgoing main connection (single entry/exit *boundary*).
		expect(NODE_GROUPS_REFERENCE).toMatch(/single entry and exit/i);
		expect(NODE_GROUPS_REFERENCE).toMatch(/one member takes main input from outside/i);
		// The validator counts nodes facing outward, so "one incoming connection" would
		// rule out a valid group whose entry member is a Merge.
		expect(NODE_GROUPS_REFERENCE).toMatch(/not on connections/i);
		expect(NODE_GROUPS_REFERENCE).toMatch(/several connections may reach that one entry member/i);
		// The engine also rejects an entry member fed from inside the group
		// (`Input Edge To Non-Root Node`) and an exit member that continues inside the
		// group (`Output Edge From Non-Leaf Node`), except in a closed loop where the
		// loop node is the only exit — so a gate cannot be grouped with only its dead end.
		expect(NODE_GROUPS_REFERENCE).toMatch(/has no predecessor\s+inside/i);
		expect(NODE_GROUPS_REFERENCE).toMatch(/has no\s+successor inside/i);
		expect(NODE_GROUPS_REFERENCE).toMatch(/closed loop whose only exit is the loop node/i);
		expect(NODE_GROUPS_REFERENCE).toMatch(/gate\s+cannot hold only its dead end/i);
	});

	it('does not claim the extraction-only per-node single-main-port rule', () => {
		// `multiple-input/-output-branches` is extraction-only, never fired by grouping.
		expect(NODE_GROUPS_REFERENCE).not.toMatch(/input branch|output branch/i);
	});

	it('is embedded verbatim in the IAI-facing full reference', () => {
		// Guarantees Instance AI ships exactly the shared constant, no drift.
		expect(SDK_LANGUAGE_REFERENCE).toContain(NODE_GROUPS_REFERENCE);
	});

	describe('rules for valid groups', () => {
		it('states the no-trigger rule', () => {
			// reason: 'trigger-selected'
			expect(NODE_GROUPS_REFERENCE).toMatch(/trigger nodes? (cannot|can't|may not|must not)/i);
		});

		it('states the single-connected-subgraph rule', () => {
			// reason: 'invalid-subgraph' — one connected chunk, not two islands.
			expect(NODE_GROUPS_REFERENCE).toMatch(/single connected|one connected/i);
		});

		it('states the AI-Agent-and-sub-nodes-together rule in plain terms', () => {
			// reason: 'non-main-boundary' — an ai_languageModel/ai_tool/ai_memory wire
			// must not cross the group boundary, so an Agent and its sub-nodes are
			// either all in or all out.
			expect(NODE_GROUPS_REFERENCE).toMatch(/agent/i);
			expect(NODE_GROUPS_REFERENCE).toMatch(/all (inside|in).*all (outside|out)/is);
		});

		it('states the one-group-per-node rule', () => {
			// A node belongs to at most one group.
			expect(NODE_GROUPS_REFERENCE).toMatch(
				/only one group|at most one group|one group at a time/i,
			);
		});

		it('states the unique-name-and-id rule', () => {
			expect(NODE_GROUPS_REFERENCE).toMatch(/unique[^.\n]*names?(\/|\s+and\s+)ids?/i);
		});

		it('states the at-least-one-member rule', () => {
			expect(NODE_GROUPS_REFERENCE).toMatch(/(at least one|>=1) (node|member)/i);
		});
	});
});

describe('GROUPING_GUIDANCE', () => {
	it('is served under the heading both consumers key on', () => {
		// MCP (best-practices tool) and Instance AI (node-groups KB entry) both assert
		// on this heading to detect that grouping guidance shipped.
		expect(GROUPING_GUIDANCE).toContain('## Grouping');
	});

	describe('when and how much to group', () => {
		it('makes the grouping decision mandatory while leaving "no groups" a valid answer', () => {
			// The observed failure was omission, not misjudgement: the agent knew the
			// criteria and never reached the step.
			expect(GROUPING_GUIDANCE).toMatch(/decide grouping on every build/i);
			expect(GROUPING_GUIDANCE).toMatch(/declare groups/i);
			expect(GROUPING_GUIDANCE).toMatch(/conclude not warranted/i);
		});

		it('decides whether to group by counting, not by shape', () => {
			// An agent read "purely linear" as a standalone exemption and skipped the
			// count: 9 top-level items, no groups.
			expect(GROUPING_GUIDANCE).toContain(`>${TOP_LEVEL_ITEM_CEILING} top-level items`);
			expect(GROUPING_GUIDANCE).toMatch(/must group/i);
			expect(GROUPING_GUIDANCE).toMatch(/including linear pipelines/i);
		});

		it('leaves a workflow under the ceiling ungrouped', () => {
			expect(GROUPING_GUIDANCE).toContain(
				`<=${TOP_LEVEL_ITEM_CEILING} serving one objective → leave ungrouped`,
			);
		});

		it('tells agents to widen boundaries instead of emitting one-node groups', () => {
			expect(GROUPING_GUIDANCE).toMatch(/merge 1-2 node stages/i);
			expect(GROUPING_GUIDANCE).toMatch(/merge the small stage into its neighbour/i);
		});

		it('states the one-member-per-side boundary limit', () => {
			expect(GROUPING_GUIDANCE).toMatch(
				/1 member receives outside main input, 1 sends outside main output/i,
			);
		});

		it('says how to group a stage whose work fans out', () => {
			// A stage fanning three validators out of the trigger cannot be one group:
			// each branch head faces outward. Both ends of the fan-out belong inside.
			expect(GROUPING_GUIDANCE).toMatch(/fan-out: keep split\+join inside, or branches outside/i);
		});

		it('gives a group count for a medium workflow', () => {
			// Without a number, "larger workflows" is unfalsifiable and the model
			// over-groups — this range is the main fix.
			expect(GROUPING_GUIDANCE).toMatch(/3 to 5|3-5/);
		});

		it('caps what is visible at the canvas top level', () => {
			expect(GROUPING_GUIDANCE).toContain(`targeting <=${TOP_LEVEL_ITEM_CEILING} top-level items`);
		});

		it('makes a group a business outcome rather than a technical category', () => {
			expect(GROUPING_GUIDANCE).toMatch(/outcome stages/i);
			expect(GROUPING_GUIDANCE).toContain('"Fetch new recordings", never "HTTP requests"');
		});

		it('does not call groups cosmetic', () => {
			expect(GROUPING_GUIDANCE).not.toMatch(/cosmetic/i);
		});

		it('tells agents a rejected group does not close the stage', () => {
			// Three builds hit one rejection, explained it, and left the stage ungrouped
			// when a smaller slice would have been accepted.
			expect(GROUPING_GUIDANCE).toMatch(/dropped group → try a smaller valid slice/i);
		});
	});

	describe('naming', () => {
		it('caps titles at 2-4 words and demands outcome-first phrasing', () => {
			expect(GROUPING_GUIDANCE).toMatch(/outcome-first/i);
			expect(GROUPING_GUIDANCE).toMatch(/2-4 words/);
		});

		it('prefers one outcome over two verbs', () => {
			expect(GROUPING_GUIDANCE).toMatch(/prefer one outcome over "A & B"/i);
		});

		it('bans implementation jargon in titles', () => {
			expect(GROUPING_GUIDANCE).toMatch(/no node\/API\/credential names/i);
		});
	});

	describe('descriptions', () => {
		it('forbids restating the title or listing nodes', () => {
			expect(GROUPING_GUIDANCE).toMatch(/add to title/i);
			expect(GROUPING_GUIDANCE).toMatch(/never repeat it or list nodes/i);
		});

		it('tells agents to lead with concrete detail', () => {
			expect(GROUPING_GUIDANCE).toMatch(/lead with trigger\/input, output, or scope/i);
		});

		it('interpolates the length cap instead of hardcoding it', () => {
			// A hardcoded number silently starts lying the day the constant moves.
			expect(GROUPING_GUIDANCE).toContain(`${GROUP_DESCRIPTION_MAX_LENGTH} chars`);
		});

		it('shows a worked title-to-description pair', () => {
			expect(GROUPING_GUIDANCE).toMatch(/"[^"]+" → "[^"]+"/);
		});
	});

	describe('boundary with NODE_GROUPS_REFERENCE', () => {
		it.each(Object.values(NODE_GROUPING_RULES))(
			'does not restate the structural validity rules',
			(rule) => {
				// Duplicating a rule lets the two copies contradict each other
				// and MCP can serve one without the other.
				expect(GROUPING_GUIDANCE).not.toContain(rule.sdkReference);
			},
		);

		it('does not claim invalid groups are rejected on save', () => {
			// Agent save tools prune the invalid group and warn, so an agent never hits the
			// server-side rejection — promising one would misdescribe what it will see.
			expect(GROUPING_GUIDANCE).not.toContain('rejected on save');
		});
	});
});

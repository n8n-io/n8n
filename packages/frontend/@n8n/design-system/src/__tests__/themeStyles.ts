import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { preprocessCSS, resolveConfig } from 'vite';

const packageRoot = process.cwd();
const themeFile = resolve(packageRoot, 'src/css/index.scss');

/**
 * Compile `src/css/index.scss` and append it to `document.head`.
 * Call `.remove()` on the returned element in `afterAll`.
 */
export async function mountDesignSystemThemeStyle(): Promise<HTMLStyleElement> {
	const config = await resolveConfig(
		{
			configFile: false,
			root: packageRoot,
			logLevel: 'silent',
		},
		'serve',
	);
	const { code } = await preprocessCSS(readFileSync(themeFile, 'utf8'), themeFile, config);
	const style = document.createElement('style');
	style.textContent = code;
	document.head.append(style);
	return style;
}

function hasCssRules(rule: CSSRule): rule is CSSGroupingRule {
	return 'cssRules' in rule;
}

/**
 * Read the last `display` declaration for `element::-webkit-scrollbar`.
 * jsdom does not implement `getComputedStyle(element, pseudoElement)`.
 */
export function getWebkitScrollbarDisplay(element: HTMLElement, sheet: CSSStyleSheet): string {
	let display = '';

	const visitRules = (rules: CSSRuleList) => {
		for (const rule of rules) {
			if (rule instanceof CSSStyleRule) {
				const ruleDisplay = rule.style.getPropertyValue('display').trim();
				if (!ruleDisplay) continue;

				for (const rawSelector of rule.selectorText.split(',')) {
					const selector = rawSelector.trim();
					if (!selector.endsWith('::-webkit-scrollbar')) continue;
					const baseSelector = selector.slice(0, -'::-webkit-scrollbar'.length).trim();
					if (!baseSelector) continue;

					try {
						if (element.matches(baseSelector)) {
							display = ruleDisplay;
						}
					} catch {
						// Ignore selectors unsupported by jsdom's selector engine.
					}
				}
			} else if (hasCssRules(rule)) {
				visitRules(rule.cssRules);
			}
		}
	};

	visitRules(sheet.cssRules);
	return display;
}

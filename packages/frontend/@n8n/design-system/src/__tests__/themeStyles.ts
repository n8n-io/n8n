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
 * Read the last declaration of `property` for `element` plus one of `pseudoElements`,
 * for example `::first-letter`. Rules are compared in source order, not by specificity.
 * jsdom does not implement `getComputedStyle(element, pseudoElement)`.
 */
export function getPseudoElementProperty(
	element: HTMLElement,
	sheet: CSSStyleSheet,
	pseudoElements: string[],
	property: string,
): string {
	let value = '';
	const longestFirst = [...pseudoElements].sort((a, b) => b.length - a.length);

	const visitRules = (rules: CSSRuleList) => {
		for (const rule of rules) {
			if (rule instanceof CSSStyleRule) {
				const ruleValue = rule.style.getPropertyValue(property).trim();
				if (!ruleValue) continue;

				for (const rawSelector of rule.selectorText.split(',')) {
					const selector = rawSelector.trim();
					const pseudoElement = longestFirst.find((suffix) => selector.endsWith(suffix));
					if (!pseudoElement) continue;
					const baseSelector = selector.slice(0, -pseudoElement.length).trim();
					if (!baseSelector) continue;

					try {
						if (element.matches(baseSelector)) {
							value = ruleValue;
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
	return value;
}

/**
 * Read the last `display` declaration for `element::-webkit-scrollbar`.
 */
export function getWebkitScrollbarDisplay(element: HTMLElement, sheet: CSSStyleSheet): string {
	return getPseudoElementProperty(element, sheet, ['::-webkit-scrollbar'], 'display');
}

#!/usr/bin/env node
/**
 * WCAG 2.x AA contrast check for foreground/background/type tuples.
 *
 * Usage:
 *   node contrast.mjs '[["#111","#fff","text"],["#888","#fff","solid"]]'
 *   echo '[["#111","#fff","text"]]' | node contrast.mjs
 *
 * Background is one color, or a layer list with the top layer first:
 *   ["#c00", ["oklch(100% 0 0 / 0.1)", "oklch(26.86% 0 0)"], "text"]
 *
 * Types and AA thresholds:
 *   text        normal text           4.5:1
 *   large-text  >= 24px or >= 18.66px bold  3:1
 *   solid       icons and fills that are the only cue for a control or state  3:1
 *
 * Colors: hex (#rgb, #rgba, #rrggbb, #rrggbbaa), rgb[a](), hsl[a](), oklch().
 * A foreground with alpha is composited over the background.
 * Background layers are composited from the bottom up. The bottom layer must be opaque.
 *
 * Each unique (fg, bg, type) is checked once. Duplicates are counted, not re-checked.
 * Exit code: 0 when all pass, 1 when one or more fail, 2 on bad input.
 */

import { pathToFileURL } from 'node:url';

export const THRESHOLDS = { text: 4.5, 'large-text': 3, solid: 3 };

function clamp01(value) {
	return Math.min(1, Math.max(0, value));
}

function parseNumber(token, scale) {
	const trimmed = token.trim();
	if (trimmed.endsWith('%')) return (parseFloat(trimmed) / 100) * scale;
	return parseFloat(trimmed);
}

function parseAlpha(token) {
	if (token === undefined) return 1;
	const trimmed = token.trim();
	return clamp01(trimmed.endsWith('%') ? parseFloat(trimmed) / 100 : parseFloat(trimmed));
}

function splitArgs(inner) {
	/** Supports both "a, b, c, d" and "a b c / d" syntaxes **/
	const [main, slashAlpha] = inner.split('/');
	const parts = main.split(/[\s,]+/).filter(Boolean);
	if (slashAlpha !== undefined) parts.push(slashAlpha.trim());
	return parts;
}

function hslToRgb(h, s, l) {
	const hue = (((h % 360) + 360) % 360) / 360;
	if (s === 0) return [l, l, l];
	const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
	const p = 2 * l - q;
	const channel = (t) => {
		let x = t;
		if (x < 0) x += 1;
		if (x > 1) x -= 1;
		if (x < 1 / 6) return p + (q - p) * 6 * x;
		if (x < 1 / 2) return q;
		if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
		return p;
	};
	return [channel(hue + 1 / 3), channel(hue), channel(hue - 1 / 3)];
}

function oklchToRgb(l, c, h) {
	const rad = (h * Math.PI) / 180;
	const a = c * Math.cos(rad);
	const b = c * Math.sin(rad);
	const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
	const linear = [
		4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
		-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
		-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
	];
	return linear.map((v) => {
		const x = clamp01(v);
		return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
	});
}

/** Returns { rgb: [r,g,b] in 0..1, alpha: 0..1 } **/
export function parseColor(input) {
	const value = String(input).trim().toLowerCase();

	const hex = value.match(/^#([0-9a-f]{3,8})$/);
	if (hex) {
		let digits = hex[1];
		if (digits.length === 3 || digits.length === 4) {
			digits = [...digits].map((d) => d + d).join('');
		}
		if (digits.length !== 6 && digits.length !== 8) throw new Error(`Invalid hex color: ${input}`);
		const bytes = digits.match(/../g).map((pair) => parseInt(pair, 16) / 255);
		return { rgb: bytes.slice(0, 3), alpha: bytes[3] ?? 1 };
	}

	const fn = value.match(/^(rgba?|hsla?|oklch)\((.+)\)$/);
	if (!fn) throw new Error(`Unsupported color: ${input}`);
	const [, name, inner] = fn;
	/** CSS Color 4: `none` is a missing component and counts as 0 **/
	const args = splitArgs(inner).map((t) => (t === 'none' ? '0' : t));
	if (args.length < 3 || args.length > 4) {
		throw new Error(`Color needs 3 components and an optional alpha: ${input}`);
	}
	const color = parseFunctionColor(name, args);
	if (![...color.rgb, color.alpha].every(Number.isFinite)) {
		throw new Error(`Invalid color value: ${input}`);
	}
	return color;
}

function parseFunctionColor(name, args) {

	if (name.startsWith('rgb')) {
		const rgb = args.slice(0, 3).map((t) => clamp01(parseNumber(t, 255) / 255));
		return { rgb, alpha: parseAlpha(args[3]) };
	}
	if (name.startsWith('hsl')) {
		const h = parseFloat(args[0]);
		/** Bare numbers for saturation and lightness mean percent (CSS Color 4) **/
		const percent = (t) => (t.trim().endsWith('%') ? parseNumber(t, 1) : parseFloat(t) / 100);
		const s = clamp01(percent(args[1]));
		const l = clamp01(percent(args[2]));
		return { rgb: hslToRgb(h, s, l), alpha: parseAlpha(args[3]) };
	}
	const l = parseNumber(args[0], 1);
	const c = parseNumber(args[1], 0.4);
	const h = args[2] === 'none' ? 0 : parseFloat(args[2]);
	return { rgb: oklchToRgb(l, c, h), alpha: parseAlpha(args[3]) };
}

function composite(top, bottom) {
	return top.rgb.map((channel, i) => channel * top.alpha + bottom[i] * (1 - top.alpha));
}

function luminance([r, g, b]) {
	const linear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function toLayers(background) {
	const layers = Array.isArray(background) ? background : [background];
	if (layers.length === 0) throw new Error('Background layer list is empty');
	return layers;
}

function flattenBackground(background) {
	const layers = toLayers(background).map(parseColor);
	const base = layers[layers.length - 1];
	if (base.alpha < 1) {
		throw new Error(
			`Background has no opaque base: ${JSON.stringify(background)}. Add the color under it as the last layer.`,
		);
	}
	return layers.slice(0, -1).reduceRight((under, layer) => composite(layer, under), base.rgb);
}

export function contrastRatio(foreground, background) {
	const bg = flattenBackground(background);
	const fg = composite(parseColor(foreground), bg);
	const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

function normalizeKey(foreground, background, type) {
	const squash = (s) => String(s).trim().toLowerCase().replace(/\s+/g, ' ');
	const bg = toLayers(background).map(squash).join(' > ');
	return `${squash(foreground)}|${bg}|${type}`;
}

/**
 * Checks tuples of [foreground, background, type].
 * Each unique combination is computed once. `count` shows how many tuples matched it.
 **/
export function checkContrast(tuples) {
	if (!Array.isArray(tuples)) throw new Error('Input must be an array of [fg, bg, type] tuples');
	const results = new Map();

	for (const tuple of tuples) {
		if (!Array.isArray(tuple) || tuple.length < 2) {
			throw new Error(`Invalid tuple: ${JSON.stringify(tuple)}`);
		}
		const [foreground, background, type = 'text'] = tuple;
		if (!(type in THRESHOLDS)) {
			throw new Error(`Unknown type "${type}". Use: ${Object.keys(THRESHOLDS).join(', ')}`);
		}
		const key = normalizeKey(foreground, background, type);
		const existing = results.get(key);
		if (existing) {
			existing.count += 1;
			continue;
		}
		const ratio = contrastRatio(foreground, background);
		const required = THRESHOLDS[type];
		results.set(key, {
			foreground,
			background,
			type,
			ratio: Math.round(ratio * 100) / 100,
			required,
			pass: ratio >= required,
			count: 1,
		});
	}

	return [...results.values()];
}

async function readStdin() {
	let data = '';
	for await (const chunk of process.stdin) data += chunk;
	return data;
}

async function main() {
	const raw = process.argv[2] ?? (process.stdin.isTTY ? '' : await readStdin());
	if (!raw.trim()) {
		console.error('Usage: node contrast.mjs \'[["#111","#fff","text"]]\'');
		process.exit(2);
	}
	let results;
	try {
		results = checkContrast(JSON.parse(raw));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(2);
	}
	for (const r of results) {
		const status = r.pass ? 'PASS' : 'FAIL';
		console.log(
			`${status}  ${r.ratio.toFixed(2)}:1 (needs ${r.required}:1)  ${r.type}  fg=${r.foreground} bg=${toLayers(r.background).join(' > ')}  x${r.count}`,
		);
	}
	process.exit(results.every((r) => r.pass) ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	await main();
}

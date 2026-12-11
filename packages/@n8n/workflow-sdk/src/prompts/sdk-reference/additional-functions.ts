/**
 * Additional SDK helpers and methods.
 */
export const ADDITIONAL_FUNCTIONS = `## Additional Helpers
- \`ph('hint')\` — user-input placeholder; place directly as param value (for resource locators, inside \`value\`).
- \`rl(mode, value)\` — Resource Locator (\`{ __rl: true, mode, value }\`). \`ref(nodeOrName, 'path')\` — \`'={{ $("Node").item.json.path }}'\`. \`fromAi(key, desc, type?, def?)\` — AI tool param.
- \`sticky(content, nodes?, opts?)\` — canvas note; must still be added via \`.add(note)\` (\`nodes\` only sizes/anchors it).
- \`.output(n)\` (0-based multi-output), \`.onError(handler)\` (sets \`onError: 'continueErrorOutput'\`).
- Direct subnode keys in \`n(..., opts)\`: \`model\`, \`memory\`, \`tools\`, \`outputParser\`, \`embedding\`, \`vectorStore\`, \`retriever\`, \`documentLoader\`, \`textSplitter\`, \`reranker\`.`;

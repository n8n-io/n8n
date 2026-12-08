export * from './ast';
export { getExpressionCode, getParsedExpression } from './ExpressionBuilder';
export type { ExpressionAnalysis, ParsedCode } from './ExpressionBuilder';
export { splitExpression } from './ExpressionSplitter';
export type { ExpressionChunk, ExpressionCode, ExpressionText } from './ExpressionSplitter';
export type { namedTypes } from 'ast-types';
export type { ExpressionKind, SpreadElementKind } from 'ast-types/lib/gen/kinds';

export const DATA_NODE_NAME = '___n8n_data';

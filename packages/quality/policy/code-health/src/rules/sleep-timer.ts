import { Node } from 'ts-morph';
import type { CallExpression } from 'ts-morph';

export function sleepTimer(newExpr: Node): CallExpression | undefined {
	if (!Node.isNewExpression(newExpr)) return undefined;
	if (newExpr.getExpression().getText() !== 'Promise') return undefined;
	const args = newExpr.getArguments();
	if (args.length !== 1) return undefined;

	const executor = args[0];
	if (!Node.isArrowFunction(executor) && !Node.isFunctionExpression(executor)) return undefined;

	const params = executor.getParameters();
	if (params.length !== 1) return undefined;
	const resolveName = params[0].getName();
	const body = executor.getBody();

	let callExpr: Node | undefined;
	if (Node.isCallExpression(body)) {
		callExpr = body;
	} else if (Node.isBlock(body) && body.getStatements().length === 1) {
		const stmt = body.getStatements()[0];
		if (Node.isExpressionStatement(stmt) && Node.isCallExpression(stmt.getExpression())) {
			callExpr = stmt.getExpression();
		} else if (
			Node.isReturnStatement(stmt) &&
			stmt.getExpression() &&
			Node.isCallExpression(stmt.getExpression())
		) {
			callExpr = stmt.getExpression();
		}
	}

	if (!callExpr || !Node.isCallExpression(callExpr)) return undefined;
	if (callExpr.getExpression().getText() !== 'setTimeout') return undefined;
	const firstArg = callExpr.getArguments()[0];
	if (!firstArg) return undefined;

	if (Node.isIdentifier(firstArg) && firstArg.getText() === resolveName) return callExpr;
	if (Node.isArrowFunction(firstArg) || Node.isFunctionExpression(firstArg)) {
		const thunkBody = firstArg.getBody();
		if (Node.isCallExpression(thunkBody) && thunkBody.getExpression().getText() === resolveName) {
			return callExpr;
		}
	}
	return undefined;
}

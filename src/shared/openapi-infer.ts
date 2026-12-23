import { resolve } from 'node:path';
import ts from 'typescript';

/**
 * Response schemas for every route without `@Returns`, read from the controller method's TypeScript return type.
 * Keys are Nest operation ids (`Controller_method`). Only `pnpm openapi:emit` loads this (typescript is a dev dependency).
 */
export type Schema = Record<string, unknown>;

const HTTP = new Set(['Get', 'Post', 'Put', 'Patch', 'Delete']);
const MAX_DEPTH = 8;

export function inferResponses(tsconfig = 'tsconfig.build.json', only: (file: string) => boolean = (f) => /controllers?\.ts$/.test(f)): Map<string, Schema> {
  const path = resolve(tsconfig);
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile(path, ts.sys.readFile).config, ts.sys, resolve(path, '..'));
  const program = ts.createProgram(config.fileNames, config.options);
  const checker = program.getTypeChecker();
  const out = new Map<string, Schema>();
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile || !only(file.fileName)) continue;
    file.forEachChild((node) => {
      if (!ts.isClassDeclaration(node) || !node.name) return;
      for (const member of node.members) {
        if (!ts.isMethodDeclaration(member) || !(ts.getDecorators(member) ?? []).some((d) => HTTP.has(decoratorName(d)))) continue;
        const signature = checker.getSignatureFromDeclaration(member)!;
        const schema = toSchema(checker, checker.getReturnTypeOfSignature(signature), 0, new Set());
        if (schema) out.set(`${node.name.text}_${member.name.getText()}`, schema);
      }
    });
  }
  return out;
}

const decoratorName = (d: ts.Decorator) => (ts.isCallExpression(d.expression) ? d.expression.expression.getText() : d.expression.getText());

const NOTHING = ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never;

/** JSON Schema (OpenAPI 3.0) of what `JSON.stringify` makes of a value of this type; undefined = no body. */
function toSchema(checker: ts.TypeChecker, type: ts.Type, depth: number, seen: Set<ts.Type>): Schema | undefined {
  const awaited = checker.getAwaitedType(type) ?? type;
  const f = awaited.flags;
  if (f & NOTHING) return undefined;
  if (f & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return {};
  if (f & ts.TypeFlags.Null) return { nullable: true, enum: [null] };
  if (awaited.isStringLiteral()) return { type: 'string', enum: [awaited.value] };
  if (awaited.isNumberLiteral()) return { type: 'number', enum: [awaited.value] };
  if (f & ts.TypeFlags.BooleanLike) return { type: 'boolean' };
  if (f & (ts.TypeFlags.StringLike | ts.TypeFlags.BigIntLike)) return { type: 'string' };
  if (f & ts.TypeFlags.NumberLike) return { type: 'number' };
  if (awaited.isUnion()) return union(checker, awaited.types, depth, seen);

  const name = awaited.getSymbol()?.getName();
  if (name === 'Date') return { type: 'string', format: 'date-time' };
  if (name === 'StreamableFile' || name === 'Buffer') return { type: 'string', format: 'binary' };
  // Branded primitives (`string & { … }`).
  if (awaited.isIntersection()) {
    const primitive = awaited.types.find((t) => t.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike));
    if (primitive) return toSchema(checker, primitive, depth, seen);
  }
  if (depth >= MAX_DEPTH || seen.has(awaited)) return {};
  const inside = new Set(seen).add(awaited);
  const next = (t: ts.Type) => toSchema(checker, t, depth + 1, inside) ?? {};

  if (checker.isTupleType(awaited)) {
    const items = checker.getTypeArguments(awaited as ts.TypeReference);
    return { type: 'array', items: union(checker, items, depth + 1, inside) ?? {} };
  }
  if (checker.isArrayType(awaited)) return { type: 'array', items: next(checker.getTypeArguments(awaited as ts.TypeReference)[0]!) };

  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  for (const p of checker.getPropertiesOfType(awaited)) {
    const t = checker.getTypeOfSymbol(p);
    if (t.getCallSignatures().length || p.getName().startsWith('__@')) continue;
    const schema = toSchema(checker, t, depth + 1, inside);
    if (!schema) continue;
    properties[p.getName()] = schema;
    const optional = p.flags & ts.SymbolFlags.Optional || (t.isUnion() && t.types.some((u) => u.flags & ts.TypeFlags.Undefined));
    if (!optional) required.push(p.getName());
  }
  const index = checker.getIndexTypeOfType(awaited, ts.IndexKind.String);
  return {
    type: 'object',
    ...(Object.keys(properties).length && { properties }),
    ...(required.length && { required }),
    ...(index && { additionalProperties: next(index) }),
  };
}

function union(checker: ts.TypeChecker, types: readonly ts.Type[], depth: number, seen: Set<ts.Type>): Schema | undefined {
  const nullable = types.some((t) => t.flags & ts.TypeFlags.Null);
  const parts = types.filter((t) => !(t.flags & (ts.TypeFlags.Null | NOTHING)));
  const all = parts.map((t) => toSchema(checker, t, depth, seen)).filter((s): s is Schema => !!s);
  if (!all.length) return nullable ? { nullable: true, enum: [null] } : undefined;
  if (all.some((s) => !Object.keys(s).length)) return {};
  const unique = [...new Map(all.map((s) => [JSON.stringify(s), s])).values()];
  let schema: Schema;
  if (unique.every((s) => s.type === 'boolean')) schema = { type: 'boolean' };
  else if (unique.every((s) => s.type === 'string' && s.enum)) schema = { type: 'string', enum: unique.flatMap((s) => s.enum as string[]) };
  else schema = unique.length === 1 ? unique[0]! : { anyOf: unique };
  if (!nullable) return schema;
  // openapi-typescript only adds `null` to an enum that lists it.
  return { ...schema, nullable: true, ...(schema.enum ? { enum: [...(schema.enum as unknown[]), null] } : {}) };
}

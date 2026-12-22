/**
 * Sandboxed Formula AST parser and evaluator (FR-DYN-08, docs/04_DYNAMIC_ENGINE.md §6.2).
 * Never uses eval() or new Function().
 */

export type FormulaValue = string | number | boolean | null;

export type AstNode =
  | { type: "literal"; value: FormulaValue }
  | { type: "ident"; name: string }
  | { type: "unary"; op: "!" | "-"; expr: AstNode }
  | { type: "binary"; op: string; left: AstNode; right: AstNode }
  | { type: "call"; name: string; args: AstNode[] };

interface Token {
  kind: "num" | "str" | "bool" | "ident" | "op" | "paren" | "comma";
  value: string;
}

const MAX_FORMULA_LENGTH = 1000;
const MAX_AST_DEPTH = 12;
const MAX_AST_NODES = 100;

const ALLOWED_FUNCTIONS = new Set([
  "IF",
  "ROUND",
  "MIN",
  "MAX",
  "ABS",
  "CONCAT",
  "LOWER",
  "UPPER",
  "LEN",
  "COALESCE",
  "DAYS_BETWEEN",
  "ADD_DAYS",
  "TODAY",
]);

function tokenize(input: string): Token[] {
  if (input.length > MAX_FORMULA_LENGTH) {
    throw new Error("Formula exceeds maximum length of 1000 characters");
  }
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ kind: "paren", value: ch });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma", value: "," });
      i++;
      continue;
    }
    const two = input.slice(i, i + 2);
    if (two === "||" || two === "&&" || two === "==" || two === "!=" || two === "<=" || two === ">=") {
      tokens.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    if ("+-*/<>!".includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let str = "";
      while (i < input.length && input[i] !== quote) {
        if (input[i] === "\\" && i + 1 < input.length) {
          i++;
        }
        str += input[i];
        i++;
      }
      if (input[i] !== quote) {
        throw new Error("Unterminated string literal");
      }
      i++;
      tokens.push({ kind: "str", value: str });
      continue;
    }
    if (/\d/.test(ch)) {
      let num = "";
      while (i < input.length && /[\d.]/.test(input[i]!)) {
        num += input[i];
        i++;
      }
      if (!/^\d+(\.\d+)?$/.test(num)) {
        throw new Error(`Invalid number literal: ${num}`);
      }
      tokens.push({ kind: "num", value: num });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let ident = "";
      while (i < input.length && /[a-zA-Z0-9_.]/.test(input[i]!)) {
        ident += input[i];
        i++;
      }
      if (ident === "true" || ident === "false") {
        tokens.push({ kind: "bool", value: ident });
      } else {
        tokens.push({ kind: "ident", value: ident });
      }
      continue;
    }
    throw new Error(`Unexpected character in formula: ${ch}`);
  }
  return tokens;
}

export function parseFormulaAst(expression: string): AstNode {
  const tokens = tokenize(expression);
  let pos = 0;
  let nodeCount = 0;

  function bumpNode(): void {
    nodeCount++;
    if (nodeCount > MAX_AST_NODES) {
      throw new Error(`Formula exceeds maximum of ${MAX_AST_NODES} AST nodes`);
    }
  }

  function peek(): Token | undefined {
    return tokens[pos];
  }

  function consume(): Token {
    const t = tokens[pos];
    if (!t) throw new Error("Unexpected end of formula");
    pos++;
    return t;
  }

  function parseOr(depth: number): AstNode {
    if (depth > MAX_AST_DEPTH) throw new Error(`Formula exceeds max depth of ${MAX_AST_DEPTH}`);
    let left = parseAnd(depth);
    while (peek()?.kind === "op" && peek()?.value === "||") {
      consume();
      bumpNode();
      left = { type: "binary", op: "||", left, right: parseAnd(depth + 1) };
    }
    return left;
  }

  function parseAnd(depth: number): AstNode {
    let left = parseCmp(depth);
    while (peek()?.kind === "op" && peek()?.value === "&&") {
      consume();
      bumpNode();
      left = { type: "binary", op: "&&", left, right: parseCmp(depth + 1) };
    }
    return left;
  }

  function parseCmp(depth: number): AstNode {
    const left = parseAdd(depth);
    const t = peek();
    if (t?.kind === "op" && ["==", "!=", "<", "<=", ">", ">="].includes(t.value)) {
      consume();
      bumpNode();
      return { type: "binary", op: t.value, left, right: parseAdd(depth + 1) };
    }
    return left;
  }

  function parseAdd(depth: number): AstNode {
    let left = parseMul(depth);
    while (peek()?.kind === "op" && (peek()?.value === "+" || peek()?.value === "-")) {
      const op = consume().value;
      bumpNode();
      left = { type: "binary", op, left, right: parseMul(depth + 1) };
    }
    return left;
  }

  function parseMul(depth: number): AstNode {
    let left = parseUnary(depth);
    while (peek()?.kind === "op" && (peek()?.value === "*" || peek()?.value === "/")) {
      const op = consume().value;
      bumpNode();
      left = { type: "binary", op, left, right: parseUnary(depth + 1) };
    }
    return left;
  }

  function parseUnary(depth: number): AstNode {
    if (depth > MAX_AST_DEPTH) throw new Error(`Formula exceeds max depth of ${MAX_AST_DEPTH}`);
    const t = peek();
    if (t?.kind === "op" && (t.value === "!" || t.value === "-")) {
      consume();
      bumpNode();
      return { type: "unary", op: t.value, expr: parseUnary(depth + 1) };
    }
    return parsePrimary(depth);
  }

  function parsePrimary(depth: number): AstNode {
    if (depth > MAX_AST_DEPTH) throw new Error(`Formula exceeds max depth of ${MAX_AST_DEPTH}`);
    const t = consume();
    bumpNode();

    if (t.kind === "num") return { type: "literal", value: Number(t.value) };
    if (t.kind === "str") return { type: "literal", value: t.value };
    if (t.kind === "bool") return { type: "literal", value: t.value === "true" };
    if (t.kind === "paren" && t.value === "(") {
      const inner = parseOr(depth + 1);
      const close = consume();
      if (close.kind !== "paren" || close.value !== ")") {
        throw new Error("Expected closing parenthesis");
      }
      return inner;
    }
    if (t.kind === "ident") {
      if (peek()?.kind === "paren" && peek()?.value === "(") {
        const fnName = t.value.toUpperCase();
        if (!ALLOWED_FUNCTIONS.has(fnName)) {
          throw new Error(`Function not allowed: ${t.value}`);
        }
        consume();
        const args: AstNode[] = [];
        if (!(peek()?.kind === "paren" && peek()?.value === ")")) {
          args.push(parseOr(depth + 1));
          while (peek()?.kind === "comma") {
            consume();
            args.push(parseOr(depth + 1));
          }
        }
        const close = consume();
        if (close.kind !== "paren" || close.value !== ")") {
          throw new Error("Expected closing parenthesis after function arguments");
        }
        return { type: "call", name: fnName, args };
      }
      return { type: "ident", name: t.value };
    }
    throw new Error(`Unexpected token: ${t.value}`);
  }

  const ast = parseOr(1);
  if (pos < tokens.length) {
    throw new Error(`Unexpected trailing token: ${tokens[pos]?.value}`);
  }
  return ast;
}

export function evaluateFormulaAst(
  node: AstNode,
  scope: Record<string, FormulaValue>,
): FormulaValue {
  switch (node.type) {
    case "literal":
      return node.value;
    case "ident":
      return scope[node.name] ?? null;
    case "unary": {
      const val = evaluateFormulaAst(node.expr, scope);
      if (node.op === "!") return !Boolean(val);
      return typeof val === "number" && Number.isFinite(val) ? -val : null;
    }
    case "binary": {
      if (node.op === "&&") {
        return Boolean(evaluateFormulaAst(node.left, scope)) && Boolean(evaluateFormulaAst(node.right, scope));
      }
      if (node.op === "||") {
        return Boolean(evaluateFormulaAst(node.left, scope)) || Boolean(evaluateFormulaAst(node.right, scope));
      }
      const l = evaluateFormulaAst(node.left, scope);
      const r = evaluateFormulaAst(node.right, scope);
      switch (node.op) {
        case "==":
          return l === r;
        case "!=":
          return l !== r;
        case "<":
          return typeof l === "number" && typeof r === "number" ? l < r : null;
        case "<=":
          return typeof l === "number" && typeof r === "number" ? l <= r : null;
        case ">":
          return typeof l === "number" && typeof r === "number" ? l > r : null;
        case ">=":
          return typeof l === "number" && typeof r === "number" ? l >= r : null;
        case "+":
          if (typeof l === "number" && typeof r === "number") return l + r;
          if (typeof l === "string" && typeof r === "string") return l + r;
          return null;
        case "-":
          return typeof l === "number" && typeof r === "number" ? l - r : null;
        case "*":
          return typeof l === "number" && typeof r === "number" ? l * r : null;
        case "/":
          if (typeof l !== "number" || typeof r !== "number" || r === 0) return null;
          return l / r;
        default:
          return null;
      }
    }
    case "call": {
      const args = node.args.map((a) => evaluateFormulaAst(a, scope));
      switch (node.name) {
        case "IF":
          return Boolean(args[0]) ? (args[1] ?? null) : (args[2] ?? null);
        case "ROUND": {
          const n = args[0];
          const d = typeof args[1] === "number" ? Math.trunc(args[1]) : 0;
          if (typeof n !== "number" || !Number.isFinite(n)) return null;
          const factor = 10 ** Math.min(Math.max(d, 0), 6);
          return Math.round(n * factor) / factor;
        }
        case "MIN": {
          const nums = args.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
          return nums.length > 0 ? Math.min(...nums) : null;
        }
        case "MAX": {
          const nums = args.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
          return nums.length > 0 ? Math.max(...nums) : null;
        }
        case "ABS":
          return typeof args[0] === "number" ? Math.abs(args[0]) : null;
        case "CONCAT":
          return args.map((a) => (a === null ? "" : String(a))).join("");
        case "LOWER":
          return typeof args[0] === "string" ? args[0].toLowerCase() : null;
        case "UPPER":
          return typeof args[0] === "string" ? args[0].toUpperCase() : null;
        case "LEN":
          return typeof args[0] === "string" ? args[0].length : null;
        case "COALESCE":
          return args.find((a) => a !== null && a !== undefined) ?? null;
        case "TODAY":
          return new Date().toISOString().slice(0, 10);
        case "DAYS_BETWEEN": {
          if (typeof args[0] !== "string" || typeof args[1] !== "string") return null;
          const t1 = Date.parse(args[0]);
          const t2 = Date.parse(args[1]);
          if (Number.isNaN(t1) || Number.isNaN(t2)) return null;
          return Math.round((t2 - t1) / 86_400_000);
        }
        case "ADD_DAYS": {
          if (typeof args[0] !== "string" || typeof args[1] !== "number") return null;
          const ms = Date.parse(args[0]);
          if (Number.isNaN(ms)) return null;
          return new Date(ms + Math.trunc(args[1]) * 86_400_000).toISOString().slice(0, 10);
        }
        default:
          return null;
      }
    }
  }
}

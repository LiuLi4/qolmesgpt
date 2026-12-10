import { createRequire } from "node:module";
import { extname } from "node:path";
import TreeSitter, { type Node, type Language } from "@vscode/tree-sitter-wasm";

const require = createRequire(import.meta.url);
const grammars: Record<string, string> = { ".go": "go", ".ts": "typescript", ".tsx": "tsx", ".js": "javascript", ".py": "python", ".java": "java" };
const languages = new Map<string, Promise<Language>>();
let initialized: Promise<void> | undefined;
const functions = ["function_declaration", "method_declaration", "function_definition", "method_definition", "arrow_function"];
const identifiers = ["identifier", "field_identifier", "property_identifier", "type_identifier"];

function symbol(node: Node | null | undefined): string | undefined {
  if (!node || !identifiers.includes(node.type) || node.endIndex - node.startIndex > 96) return;
  return /^[A-Za-z_$][\w$]*$/.test(node.text) ? node.text : undefined;
}
function names(node: Node): string[] {
  return [...new Set(node.descendantsOfType(identifiers).map(symbol).filter((s): s is string => !!s))].slice(0, 24);
}

export interface SourceFact {
  line: number;
  symbol: string;
  kind: "test declaration" | "matching condition" | "symbol definition" | "literal reference";
  /** When the hit sits in an if body, which arm of the enclosing condition reaches it. */
  arm?: "consequence" | "alternative";
  steps?: { line: number; kind: string; identifiers: string[]; operators?: string[]; literals?: string[] }[];
  calls?: string[];
  durations?: { line: number; name: string; amount: number; unit: string }[];
}

/** Export syntax roles, identifiers and common condition sentinels. Raw source and arbitrary literals stay local. */
export async function inspectSource(file: string, source: string, hits: { line: number; term: string }[], definitions: boolean, deadline: number): Promise<SourceFact[]> {
  const grammar = grammars[extname(file)];
  if (!grammar || Buffer.byteLength(source) > 240_000 || Date.now() >= deadline) return [];
  initialized ??= TreeSitter.Parser.init();
  await initialized;
  let language = languages.get(grammar);
  if (!language) {
    language = TreeSitter.Language.load(require.resolve(`@vscode/tree-sitter-wasm/wasm/tree-sitter-${grammar}.wasm`));
    languages.set(grammar, language);
  }
  const parser = new TreeSitter.Parser();
  try {
    parser.setLanguage(await language);
    const tree = parser.parse(source, null, { progressCallback: () => Date.now() >= deadline });
    if (!tree) return [];
    try {
      const facts: SourceFact[] = [];
      const lines = source.split("\n");
      const seen = new Set<string>();
      for (const hit of hits) {
        if (Date.now() >= deadline || facts.length >= 8) break;
        const row = hit.line - 1;
        const line = lines[row] ?? "";
        for (let at = line.indexOf(hit.term); at >= 0; at = line.indexOf(hit.term, at + hit.term.length)) {
          if (!hit.term || Date.now() >= deadline) break;
          const leaf = tree.rootNode.namedDescendantForPosition({ row, column: at }, { row, column: at + hit.term.length });
          const fact = leaf && describe(leaf, hit, file, definitions, deadline);
          if (!fact) continue;
          const key = fact.symbol + ":" + fact.kind + ":" + fact.line;
          if (!seen.has(key)) { seen.add(key); facts.push(fact); }
          break;
        }
      }
      return facts;
    } finally { tree.delete(); }
  } finally { parser.delete(); }
}

function describe(leaf: Node, hit: { line: number; term: string }, file: string, definitions: boolean, deadline: number): SourceFact | undefined {
  let fn: Node | null = leaf;
  let guard: Node | null = null;
  let arm: SourceFact["arm"];
  for (; fn && !functions.includes(fn.type); fn = fn.parent) {
    if (/comment/.test(fn.type)) return;
    if (!guard && fn.type === "if_statement") {
      const condition = fn.childForFieldName("condition");
      const consequence = fn.childForFieldName("consequence");
      const alternative = fn.childForFieldName("alternative");
      if (condition && condition.startIndex <= leaf.startIndex && condition.endIndex >= leaf.endIndex) guard = fn;
      // An error literal is usually emitted inside the guarded body, not in the condition itself.
      else if (consequence && consequence.startIndex <= leaf.startIndex && consequence.endIndex >= leaf.endIndex) { guard = fn; arm = "consequence"; }
      else if (alternative && alternative.startIndex <= leaf.startIndex && alternative.endIndex >= leaf.endIndex) { guard = fn; arm = "alternative"; }
    }
  }
  if (!fn || fn.hasError) return;
  const declarationName = fn.childForFieldName("name") ?? (fn.type === "arrow_function" ? fn.parent?.childForFieldName("name") : null);
  const name = symbol(declarationName);
  if (!name) return;
  const declaration = fn.startPosition.row + 1;
  const isTest = /(?:^|\/)(?:tests?|__tests__)(?:\/|_)|_test\.go$|(?:Test|Tests)\.java$|\.(?:test|spec)\.[jt]sx?$|_test\.py$/i.test(file);
  if (isTest) return !definitions && /^(?:Test|test)/.test(name) ? { line: declaration, symbol: name, kind: "test declaration" } : undefined;
  if (definitions && !(name === hit.term && declarationName?.startIndex === leaf.startIndex)) return;
  const fact: SourceFact = { line: definitions ? declaration : hit.line, symbol: name, kind: definitions ? "symbol definition" : guard ? "matching condition" : "literal reference", ...(arm ? { arm } : {}) };
  if (!definitions && !guard) {
    let parent = leaf.parent;
    while (parent && parent.id !== fn.id && !["statement_list", "block"].includes(parent.type)) {
      if (["call_expression", "call", "method_invocation"].includes(parent.type)) {
        fact.steps = [{ line: hit.line, kind: "call", identifiers: names(parent) }];
        break;
      }
      parent = parent.parent;
    }
    return fact;
  }
  const scope = guard ?? fn;
  const skipArm = arm === "consequence" ? scope.childForFieldName("alternative") : arm === "alternative" ? scope.childForFieldName("consequence") : null;
  fact.steps = [];
  const calls = new Set<string>();
  let visited = 0;
  function collect(node: Node, depth = 0) {
    if (++visited > 1_200 || depth > 48 || Date.now() >= deadline || fact.steps!.length >= 24 || node.startPosition.row - scope.startPosition.row > 90) return;
    if (node !== scope && functions.includes(node.type)) return;
    const condition = node.childForFieldName("condition");
    if (condition || /^(return_statement|call_expression|call|method_invocation)$/.test(node.type)) {
      const value = condition ?? node;
      const ids = names(value);
      for (const call of [value, ...value.descendantsOfType(["call_expression", "call", "method_invocation"])]) {
        const target = call?.childForFieldName("function") ?? call?.childForFieldName("name");
        const called = symbol(target) ?? symbol(target?.lastNamedChild);
        if (called && called.length >= 8 && calls.size < 12) calls.add(called);
      }
      const operators = value.descendantsOfType(["!", "!=", "==", "===", "!==", "<", ">", "<=", ">=", "&&", "||", "not"]).slice(0, 16).map(op => op!.type);
      const literals = condition ? [...new Set([
        condition, ...condition.descendantsOfType(["int_literal", "integer", "decimal_integer_literal", "number", "true", "false", "nil", "null", "none"]),
      ].map(candidate => candidate?.text ?? "").filter(value => /^(?:0|1|true|false|nil|null|None|True|False)$/.test(value)))].slice(0, 8) : [];
      if (ids.length || literals.length) fact.steps!.push({ line: node.startPosition.row + 1, kind: condition ? "condition" : node.type, identifiers: ids,
        ...(operators.length ? { operators } : {}), ...(literals.length ? { literals } : {}) });
      if (!condition) return;
    }
    for (const child of node.namedChildren) if (child && child.id !== condition?.id && child.id !== skipArm?.id) collect(child, depth + 1);
  }
  // Include the immediately preceding calls within this function; proximity is not a call edge.
  if (guard) {
    const before = fn.descendantsOfType(["call_expression", "call", "method_invocation"],
      { row: Math.max(fn.startPosition.row, guard.startPosition.row - 5), column: 0 }, guard.startPosition);
    for (const node of before) {
      if (!node || node.endIndex > guard.startIndex) continue;
      const target = node.childForFieldName("function") ?? node.childForFieldName("name");
      const called = symbol(target) ?? symbol(target?.lastNamedChild);
      if (called && called.length >= 8 && calls.size < 6) {
        calls.add(called);
        fact.steps.push({ line: node.startPosition.row + 1, kind: "preceding call", identifiers: [called] });
      }
    }
  }
  collect(scope);
  fact.calls = [...calls];
  // Report only named unit-bearing constants actually referenced by this function.
  if (definitions && file.endsWith(".go")) {
    const used = new Set(fact.steps.flatMap(step => step.identifiers));
    const durations: NonNullable<SourceFact["durations"]> = [];
    for (const spec of fn.tree.rootNode.descendantsOfType("const_spec")) {
      const name = symbol(spec?.childForFieldName("name"));
      if (!name || !used.has(name)) continue;
      const expression = spec?.childForFieldName("value");
      if (!expression || expression.endIndex - expression.startIndex > 64) continue;
      const match = /^(\d{1,6})\s*\*\s*time\.(Hour|Minute|Second|Millisecond)$/.exec(expression.text);
      if (match) durations.push({ line: spec!.startPosition.row + 1, name, amount: Number(match[1]), unit: match[2]! });
    }
    if (durations.length) fact.durations = durations;
  }
  return fact;
}

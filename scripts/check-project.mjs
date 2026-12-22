// Separate process. Input is the normalized source snapshot, never a project
// directory, tsconfig path, executable script or plugin supplied by the model.
import ts from "typescript";
import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";

const { files, compilerOptions } = JSON.parse(readFileSync(0, "utf8"));
const root = "/project";
const sources = new Map(
  Object.entries(files).map(([path, value]) => [resolve(root, path), value]),
);
const { options, errors } = ts.convertCompilerOptionsFromJson(
  compilerOptions,
  root,
);
if (errors.length) throw Error("Invalid compiler configuration");
const libs = root + "/node_modules/typescript/lib";
const modules = join(process.cwd(), "node_modules");
function read(path) {
  const key = resolve(root, path);
  if (sources.has(key)) return sources.get(key);
  const name = key.slice((root + "/node_modules/").length);
  if (
    !key.startsWith(root + "/node_modules/") ||
    !/^(?:typescript\/lib\/lib[\w.]*\.d\.ts|(?:@types\/react(?:-dom)?|csstype)\/(?:[\w.-]+\/)*(?:package\.json|[\w.-]+\.d\.ts))$/.test(
      name,
    )
  )
    return undefined;
  return ts.sys.readFile(join(modules, name));
}
const host = {
  getCurrentDirectory: () => root,
  getCanonicalFileName: (name) => name,
  useCaseSensitiveFileNames: () => true,
  getDefaultLibFileName: (opts) => libs + "/" + ts.getDefaultLibFileName(opts),
  getNewLine: () => "\n",
  fileExists: (path) => read(path) !== undefined,
  readFile: read,
  getSourceFile(path, target) {
    const text = read(path);
    return text === undefined
      ? undefined
      : ts.createSourceFile(path, text, target, true);
  },
  writeFile() {
    throw Error("Unexpected emit");
  },
};
const roots = [...sources.keys()].filter((path) => /\.[jt]sx?$/i.test(path));
const program = ts.createProgram(roots, options, host);
const issues = [];
const risks = new Set();
function issue(file, offset, code, message) {
  if (issues.length >= 5) return;
  const { line, character } = file.getLineAndCharacterOfPosition(offset);
  issues.push({
    path: file.fileName.slice(root.length + 1),
    line: line + 1,
    column: character + 1,
    code,
    message: message.slice(0, 240),
  });
}

// Match original bindings even across nested callbacks. These are signals,
// not proof of a bug (a fixed grid can legitimately use its cell index).
const checker = program.getTypeChecker();
function declaration(node) {
  return ts.isIdentifier(node)
    ? checker.getSymbolAtLocation(node)?.valueDeclaration
    : undefined;
}
function isMapIndex(node) {
  const param = declaration(node);
  if (!param || !ts.isParameter(param) || param.parent.parameters[1] !== param)
    return false;
  const call = param.parent.parent;
  return (
    ts.isCallExpression(call) &&
    ts.isPropertyAccessExpression(call.expression) &&
    call.expression.name.text === "map"
  );
}
function isState(node) {
  const binding = declaration(node);
  if (
    !binding ||
    !ts.isBindingElement(binding) ||
    binding.parent.elements[0] !== binding
  )
    return false;
  const init = binding.parent.parent.initializer;
  return (
    init &&
    ts.isCallExpression(init) &&
    /^(React\.)?useState$/.test(init.expression.getText())
  );
}
function inspect(node) {
  if (
    ts.isJsxAttribute(node) &&
    node.name.text === "key" &&
    node.initializer?.expression
  ) {
    function keyPart(part) {
      if (isMapIndex(part)) risks.add("index_key");
      if (
        ts.isCallExpression(part) &&
        /(^|\.)(randomUUID|random|now)$/.test(part.expression.getText())
      )
        risks.add("unstable_key");
      ts.forEachChild(part, keyPart);
    }
    keyPart(node.initializer.expression);
  }
  if (ts.isCallExpression(node)) {
    if (node.arguments.some(isMapIndex)) risks.add("index_action");
    if (ts.isPropertyAccessExpression(node.expression)) {
      const { name, expression } = node.expression;
      if (
        [
          "sort",
          "reverse",
          "splice",
          "push",
          "pop",
          "shift",
          "unshift",
        ].includes(name.text) &&
        isState(expression)
      )
        risks.add("state_mutation");
      if (
        name.text === "get" &&
        expression.getText() === "window.promptshipStorage" &&
        !node.typeArguments &&
        node.arguments[1] &&
        ts.isArrayLiteralExpression(node.arguments[1]) &&
        !node.arguments[1].elements.length
      )
        risks.add("untyped_storage_array");
    }
  }
  if (ts.isElementAccessExpression(node) && isMapIndex(node.argumentExpression))
    risks.add("index_lookup");
  if (node.kind === ts.SyntaxKind.AnyKeyword) risks.add("explicit_any");
  ts.forEachChild(node, inspect);
}
for (const name of roots) {
  const file = program.getSourceFile(name);
  // TS parses directives in comments. Do not reject examples inside strings.
  for (const comment of file.commentDirectives ?? [])
    issue(
      file,
      comment.range.pos,
      "directive",
      "请修正类型错误，不能使用 TypeScript 忽略指令",
    );
  if (file.checkJsDirective?.enabled === false)
    issue(file, file.checkJsDirective.pos, "directive", "禁止关闭类型检查");
  inspect(file);
}
for (const d of ts.getPreEmitDiagnostics(program)) {
  if (!d.file || !sources.has(d.file.fileName))
    throw Error("Compiler environment incomplete");
  issue(
    d.file,
    d.start ?? 0,
    "TS" + d.code,
    ts.flattenDiagnosticMessageText(d.messageText, " "),
  );
}
process.stdout.write(JSON.stringify({ issues, risks: [...risks] }));

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const WEB_DIR = fileURLToPath(new URL('../', import.meta.url));
const SRC_DIR = fileURLToPath(new URL('../src/', import.meta.url));
const API_FILE = path.join(SRC_DIR, 'api.ts');

/**
 * Files that still build request URLs themselves by importing the raw request helpers. Each endpoint is meant to be spelled once,
 * as a named function in api.ts, so a changed path or parameter is changed in one place.
 *
 * This list only shrinks: when a file here stops importing the helpers, remove it. Do not add to it; add a function to api.ts instead.
 * The check is per file: it does not count the calls inside a file that is still listed.
 *
 * It is there to catch a slip back into the old habit, not a deliberate way around it. Known to pass unnoticed: a wrapper function
 * exported from a listed file, a request library imported under another name, fetch reached through a variable holding window,
 * EventSource, and any fetch once a source file declares a global of that name. Do not add a branch for each new way around.
 */
const NOT_YET_MOVED = [
  'auth.tsx',
  'components/ChangePasswordDialog.tsx',
  'components/ConfigTab.tsx',
  'components/DashboardMetrics.tsx',
  'components/DeleteInstanceDialog.tsx',
  'components/WhitelistNotice.tsx',
  'pages/DashboardPage.tsx',
  'pages/DeployPage.tsx',
  'pages/HomePage.tsx',
  'pages/ImportPage.tsx',
  'pages/InstancePage.tsx',
  'pages/MultiplayerPage.tsx',
];

const RAW_HELPERS: ReadonlySet<string> = new Set(['api', 'instanceApi']);

// Every TypeScript file tsc compiles from src, so a module cannot leave the scan by its extension.
const SOURCE_FILE = /\.(?:tsx?|mts|cts)$/;

function findSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name);
    if (entry.isDirectory()) return findSources(target);
    return SOURCE_FILE.test(entry.name) ? [target] : [];
  });
}

function parseSource(text: string, file = 'fixture.tsx'): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
}

// Source declarations distinguish local bindings from browser globals.
const SCOPE_OPTIONS: ts.CompilerOptions = {
  moduleDetection: ts.ModuleDetectionKind.Force,
  noLib: true,
  noResolve: true,
  types: [],
};
const program = ts.createProgram(findSources(SRC_DIR).filter((file) => file !== API_FILE), SCOPE_OPTIONS);
const sources = program.getSourceFiles().map((source) => ({
  file: path.relative(SRC_DIR, source.fileName).split(path.sep).join('/'),
  fullPath: source.fileName,
  source,
}));

function someNode(node: ts.Node, matches: (node: ts.Node) => boolean): boolean {
  return matches(node) || ts.forEachChild(node, (child) => someNode(child, matches)) === true;
}

// Import specifiers are resolved the way tsc resolves them for the app, so every spelling that reaches api.ts counts.
const RESOLVE_OPTIONS = ts.parseJsonConfigFileContent(
  ts.readConfigFile(path.join(WEB_DIR, 'tsconfig.json'), ts.sys.readFile).config,
  ts.sys,
  WEB_DIR,
).options;

function fileKey(file: string): string {
  const key = path.resolve(file);
  return ts.sys.useCaseSensitiveFileNames ? key : key.toLowerCase();
}

type Module = { file: string; fullPath: string; source: ts.SourceFile };
type Resolve = (specifier: string, from: string) => string | undefined;

/** Resolves a specifier to a file key; `extra` holds files that exist only as fixtures. */
function moduleResolver(extra: ReadonlySet<string> = new Set()): Resolve {
  const host: ts.ModuleResolutionHost = {
    fileExists: (file) => extra.has(fileKey(file)) || ts.sys.fileExists(file),
    readFile: ts.sys.readFile,
    // A path through the workspace link in node_modules has to end at the same key as the file itself.
    realpath: ts.sys.realpath,
  };
  return (specifier, from) => {
    const resolved = ts.resolveModuleName(specifier, from, RESOLVE_OPTIONS, host).resolvedModule?.resolvedFileName;
    return resolved === undefined ? undefined : fileKey(resolved);
  };
}

type HelperNames = (specifier: ts.Expression | undefined, module: Module) => ReadonlySet<string> | undefined;

/** What one module does with the helpers: whether it takes any, and the names under which it passes them on. */
function scanModule(module: Module, helperNames: HelperNames): { takes: boolean; passesOn: Set<string> } {
  let takes = false;
  const imported = new Set<string>();
  const passesOn = new Set<string>();
  const statements = module.source.statements;
  for (const statement of statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    const names = helperNames(statement.moduleSpecifier, module);
    if (!names) continue;
    const defaultBinding = clause.name;
    if (defaultBinding && names.has('default')) {
      takes = true;
      imported.add(defaultBinding.text);
    }
    const bindings = clause.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      takes = true;
      imported.add(bindings.name.text);
      continue;
    }
    for (const { isTypeOnly, propertyName, name } of bindings.elements) {
      if (isTypeOnly || !names.has((propertyName ?? name).text)) continue;
      takes = true;
      imported.add(name.text);
    }
  }
  const isImportedHelper = (expression: ts.Expression | undefined) => {
    const value = expression && skipWrappers(expression);
    return value !== undefined && ts.isIdentifier(value) && imported.has(value.text);
  };
  for (const statement of statements) {
    if (ts.isExportAssignment(statement)) {
      if (!statement.isExportEquals && isImportedHelper(statement.expression)) passesOn.add('default');
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      if (!statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && isImportedHelper(declaration.initializer)) passesOn.add(declaration.name.text);
      }
      continue;
    }
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) continue;
    const clause = statement.exportClause;
    if (!statement.moduleSpecifier) {
      // `import { api } from './api'; export { api };` passes the helper on just as a direct re-export does.
      if (!clause || !ts.isNamedExports(clause)) continue;
      for (const { isTypeOnly, propertyName, name } of clause.elements) {
        if (!isTypeOnly && imported.has((propertyName ?? name).text)) passesOn.add(name.text);
      }
      continue;
    }
    const names = helperNames(statement.moduleSpecifier, module);
    if (!names) continue;
    if (!clause) {
      takes = true;
      for (const name of names) passesOn.add(name);
    } else if (ts.isNamespaceExport(clause)) {
      takes = true;
      passesOn.add(clause.name.text);
    } else {
      for (const { isTypeOnly, propertyName, name } of clause.elements) {
        if (isTypeOnly || !names.has((propertyName ?? name).text)) continue;
        takes = true;
        passesOn.add(name.text);
      }
    }
  }
  takes ||= someNode(module.source, (node) =>
    ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && helperNames(node.arguments[0], module) !== undefined);
  return { takes, passesOn };
}

/**
 * Files that import or re-export a raw request helper as a value, from api.ts or from a module that passes the helper on.
 * Runtime namespace and dynamic imports count as well, because the helpers come with the module.
 */
function filesTakingRawHelpers(modules: Module[], resolve: Resolve): string[] {
  const exported = new Map<string, ReadonlySet<string>>([[fileKey(API_FILE), RAW_HELPERS]]);
  const helperNames: HelperNames = (specifier, module) =>
    specifier !== undefined && ts.isStringLiteralLike(specifier)
      ? exported.get(resolve(specifier.text, module.fullPath) ?? '')
      : undefined;

  // A module that passes the helpers on is itself a source of them; repeat until no new one turns up, for chains of re-exports.
  for (let changed = true; changed;) {
    changed = false;
    for (const module of modules) {
      const { passesOn } = scanModule(module, helperNames);
      const key = fileKey(module.fullPath);
      const known = exported.get(key) ?? new Set<string>();
      if ([...passesOn].every((name) => known.has(name))) continue;
      exported.set(key, new Set([...known, ...passesOn]));
      changed = true;
    }
  }
  return modules.filter((module) => scanModule(module, helperNames).takes).map(({ file }) => file).sort();
}

/** Fixture files are placed under src at the given relative paths, so their specifiers resolve as they would in the app. */
function fixtureFilesTaking(files: Record<string, string>): string[] {
  const modules = Object.entries(files).map(([file, text]) => ({
    file,
    fullPath: path.join(SRC_DIR, file),
    source: parseSource(text, file),
  }));
  return filesTakingRawHelpers(modules, moduleResolver(new Set(modules.map(({ fullPath }) => fileKey(fullPath)))));
}

const BROWSER_GLOBALS = new Set(['window', 'globalThis', 'self']);

/** Strips parentheses and the type-only wrappers (as, satisfies, !, <T>) that leave the value itself unchanged. */
function skipWrappers(expression: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expression)
    || ts.isAsExpression(expression)
    || ts.isSatisfiesExpression(expression)
    || ts.isNonNullExpression(expression)
    || ts.isTypeAssertionExpression(expression)
  ) {
    expression = expression.expression;
  }
  return expression;
}

function getRequestTarget(expression: ts.Expression): { name: string; receiver?: ts.Expression } | undefined {
  if (ts.isIdentifier(expression)) return { name: expression.text };
  if (ts.isPropertyAccessExpression(expression)) return { name: expression.name.text, receiver: expression.expression };
  if (ts.isElementAccessExpression(expression) && ts.isStringLiteralLike(expression.argumentExpression)) {
    return { name: expression.argumentExpression.text, receiver: expression.expression };
  }
}

function isBrowserGlobalReceiver(expression: ts.Expression, checker: ts.TypeChecker): boolean {
  const receiver = skipWrappers(expression);
  return ts.isIdentifier(receiver) && BROWSER_GLOBALS.has(receiver.text) && !checker.getSymbolAtLocation(receiver)?.declarations?.length;
}

function isBrowserGlobal(expression: ts.Expression, name: string, checker: ts.TypeChecker): boolean {
  const value = skipWrappers(expression);
  const target = getRequestTarget(value);
  if (target?.name !== name) return false;
  return target.receiver
    ? isBrowserGlobalReceiver(target.receiver, checker)
    : !checker.getSymbolAtLocation(value)?.declarations?.length;
}

function isInitializedConst(node: ts.Node): node is ts.VariableDeclaration & { initializer: ts.Expression } {
  return ts.isVariableDeclaration(node) && (node.parent.flags & ts.NodeFlags.Const) !== 0 && node.initializer !== undefined;
}

function isBrowserXhrAlias(target: ts.Identifier, checker: ts.TypeChecker): boolean {
  const declaration = checker.getSymbolAtLocation(target)?.valueDeclaration;
  if (!declaration) return false;

  if (isInitializedConst(declaration)) return isBrowserGlobal(declaration.initializer, 'XMLHttpRequest', checker);

  if (!ts.isBindingElement(declaration) || !ts.isObjectBindingPattern(declaration.parent)) return false;
  const binding = declaration.parent.parent;
  if (!isInitializedConst(binding) || declaration.initializer || declaration.dotDotDotToken) return false;
  const name = declaration.propertyName ?? declaration.name;
  return (ts.isIdentifier(name) || ts.isStringLiteral(name))
    && name.text === 'XMLHttpRequest'
    && isBrowserGlobalReceiver(binding.initializer, checker);
}

/** An identifier that only names a property or attribute, rather than reading the binding of that name. */
function isNameOnly(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  return ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isJsxAttribute(parent)) && parent.name === identifier)
    || (ts.isBindingElement(parent) && parent.propertyName === identifier)
    || (ts.isQualifiedName(parent) && parent.right === identifier)
    || ts.isImportSpecifier(parent)
    || ts.isExportSpecifier(parent);
}

/** The browser's fetch, or one brought in by an import: a fetch package sends its request outside api.ts all the same. */
function isGlobalOrImported(identifier: ts.Identifier, checker: ts.TypeChecker): boolean {
  const parent = identifier.parent;
  const symbol = ts.isShorthandPropertyAssignment(parent)
    ? checker.getShorthandAssignmentValueSymbol(parent)
    : checker.getSymbolAtLocation(identifier);
  const declarations = symbol?.declarations ?? [];
  return declarations.every((declaration) =>
    ts.isImportSpecifier(declaration) || ts.isImportClause(declaration) || ts.isNamespaceImport(declaration));
}

/**
 * A reference to fetch or sendBeacon can be bound or passed to a client before the request is sent.
 */
function readsBrowserRequestFunction(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (ts.isIdentifier(node)) {
    return node.text === 'fetch' && !isNameOnly(node) && isGlobalOrImported(node, checker);
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const request = getRequestTarget(node);
    if (!request?.receiver) return false;
    if (request.name === 'sendBeacon') return isBrowserGlobal(request.receiver, 'navigator', checker);
    return request.name === 'fetch' && isBrowserGlobalReceiver(request.receiver, checker);
  }
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const name = node.propertyName ?? node.name;
    const declaration = node.parent.parent;
    return (ts.isIdentifier(name) || ts.isStringLiteral(name))
      && name.text === 'fetch'
      && (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration))
      && declaration.initializer !== undefined
      && isBrowserGlobalReceiver(declaration.initializer, checker);
  }
  return false;
}

/**
 * Like someNode, but never looks inside a type, where a name such as `typeof fetch` sends nothing. The expression after `extends`
 * is the exception: TypeScript counts it as a type node, yet it runs.
 */
function someValueNode(node: ts.Node, matches: (node: ts.Node) => boolean): boolean {
  if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return false;
  if (ts.isTypeOfExpression(node)) {
    const operand = skipWrappers(node.expression);
    // A feature probe inspects a reference, but its receiver or index can still run code.
    if (getRequestTarget(operand)) return ts.forEachChild(operand, (child) => someValueNode(child, matches)) === true;
  }
  return matches(node) || ts.forEachChild(node, (child) => someValueNode(child, matches)) === true;
}

/** Requests sent without going through api.ts at all. A WebSocket is not one of them: the console opens its own. */
function sendsOwnRequest(source: ts.SourceFile, checker: ts.TypeChecker): boolean {
  return someValueNode(source, (node) => {
    if (readsBrowserRequestFunction(node, checker)) return true;
    if (!ts.isNewExpression(node)) return false;
    const target = skipWrappers(node.expression);
    return getRequestTarget(target)?.name === 'XMLHttpRequest' || (ts.isIdentifier(target) && isBrowserXhrAlias(target, checker));
  });
}

function fixtureSendsOwnRequest(text: string): boolean {
  const file = 'fixture.tsx';
  const host = ts.createCompilerHost(SCOPE_OPTIONS);
  host.readFile = (name) => name === file ? text : undefined;
  const fixture = ts.createProgram([file], SCOPE_OPTIONS, host);
  return sendsOwnRequest(fixture.getSourceFiles()[0], fixture.getTypeChecker());
}

describe('the raw request helpers stay inside api.ts', () => {
  const taking = filesTakingRawHelpers(sources, moduleResolver());

  it('finds the source files', () => {
    expect(sources.length).toBeGreaterThan(50);
  });

  it('scans every TypeScript extension tsc compiles', () => {
    const names = ['a.ts', 'a.tsx', 'a.mts', 'a.cts', 'a.d.ts', 'a.css', 'a.json'];
    expect(names.filter((name) => SOURCE_FILE.test(name))).toEqual(['a.ts', 'a.tsx', 'a.mts', 'a.cts', 'a.d.ts']);
  });

  it('recognises the ways a file can take the helpers', () => {
    // Each fixture sits where its specifier reaches src/api.ts.
    const takes: [string, string][] = [
      ['components/A.tsx', `import { api } from '../api';`],
      ['A.tsx', `import { ApiError, instanceApi as path } from "./api";`],
      ['components/forms/A.tsx', `import {\n  listTasks,\n  api,\n} from '../../api';`],
      ['components/A.tsx', `import { api } from '@/api.ts';`],
      ['components/A.tsx', `import * as panel from '../api';`],
      ['A.tsx', `export { api } from './api';`],
      ['A.tsx', `export * from './api';`],
      ['components/A.tsx', `const { api } = await import('../api');`],
      ['components/A.tsx', `import { x } from './other'\nimport { api } from '../api'`],
      ['components/A.tsx', `import { api } from '../../src/api';`],
      ['components/A.tsx', `import { api } from '../hooks/../api';`],
      ['components/A.tsx', `import { api } from '@/./api';`],
      ['components/A.tsx', `import { api } from '@mystry/web/src/api';`],
    ];
    // The modules a fixture imports `api` from are given too, so it is the name that decides and not a specifier that fails to resolve.
    const leaves: Record<string, string>[] = [
      { 'components/A.tsx': `import { listTasks, type InstanceAction } from '../api';` },
      { 'components/A.tsx': `import type { ApiError } from '../api';` },
      { 'components/A.tsx': `import { api } from './other-api';`, 'components/other-api.ts': 'export const api = 1;' },
      {
        'components/A.tsx': `import { api, x } from './other'\nimport { listTasks } from '../api'`,
        'components/other.ts': 'export const api = 1;\nexport const x = 2;',
      },
      { 'App.tsx': `const page = lazy(() => import('./pages/HomePage'));` },
    ];
    expect(takes.filter(([file, text]) => fixtureFilesTaking({ [file]: text }).length !== 1).map(([, text]) => text)).toEqual([]);
    expect(leaves.filter((files) => fixtureFilesTaking(files).length !== 0)).toEqual([]);
  });

  it('follows the helpers through modules that pass them on', () => {
    expect(fixtureFilesTaking({
      'auth.tsx': `export { api } from './api';`,
      'pages/Foo.tsx': `import { api } from '../auth';`,
    })).toEqual(['auth.tsx', 'pages/Foo.tsx']);
    expect(fixtureFilesTaking({
      'lib/http.ts': `import { api as request } from '../api';\nexport { request as send };`,
      'lib/index.ts': `export * from './http';`,
      'pages/Foo.tsx': `import { send } from '../lib';`,
    })).toEqual(['lib/http.ts', 'lib/index.ts', 'pages/Foo.tsx']);
    expect(fixtureFilesTaking({
      'lib/http.ts': `import { api, listTasks } from '../api';\nexport { listTasks };\nexport const other = 1;`,
      'pages/Foo.tsx': `import { listTasks, other } from '../lib/http';`,
    })).toEqual(['lib/http.ts']);
    const defaults = [
      `export { api as default } from './api';`,
      `import { api } from './api';\nexport default api;`,
    ];
    for (const text of defaults) {
      expect(fixtureFilesTaking({ 'auth.tsx': text, 'pages/Foo.tsx': `import request from '../auth';` }), text)
        .toEqual(['auth.tsx', 'pages/Foo.tsx']);
    }
    expect(fixtureFilesTaking({
      'lib/http.ts': `import { api } from '../api';\nexport const request = api;`,
      'pages/Foo.tsx': `import { request } from '../lib/http';`,
    })).toEqual(['lib/http.ts', 'pages/Foo.tsx']);
  });

  it('ignores type-only imports and re-exports of raw helpers', () => {
    expect(fixtureFilesTaking({
      'A.ts': `import type * as PanelApi from './api';\ntype Files = Awaited<ReturnType<typeof PanelApi.listFiles>>;`,
      'B.ts': `import type { api } from './api';`,
      'C.ts': `import { listFiles, type api } from './api';`,
      'D.ts': `export type * as PanelApi from './api';`,
      'E.ts': `export { listFiles, type api } from './api';`,
      'F.ts': `import { api } from './api';\nexport { type api };\nexport const ready = true;`,
      'G.ts': `import * as settings from './F';`,
      'H.ts': `export type { api } from './api';`,
    })).toEqual(['F.ts']);
  });

  it('recognises a helper after an inline comment in the import list', () => {
    const text = `import {\n  listTasks, // Used by the dashboard.\n  api,\n} from '@/api';`;
    expect(fixtureFilesTaking({ 'components/A.tsx': text })).toEqual(['components/A.tsx']);
  });

  it('ignores import statements inside comments', () => {
    const text = `// import { api } from '@/api';\n/* import { instanceApi } from '@/api'; */`;
    expect(fixtureFilesTaking({ 'components/A.tsx': text })).toEqual([]);
  });

  it('no file outside the remaining list takes them', () => {
    expect(taking.filter((file) => !NOT_YET_MOVED.includes(file))).toEqual([]);
  });

  it('the remaining list names only files that still take them', () => {
    expect(NOT_YET_MOVED.filter((file) => !taking.includes(file))).toEqual([]);
  });

  it('ignores direct request examples in comments', () => {
    const text = '// Use the panel API wrapper here because window.fetch(url) skips authentication.';
    expect(fixtureSendsOwnRequest(text)).toBe(false);
  });

  it('recognises construction through a direct const alias of browser XMLHttpRequest', () => {
    const requests = [
      'const BrowserRequest = globalThis.XMLHttpRequest; new BrowserRequest();',
      'function make() { const Request = window["XMLHttpRequest"]; return new Request(); }',
      'const BrowserRequest = XMLHttpRequest; (() => new BrowserRequest())();',
      'const BrowserRequest = self.XMLHttpRequest; new (BrowserRequest)();',
      'const { XMLHttpRequest: BrowserRequest } = window; new BrowserRequest();',
    ];
    for (const text of requests) {
      expect(fixtureSendsOwnRequest(text), text).toBe(true);
    }
  });

  it('ignores unused, mutable, and shadowed XMLHttpRequest aliases', () => {
    const other = [
      'const BrowserRequest = globalThis.XMLHttpRequest;',
      'let BrowserRequest = globalThis.XMLHttpRequest; new BrowserRequest();',
      'const BrowserRequest = globalThis.XMLHttpRequest; function make(BrowserRequest: typeof Date) { return new BrowserRequest(); }',
      'function make(window: { XMLHttpRequest: typeof Date }) { const Request = window.XMLHttpRequest; return new Request(); }',
      'function make(XMLHttpRequest: typeof Date) { const Request = XMLHttpRequest; return new Request(); }',
    ];
    for (const text of other) {
      expect(fixtureSendsOwnRequest(text), text).toBe(false);
    }
  });

  it('ignores fetch feature detection while still checking calls inside typeof', () => {
    const expressions = [
      "typeof window.fetch === 'function'",
      "typeof (fetch) === 'function'",
      'typeof fetch(url)',
      'typeof fetch(url).then',
    ];
    expect(expressions.map(fixtureSendsOwnRequest)).toEqual([false, false, true, true]);
  });

  it('recognises a bound browser sendBeacon and ignores same-named local methods', () => {
    const expressions = [
      'const send = navigator.sendBeacon.bind(navigator); send(url, data);',
      'window.navigator.sendBeacon(url, data);',
      'function publish(events: { sendBeacon(): void }) { events.sendBeacon(); }',
      'function publish(navigator: { sendBeacon(): void }) { navigator.sendBeacon(); }',
      "typeof navigator.sendBeacon === 'function'",
    ];
    expect(expressions.map(fixtureSendsOwnRequest)).toEqual([true, true, false, false, false]);
  });

  it('only api.ts sends requests of its own', () => {
    const requests = [
      'fetch(url)',
      'window.fetch(url)',
      'globalThis.fetch (url)',
      'self.fetch(url)',
      'new XMLHttpRequest()',
      'new (XMLHttpRequest)()',
      'new window.XMLHttpRequest()',
      'new window["XMLHttpRequest"]()',
      'navigator.sendBeacon(url)',
      '(window).fetch(url)',
      '(window as any).fetch(url)',
      'window!.fetch(url)',
      'fetch!(url)',
      '(fetch as typeof fetch)(url)',
      'const send = window.fetch; send(url)',
      'const { fetch: send } = window; send(url)',
      'const { fetch } = globalThis; fetch(url)',
      'fetch.call(window, url)',
      'const send = fetch.bind(window); send(url)',
      'createClient({ fetch })',
      'createClient({ fetch: window.fetch })',
      'const R = (window as any).XMLHttpRequest; new R();',
      'const R = window.XMLHttpRequest as typeof XMLHttpRequest; new R();',
      'new (XMLHttpRequest as any)()',
      'function load({ fetch } = window) { return fetch(url); }',
      "import fetch from 'cross-fetch'; fetch(url)",
      "import { fetch } from './lib/fetch'; fetch(url)",
      'class Panel extends mixin(fetch(url)) {}',
      'class Panel extends mixin(new XMLHttpRequest()) {}',
      'class Panel extends mixin(navigator.sendBeacon(url)) {}',
    ];
    for (const text of requests) {
      expect(fixtureSendsOwnRequest(text), text).toBe(true);
    }
    const other = [
      'cache.fetch(url)',
      'refetch(url)',
      'const fetching = true',
      'let request: XMLHttpRequest;',
      'const example = "window.fetch(url)";',
      'new WebSocket(url)',
      'const options = { fetch: true };',
      'const { fetch: load } = loaders; load();',
      'let send: typeof fetch;',
      'function load(fetch: () => void) { fetch(); }',
      'const view = <Loader fetch={load} />;',
      "if (typeof fetch === 'function') load();",
    ];
    for (const text of other) {
      expect(fixtureSendsOwnRequest(text), text).toBe(false);
    }
    const checker = program.getTypeChecker();
    expect(sources.filter(({ source }) => sendsOwnRequest(source, checker)).map(({ file }) => file)).toEqual([]);
  });
});

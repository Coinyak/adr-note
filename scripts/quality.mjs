import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const wikiPath = 'docs/development-wiki/workspace.md';
export const areas = Object.fromEntries(Object.entries({
  writing: ['쓰기 원문과 첨삭본', ['workspace', 'workflowBoundaries']],
  proofreading: ['첨삭과 글 위 표시', ['workspace', 'adrUpdate', 'confirmProposals', 'proofreadingRun', 'workflowBoundaries']],
  review: ['평가 방식과 근거', ['workspace', 'evalChecklist', 'pairEval', 'workflowBoundaries']],
  chat: ['채팅 입력', ['workspace', 'chatActions', 'chatPrompt', 'workflowBoundaries', 'useAiWorkflow']],
  privacy: ['오프라인 PHI 비식별화 · 전송 전 확인', ['phiMask', 'workspace', 'usePhiGate']],
  settings: ['간편 설정', ['reportConfig', 'workspace', 'useAppSettings', 'useOpinionStyleRules']],
  persistence: ['저장과 업데이트', ['workspace', 'reportConfig', 'persistence', 'caseWorkspacePersistence']],
  clinical: ['평가 방식과 근거', ['evalChecklist', 'pairEval', 'ruleEngine']],
  timeline: ['타임라인과 문헌', ['adrUpdate']],
}).map(([area, [evidence, names]]) => [area, { evidence, tests: names.map(n => `src/__tests__/${n}.test.${['workspace', 'caseWorkspacePersistence'].includes(n) ? 'tsx' : 'ts'}`) }]));

export function validateArea(name, registry = areas, exists = fs.existsSync, wiki = fs.readFileSync(wikiPath, 'utf8')) {
  const area = registry[name];
  if (!area) throw new Error(`Unknown quick area: ${name}. Choose: ${Object.keys(registry).join(', ')}`);
  if (!Array.isArray(area.tests) || !area.tests.length) throw new Error(`Area ${name} must contain at least one test target`);
  for (const file of area.tests) if (!exists(file)) throw new Error(`Missing test target for ${name}: ${file}`);
  if (!area.evidence || !wiki.includes(`| ${area.evidence} |`)) throw new Error(`Evidence row missing for ${name}: ${area.evidence || '(empty)'} in ${wikiPath}`);
  return area;
}

const documentStorageFunctions = new Set(['saveCaseSafe', 'deleteCaseSafe', 'getUnsavedCaseIds']);

function importsDocumentStorage(node) {
  const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings
    : ts.isExportDeclaration(node) ? node.exportClause : undefined;
  if (bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
    return bindings.elements.some(element => !element.isTypeOnly &&
      documentStorageFunctions.has((element.propertyName ?? element.name).text));
  }
  return ts.isImportDeclaration(node) ? Boolean(bindings) : true;
}

export function checkBoundaries(filename, source) {
  const file = filename.replaceAll('\\', '/');
  if (!file.startsWith('src/') || file.startsWith('src/__tests__/')) return [];
  const domain = /^src\/(utils|types|constants|data)\//.test(file);
  const workspace = file.startsWith('src/workspace/');
  const bridge = file === 'src/services/tauriBridge.ts';
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const errors = [];
  function inspect(specifier, node, typeOnly = false) {
    if (typeOnly) return;
    if (!ts.isStringLiteralLike(specifier)) {
      const pos = ast.getLineAndCharacterOfPosition(node.getStart(ast));
      errors.push(`${file}:${pos.line + 1}:${pos.character + 1}: Runtime dynamic import/require must use a literal module specifier`);
      return;
    }
    const target = specifier.text;
    const resolved = target.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), target)) : target.replace(/^@\//, 'src/');
    const uiTarget = /^src\/(?:components(?:\/|$)|(?:App|main)(?:\.|$))/.test(resolved);
    let reason;
    if (!bridge && target.startsWith('@tauri-apps/')) reason = 'Tauri runtime imports belong in src/services/tauriBridge.ts';
    else if (domain && (uiTarget || /^src\/(services|workspace)(\/|$)/.test(resolved))) reason = 'Domain runtime imports must not depend on UI, workspace or services';
    else if (workspace && uiTarget) reason = 'Workspace modules must be independent from the application shell and UI components';
    else if (file !== 'src/workspace/useCaseWorkspace.ts' && /^src\/services\/tauriBridge(?:\.[cm]?[jt]s)?$/.test(resolved) && importsDocumentStorage(node)) {
      reason = 'Use the workspace actions for document storage, with named imports for other bridge services';
    }
    if (reason) { const pos = ast.getLineAndCharacterOfPosition(node.getStart(ast)); errors.push(`${file}:${pos.line + 1}:${pos.character + 1}: ${reason} (${target})`); }
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) inspect(node.moduleSpecifier, node, !!node.importClause?.isTypeOnly || (!!node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings) && !node.importClause.name && node.importClause.namedBindings.elements.every(e => e.isTypeOnly)));
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) inspect(node.moduleSpecifier, node, node.isTypeOnly);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require')) && node.arguments[0]) inspect(node.arguments[0], node);
    ts.forEachChild(node, visit);
  }
  visit(ast); return errors;
}

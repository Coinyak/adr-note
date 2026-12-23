import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const wikiPath = 'docs/development-wiki/workspace.md';

const tsxTests = new Set(['chatRuleConfirm', 'ruleDelivery', 'caseWorkspacePersistence', 'editQuestionsCard', 'questionSourceLinks', 'settingsModal', 'workspace.selectionContext', 'appUpdate', 'appUpdateGate', 'chatMarkdown', 'workspace.mascotLog', 'workspace.chatRegressions', 'workspace.writingDock', 'kaersAndAdrMeddra', 'meddraLltTable', 'meddraReviewPanel', 'userRuleGovernance', 'userRuleSettingsIsolation']);
const workspaceTests = {
  'workspace.persistence': 'src/__tests__/workspace.persistence.test.tsx',
  'workspace.writing': 'src/__tests__/workspace.writing.test.tsx',
  'workspace.review': 'src/__tests__/workspace.review.test.tsx',
  'workspace.chat': 'src/__tests__/workspace.chat.test.tsx',
  'workspace.selectionContext': 'src/__tests__/workspace.selectionContext.test.tsx',
  'appUpdate': 'src/__tests__/appUpdate.test.tsx',
  'appUpdateGate': 'src/__tests__/appUpdateGate.test.tsx',
  'workspace.mascotLog': 'src/__tests__/workspace.mascotLog.test.tsx',
};

export const workspaceTestTargets = Object.keys(workspaceTests);

export function testPathFor(name) {
  return workspaceTests[name] ?? `src/__tests__/${name}.test.${tsxTests.has(name) ? 'tsx' : 'ts'}`;
}

export const areas = Object.fromEntries(Object.entries({
  writing: ['쓰기 원문과 첨삭본', ['workspace.persistence', 'workspace.writing', 'workspace.writingDock', 'workflowBoundaries']],
  proofreading: ['첨삭과 글 위 표시', ['workspace.writing', 'workspace.writingDock', 'adrUpdate', 'adrUpdate.partialDate', 'confirmProposals', 'proofreadingRun', 'workflowBoundaries', 'editQuestionsCard', 'questionSourceLinks', 'clarification', 'dateGaps', 'clinicalRowGuardrails', 'clinicalInvariants']],
  review: ['평가 방식과 근거', ['workspace.review', 'evalChecklist', 'pairEval', 'caseCausality', 'workflowBoundaries', 'clinicalRowGuardrails', 'clinicalInvariants', 'evalHarness', 'workspace.mascotLog', 'meddraReviewTerms', 'meddraReviewPanel', 'meddraReviewWorkflow', 'meddraLltTable', 'meddraConfirmationRegression', 'numericGuardAutoApply', 'numericGuardBoundaryFixes', 'numericGuardTableValues', 'numericTableRows', 'numericDosing', 'realAnswerReplay', 'evidencePreservation']],
  chat: ['채팅 입력', ['workspace.chat', 'workspace.chatRegressions', 'chatActions', 'chatRuleEntry', 'chatRuleAnswer', 'chatRuleConfirm', 'chatPrompt', 'workflowBoundaries', 'useAiWorkflow', 'useAiWorkflow.regressions', 'chatResult', 'medicalSources', 'meddraLookup', 'meddraChatBoundary', 'meddraChatSources', 'meddraTable', 'meddraContextLookup', 'meddraChatFlow', 'meddraLltTable', 'meddraConfirmationRegression', 'chatMarkdown', 'workspace.selectionContext', 'workspace.mascotLog']],
  privacy: ['오프라인 PHI 비식별화 · 전송 전 확인', ['phiMask', 'workspace.chat', 'usePhiGate', 'phiGate', 'phiGateIntegration', 'reviewSendPreview', 'llmFallback']],
  settings: ['간편 설정', ['reportConfig', 'workspace.chat', 'useAppSettings', 'useOpinionStyleRules', 'settingsModal', 'appUpdate', 'appUpdateGate', 'userRuleGovernance', 'userRuleFactGuardReview', 'userRuleSettingsIsolation', 'ruleDelivery']],
  persistence: ['저장과 업데이트', ['workspace.persistence', 'reportConfig', 'persistence', 'caseWorkspacePersistence', 'caseSearch']],

  clinical: ['평가 방식과 근거', ['clinicalGolden', 'evalChecklist', 'pairEval', 'caseCausality', 'ruleEngine', 'clinicalRowGuardrails', 'clinicalInvariants', 'evalHarness', 'kaersAndAdrMeddra']],
  timeline: ['타임라인과 문헌', ['timeline', 'adrUpdate', 'adrUpdate.partialDate', 'workspace.review']],
}).map(([area, [evidence, names]]) => [area, { evidence, tests: names.map(testPathFor) }]));

export function validateArea(name, registry = areas, exists = fs.existsSync, wiki = fs.readFileSync(wikiPath, 'utf8')) {
  const area = registry[name];
  if (!area) throw new Error(`Unknown quick area: ${name}. Choose: ${Object.keys(registry).join(', ')}`);
  if (!Array.isArray(area.tests) || !area.tests.length) throw new Error(`Area ${name} must contain at least one test target`);
  for (const file of area.tests) if (!exists(file)) throw new Error(`Missing test target for ${name}: ${file}`);
  if (!area.evidence || !wiki.includes(`| ${area.evidence} |`)) throw new Error(`Evidence row missing for ${name}: ${area.evidence || '(empty)'} in ${wikiPath}`);
  return area;
}

const documentStorageFunctions = new Set(['saveCaseSafe', 'deleteCaseSafe', 'getUnsavedCaseIds']);
const documentCommands = new Set(['save_case_cmd', 'delete_case_cmd', 'load_cases_cmd']);
const tauriCoreModule = 'src/services/tauri/core';
const isTauriCoreModule = (resolved) => resolved.replace(/\.(?:[cm]?[jt]s)$/, '') === tauriCoreModule;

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
  const domain = /^src\/(utils|types|constants|data|domain)\//.test(file);
  const domainLayer = file.startsWith('src/domain/');
  const workspace = file.startsWith('src/workspace/');
  const bridge = file.startsWith('src/services/tauri/');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const errors = [];
  const invokeLocals = new Set();
  const invokeNamespaces = new Set();
  // `const call = tauriInvoke` and `const CMD = 'save_case_cmd'` are easy ways
  // to hide a document command behind a name, so resolve both forms.
  const commandConstants = new Map();
  const resolveSpecifier = (target) => target.startsWith('.')
    ? path.posix.normalize(path.posix.join(path.posix.dirname(file), target))
    : target.replace(/^@\//, 'src/');
  const report = (node, reason) => {
    const pos = ast.getLineAndCharacterOfPosition(node.getStart(ast));
    errors.push(`${file}:${pos.line + 1}:${pos.character + 1}: ${reason}`);
  };
  function inspect(specifier, node, typeOnly = false) {
    if (typeOnly) return;
    if (!ts.isStringLiteralLike(specifier)) {
      report(node, 'Runtime dynamic import/require must use a literal module specifier');
      return;
    }
    const target = specifier.text;
    const resolved = resolveSpecifier(target);
    const uiTarget = /^src\/(?:components(?:\/|$)|(?:App|main)(?:\.|$))/.test(resolved);
    let reason;
    if (!bridge && target.startsWith('@tauri-apps/')) reason = 'Tauri runtime imports belong in src/services/tauri/';
    else if (domainLayer && /^react(?:-dom)?(?:\/|$)/.test(resolved)) reason = 'Domain modules must stay free of React';
    else if (domain && (uiTarget || /^src\/(services|workspace)(\/|$)/.test(resolved))) reason = 'Domain runtime imports must not depend on UI, workspace or services';
    else if (workspace && uiTarget) reason = 'Workspace modules must be independent from the application shell and UI components';
    else if (file !== 'src/workspace/useCaseWorkspace.ts' && /^src\/services\/tauri\/save(?:\.[cm]?[jt]s)?$/.test(resolved) && importsDocumentStorage(node)) {
      reason = 'Use the workspace actions for document storage, with named imports for other bridge services';
    }
    if (reason) report(node, `${reason} (${target})`);
  }
  function trackInvokeImport(node) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteralLike(node.moduleSpecifier)) return;
    if (node.moduleSpecifier.text && !isTauriCoreModule(resolveSpecifier(node.moduleSpecifier.text))) return;
    const clause = node.importClause;
    if (!clause || clause.isTypeOnly) return;
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (element.isTypeOnly || (element.propertyName ?? element.name).text !== 'tauriInvoke') continue;
        if (!bridge) {
          report(element, `tauriInvoke must stay inside src/services/tauri/ (${node.moduleSpecifier.text})`);
        } else {
          invokeLocals.add(element.name.text);
        }
      }
    } else if (bindings && ts.isNamespaceImport(bindings)) {
      if (!bridge) {
        report(bindings, `tauriInvoke must stay inside src/services/tauri/ (${node.moduleSpecifier.text})`);
      } else {
        invokeNamespaces.add(bindings.name.text);
      }
    }
  }
  function trackInvokeAlias(node) {
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) return;
    const init = node.initializer;
    if (ts.isIdentifier(init) && invokeLocals.has(init.text)) {
      invokeLocals.add(node.name.text);
    } else if (
      ts.isPropertyAccessExpression(init)
      && init.name.text === 'tauriInvoke'
      && ts.isIdentifier(init.expression)
      && invokeNamespaces.has(init.expression.text)
    ) {
      invokeLocals.add(node.name.text);
    }
    if (ts.isStringLiteralLike(init)) commandConstants.set(node.name.text, init.text);
  }
  function checkDocumentCommandCall(node) {
    if (!ts.isCallExpression(node) || node.arguments.length === 0) return;
    let targetsInvoke = false;
    if (ts.isIdentifier(node.expression) && invokeLocals.has(node.expression.text)) targetsInvoke = true;
    if (ts.isPropertyAccessExpression(node.expression)
        && ts.isIdentifier(node.expression.expression)
        && invokeNamespaces.has(node.expression.expression.text)
        && node.expression.name.text === 'tauriInvoke') targetsInvoke = true;
    if (!targetsInvoke) return;
    const argument = node.arguments[0];
    const command = ts.isStringLiteralLike(argument)
      ? argument.text
      : ts.isIdentifier(argument) ? commandConstants.get(argument.text) : undefined;
    if (!command || !documentCommands.has(command)) return;
    if (file !== 'src/services/tauri/save.ts') {
      report(node, `Document commands must stay in src/services/tauri/save.ts (${command})`);
    }
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const typeOnly = !!node.importClause?.isTypeOnly
        || (!!node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings) && !node.importClause.name && node.importClause.namedBindings.elements.every(e => e.isTypeOnly));
      inspect(node.moduleSpecifier, node, typeOnly);
      trackInvokeImport(node);
    }
    if (ts.isVariableDeclaration(node)) trackInvokeAlias(node);
    if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      inspect(node.moduleSpecifier, node, node.isTypeOnly);
      if (!node.isTypeOnly && ts.isStringLiteralLike(node.moduleSpecifier)
          && isTauriCoreModule(resolveSpecifier(node.moduleSpecifier.text))) {
        const clause = node.exportClause;
        if (clause && ts.isNamedExports(clause)) {
          if (clause.elements.some(e => !e.isTypeOnly && (e.propertyName ?? e.name).text === 'tauriInvoke')) {
            report(node, 'tauriInvoke cannot be re-exported outside src/services/tauri/core.ts');
          }
        } else if (!clause) {
          report(node, 'export * from the Tauri core module would re-export tauriInvoke');
        } else if (clause.kind === ts.SyntaxKind.NamespaceExport) {
          report(node, 'export * as a namespace from the Tauri core module would re-export tauriInvoke');
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const dynamicLoad = node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require');
      if (dynamicLoad && node.arguments[0]) {
        inspect(node.arguments[0], node);
        if (!bridge && ts.isStringLiteralLike(node.arguments[0])
            && isTauriCoreModule(resolveSpecifier(node.arguments[0].text))) {
          report(node, 'Dynamic import of the Tauri core module would expose tauriInvoke outside src/services/tauri/');
        }
      }
      checkDocumentCommandCall(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast); return errors;
}

const timerNames = new Set(['setTimeout', 'setInterval', 'requestAnimationFrame']);
const timerAllowlist = new Set([
  'src/utils/timing.ts',
  'src/utils/medicalSources.ts',
  'src/workspace/useCaseWorkspace.ts',
  'src/workspace/useAppSettings.ts',
  'src/workspace/useTransientValue.ts',
  'src/workspace/useElapsedSeconds.ts',
  'src/workspace/useAnimationFrame.ts',
  // 쓰기 원문 디바운스 EMR 인덱싱 전용 훅(입력마다 전체 인덱싱을 막기 위해 단일 타이머 사용).
  'src/workspace/useA4DetailCommit.ts',
]);
const timerRatchet = new Map([
  ['src/components/A4WritingNotes.tsx', 2],
]);

function calledTimer(node) {
  if (ts.isIdentifier(node) && timerNames.has(node.text)) return node.text;
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name) && timerNames.has(node.name.text)) {
    if (ts.isIdentifier(node.expression) && ['window', 'globalThis', 'self'].includes(node.expression.text)) {
      return node.name.text;
    }
  }
  return undefined;
}

export function checkTimers(filename, source) {
  const file = filename.replaceAll('\\', '/');
  if (!file.startsWith('src/') || file.startsWith('src/__tests__/') || timerAllowlist.has(file)) return [];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const calls = [];
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const timer = calledTimer(node.expression);
      if (timer) {
        const pos = ast.getLineAndCharacterOfPosition(node.getStart(ast));
        calls.push({ timer, line: pos.line + 1, column: pos.character + 1 });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  const limit = timerRatchet.get(file);
  if (limit === undefined) {
    return calls.map(call => `${file}:${call.line}:${call.column}: Direct ${call.timer}() is blocked. Use state or event-driven rendering for UI updates; use delay() from src/utils/timing.ts only for retry or backoff waits. If a post-layout animation frame is truly required, encapsulate it in a narrow-purpose hook and add that hook file to the timer allowlist.`);
  }
  if (calls.length > limit) {
    return calls.slice(limit).map(call => `${file}:${call.line}:${call.column}: Direct ${call.timer}() exceeds the timer ratchet for this file (limit ${limit}). Remove it or replace it with state/event-driven logic instead of adding another timer.`);
  }
  if (calls.length < limit) {
    return [`${file}: timer ratchet can be lowered from ${limit} to ${calls.length}. Update timerRatchet in scripts/quality.mjs.`];
  }
  return [];
}

const directiveComment = /^(?:eslint|@ts-|prettier|c8\b|v8\b|istanbul|sourceMappingURL|@vitest-environment|@jest-environment|\/ <reference)/;
const excuseComment = /\b(?:TODO|FIXME|HACK|XXX)\b|(?:임시|일단|우회|나중에|for now|temporarily|workaround|테스트 통과|린트 무시|변명)/i;
const codeComment = /^(?:const|let|var)\s+[A-Za-z_$]|^(?:return|throw)\b|^(?:if|for|while|switch|catch)\s*\(|^(?:function|class|interface|enum)\s+[A-Za-z_$]|^type\s+[A-Za-z_$][\w$]*\s*=|^(?:export|import)\s+[A-Za-z_${*]|^await\s+[A-Za-z_$(]|^try\s*\{|^(?:break|continue);?$/;
const licenseComment = /(?:copyright|license|spdx)/i;

function normalizedCommentText(value) {
  return value.toLowerCase().replace(/[^a-z0-9가-힣]/g, '');
}

function collectCommentRanges(ast, source) {
  const ranges = new Map();
  const add = (list) => {
    for (const range of list || []) ranges.set(`${range.pos}:${range.end}`, range);
  };
  function visit(node) {
    for (const child of node.getChildren(ast)) {
      add(ts.getLeadingCommentRanges(source, child.getFullStart()));
      add(ts.getTrailingCommentRanges(source, child.getEnd()));
      visit(child);
    }
  }
  visit(ast);
  return [...ranges.values()].sort((left, right) => left.pos - right.pos);
}

export function checkComments(filename, source) {
  const file = filename.replaceAll('\\', '/');
  if (!file.startsWith('src/') || file.startsWith('src/__tests__/')) return [];
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines = source.split(/\r?\n/);
  const firstCodePos = ast.statements[0]?.getStart(ast) ?? source.length;
  const errors = [];
  for (const range of collectCommentRanges(ast, source)) {
    const raw = source.slice(range.pos, range.end);
    const lineIndex = ast.getLineAndCharacterOfPosition(range.pos).line;
    const jsdoc = raw.startsWith('/**');
    const body = raw.replace(/^\/\*+|\*+\/$/g, '').replace(/^\/+|^\s*\*+/gm, '').trim();
    if (!(licenseComment.test(body) && range.pos < firstCodePos) && !jsdoc && !raw.startsWith('///') && !directiveComment.test(body)) {
      const duplicate = range.kind === ts.SyntaxKind.SingleLineCommentTrivia && isDuplicateComment(body, lines, lineIndex);
      if (excuseComment.test(body) || codeComment.test(body) || duplicate) {
        const kind = codeComment.test(body) ? 'commented-out code' : duplicate ? 'comment that restates the next line' : 'excuse comment';
        errors.push(`${file}:${lineIndex + 1}: ${kind} ("${raw.trim()}"). Delete it; put durable intent in a name, type, test, or docs instead of a comment.`);
      }
    }
  }
  return errors;
}

function isDuplicateComment(body, lines, lineIndex) {
  const text = normalizedCommentText(body);
  if (text.length < 4) return false;
  for (let index = lineIndex + 1; index < lines.length; index += 1) {
    const next = lines[index].trim();
    if (!next || next.startsWith('//')) continue;
    return normalizedCommentText(next).startsWith(text);
  }
  return false;
}

export function checkClaudeMd(source) {
  const lines = source.replace(/^﻿/, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return lines.length === 1 && lines[0] === '@AGENTS.md'
    ? []
    : ['CLAUDE.md must contain only the @AGENTS.md import pointer. Move shared rules into AGENTS.md instead of duplicating them.'];
}

function listFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const absolute = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(absolute, base) : [path.relative(base, absolute).replaceAll('\\', '/')];
  }).sort();
}

function frontmatterFields(body) {
  const fields = {};
  let current;
  for (const line of body.split(/\r?\n/)) {
    const field = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (field) {
      current = field[1];
      fields[current] = field[2].trim();
    } else if (current && /^\s+\S/.test(line)) {
      fields[current] = `${fields[current]} ${line.trim()}`.trim();
    }
  }
  return fields;
}

function isBlockScalar(value) {
  return !value || /^[>|][+-]?$/.test(value);
}

function skillFrontmatterErrors(relative, source) {
  const errors = [];
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return [`${relative}: SKILL.md must start with YAML frontmatter containing name and description`];
  const fields = frontmatterFields(match[1]);
  const name = fields.name?.trim();
  if (isBlockScalar(name)) errors.push(`${relative}: SKILL.md frontmatter is missing name`);
  else if (name !== relative.split('/')[0]) errors.push(`${relative}: frontmatter name "${name}" must match its skill directory`);
  if (isBlockScalar(fields.description?.trim())) errors.push(`${relative}: SKILL.md frontmatter is missing description`);
  return errors;
}

export function checkSkillSync(root = process.cwd()) {
  const agentsRoot = path.join(root, '.agents', 'skills');
  const claudeRoot = path.join(root, '.claude', 'skills');
  const agents = listFiles(agentsRoot);
  const claude = listFiles(claudeRoot);
  const skillFiles = agents.filter(file => file === 'SKILL.md' || file.endsWith('/SKILL.md'));
  const errors = [];
  if (!skillFiles.length) errors.push('.agents/skills contains no SKILL.md files; the shared project skills are missing');
  for (const file of agents) if (!claude.includes(file)) errors.push(`.claude/skills/${file} is missing; copy the same file from .agents/skills/${file}`);
  for (const file of claude) if (!agents.includes(file)) errors.push(`.agents/skills/${file} is missing; the .agents copy is the source of truth. Remove or sync .claude/skills/${file}`);
  for (const file of skillFiles) {
    errors.push(...skillFrontmatterErrors(file, fs.readFileSync(path.join(agentsRoot, file), 'utf8')));
  }
  for (const file of agents.filter(item => claude.includes(item))) {
    const agentsContent = fs.readFileSync(path.join(agentsRoot, file), 'utf8');
    const claudeContent = fs.readFileSync(path.join(claudeRoot, file), 'utf8');
    if (agentsContent !== claudeContent) errors.push(`.claude/skills/${file} differs from .agents/skills/${file}; keep both copies byte-for-byte identical`);
  }
  return errors;
}

export function checkAgentDocs(root = process.cwd()) {
  const claudePath = path.join(root, 'CLAUDE.md');
  const errors = fs.existsSync(claudePath) ? checkClaudeMd(fs.readFileSync(claudePath, 'utf8')) : ['CLAUDE.md is missing; add a single @AGENTS.md import pointer'];
  errors.push(...checkSkillSync(root));
  const skills = listFiles(path.join(root, '.agents', 'skills')).filter(file => file.endsWith('/SKILL.md'));
  errors.push(...checkSkillLinks(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), skills));
  return errors;
}

export function checkSkillLinks(agentsSource, skills) {
  return skills.filter(file => !agentsSource.includes(`(.agents/skills/${file})`))
    .map(file => `AGENTS.md must link .agents/skills/${file} so every agent finds the same skills.`);
}

export function scanSource(dir = 'src') {
  const failures = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) failures.push(...scanSource(file));
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      const source = fs.readFileSync(file, 'utf8');
      failures.push(...checkBoundaries(file, source), ...checkTimers(file, source), ...checkComments(file, source));
    }
  }
  return failures;
}

export function stripRustComments(source, { stripStrings = false } = {}) {
  let out = '';
  let i = 0;
  const blank = (segment) => (stripStrings ? segment.replace(/[^\r\n]/g, ' ') : segment);
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      out += '  ';
      i += 2;
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      let depth = 1;
      out += '  ';
      i += 2;
      while (i < source.length && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth += 1;
          out += '  ';
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth -= 1;
          out += '  ';
          i += 2;
        } else {
          out += source[i] === '\n' || source[i] === '\r' ? source[i] : ' ';
          i += 1;
        }
      }
      continue;
    }
    if (
      (ch === 'r' || ((ch === 'b' || ch === 'c') && next === 'r'))
      && (i === 0 || !/[A-Za-z0-9_]/.test(source[i - 1]))
    ) {
      const rawMatch = source.slice(i).match(/^(?:[bc])?r(#*)"/);
      if (rawMatch) {
        const closing = `"${rawMatch[1]}`;
        const startLen = rawMatch[0].length;
        const end = source.indexOf(closing, i + startLen);
        if (end !== -1) {
          out += blank(source.slice(i, end + closing.length));
          i = end + closing.length;
          continue;
        }
      }
    }
    if (ch === '"') {
      const start = i;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\' && i + 1 < source.length) {
          i += 2;
          continue;
        }
        const done = source[i] === '"';
        i += 1;
        if (done) break;
      }
      out += blank(source.slice(start, i));
      continue;
    }
    if (ch === "'") {
      if (next === '\\') {
        const endQuote = source.indexOf("'", i + 2);
        if (endQuote !== -1 && endQuote - i <= 10 && !/[\r\n]/.test(source.slice(i, endQuote))) {
          out += source.slice(i, endQuote + 1);
          i = endQuote + 1;
          continue;
        }
      } else if (i + 2 < source.length && source[i + 2] === "'" && next !== '\r' && next !== '\n') {
        out += source.slice(i, i + 3);
        i += 3;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

const forbiddenRustSubprocessRules = [
  {
    pattern: /\bCommand::new\s*\(|\bstd::process::Command\b|\btokio::process::Command::new\b/,
    message: 'Direct Command instantiation bypasses Windows CREATE_NO_WINDOW + Stdio::null() guards; use crate::background_process::command(...) instead.',
  },
  {
    pattern: /\bCommandWrap::(?:from|with_new)\b/,
    message: 'Direct CommandWrap bypasses Windows JobObject + CREATE_NO_WINDOW wrapper; use crate::background_process::wrap_job(...) instead.',
  },
  {
    pattern: /\.creation_flags\s*\(/,
    message: 'Overwriting creation_flags outside background_process.rs can clear CREATE_NO_WINDOW and pop up a Windows console.',
  },
  {
    pattern: /\bStdio::inherit\b/,
    message: 'Stdio::inherit can attach or allocate a Windows console window in a GUI subprocess; use Stdio::null() or Stdio::piped().',
  },
  {
    pattern: /\b(?:CREATE_NEW_CONSOLE|DETACHED_PROCESS)\b/,
    message: 'CREATE_NEW_CONSOLE / DETACHED_PROCESS must not be used in GUI background subprocesses on Windows.',
  },
];

function extractRustFunctionBody(source, fnName) {
  const signature = new RegExp(`\\bfn\\s+${fnName}\\b`);
  const match = signature.exec(source);
  if (!match) return '';
  const openIndex = source.indexOf('{', match.index);
  if (openIndex === -1) return '';
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openIndex, i + 1);
    }
  }
  return source.slice(openIndex);
}

export function checkRustWindowsConsole(root = process.cwd()) {
  const errors = [];
  const srcRoot = path.join(root, 'src-tauri', 'src');
  if (!fs.existsSync(srcRoot)) return [`${path.relative(root, srcRoot).replaceAll('\\', '/') || 'src-tauri/src'}: Rust source directory is missing`];

  const mainPath = path.join(srcRoot, 'main.rs');
  if (!fs.existsSync(mainPath)) {
    errors.push('src-tauri/src/main.rs: missing main entrypoint');
  } else {
    const mainClean = stripRustComments(fs.readFileSync(mainPath, 'utf8'));
    if (!/#!\[\s*cfg_attr\s*\(\s*not\s*\(\s*debug_assertions\s*\)\s*,\s*windows_subsystem\s*=\s*"windows"\s*\)\s*]/.test(mainClean)) {
      errors.push('src-tauri/src/main.rs: must keep #![cfg_attr(not(debug_assertions), windows_subsystem = "windows")] so release builds never open a console window.');
    }
  }

  const bgPath = path.join(srcRoot, 'background_process.rs');
  if (!fs.existsSync(bgPath)) {
    errors.push('src-tauri/src/background_process.rs: missing Windows background_process helper module');
  } else {
    const bgClean = stripRustComments(fs.readFileSync(bgPath, 'utf8'));
    const prodSection = bgClean.split(/#\[\s*cfg\s*\(\s*test\s*\)\s*]/)[0] ?? bgClean;
    const commandBody = extractRustFunctionBody(prodSection, 'command');
    const commandCompact = commandBody.replace(/\s+/g, '');
    if (!commandCompact.includes('creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)')) {
      errors.push('src-tauri/src/background_process.rs: command() must set CREATE_NO_WINDOW via .creation_flags(...) on Windows.');
    }
    if (
      !commandCompact.includes('.stdin(std::process::Stdio::null())')
      || !commandCompact.includes('.stdout(std::process::Stdio::piped())')
      || !commandCompact.includes('.stderr(std::process::Stdio::piped())')
    ) {
      errors.push('src-tauri/src/background_process.rs: command() must set explicit default Stdio::null()/piped() handles on Windows.');
    }
    const wrapJobBody = extractRustFunctionBody(prodSection, 'wrap_job');
    if (!/CreationFlags\s*\(\s*windows_sys::Win32::System::Threading::CREATE_NO_WINDOW\s*,?\s*\)/.test(wrapJobBody)) {
      errors.push('src-tauri/src/background_process.rs: wrap_job() must wrap CreationFlags(CREATE_NO_WINDOW) on Windows.');
    }
  }

  for (const rel of listFiles(srcRoot)) {
    if (!rel.endsWith('.rs') || rel === 'background_process.rs') continue;
    const clean = stripRustComments(fs.readFileSync(path.join(srcRoot, rel), 'utf8'), { stripStrings: true });
    const lines = clean.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      for (const rule of forbiddenRustSubprocessRules) {
        if (rule.pattern.test(line)) {
          errors.push(`src-tauri/src/${rel}:${idx + 1}: ${rule.message}`);
        }
      }
    }
  }

  return errors;
}

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { stripRustComments } from './quality.mjs';

const handlerFile = 'src-tauri/src/lib.rs';
const bridgeDir = 'src/services/tauri';

/** Command names listed in `tauri::generate_handler![...]`. */
export function registeredCommands(rustSource) {
  const list = /generate_handler!\s*\[([\s\S]*?)\]\s*\)/.exec(stripRustComments(rustSource))?.[1];
  if (list === undefined) return [];
  return list
    .replace(/#\s*\[[^\]]*\]/g, '')
    .split(',')
    .map(entry => entry.trim().split('::').at(-1).trim())
    .filter(Boolean);
}

/** Command names passed to `tauriInvoke(...)`, plus calls whose name cannot be read statically. */
export function invokedCommands(filename, source) {
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const names = [];
  const unreadable = [];
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'tauriInvoke') {
      const [command] = node.arguments;
      if (command && ts.isStringLiteralLike(command)) names.push(command.text);
      else unreadable.push(`${filename}:${ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return { names, unreadable };
}

export function compareTauriCommands(rustSource, bridgeSources) {
  const registered = registeredCommands(rustSource);
  if (!registered.length) return [`${handlerFile}: no commands found in generate_handler![...]; update scripts/tauri-commands.mjs if the registration moved.`];
  const calls = Object.entries(bridgeSources).map(([file, source]) => [file, invokedCommands(file, source)]);
  const invoked = new Set(calls.flatMap(([, call]) => call.names));
  return [
    ...calls.flatMap(([, call]) => call.unreadable.map(at => `${at}: pass the command name to tauriInvoke() as a string literal so it can be checked against ${handlerFile}.`)),
    ...calls.flatMap(([file, call]) => call.names
      .filter(name => !registered.includes(name))
      .map(name => `${file}: tauriInvoke('${name}') has no matching command in ${handlerFile} generate_handler![...]; it would fail only at runtime.`)),
    ...registered
      .filter(name => !invoked.has(name))
      .map(name => `${handlerFile}: ${name} is registered but no tauriInvoke() call in ${bridgeDir}/ uses it. Remove the command or add its bridge function.`),
  ];
}

export function checkTauriCommands(root = process.cwd()) {
  const bridge = path.join(root, bridgeDir);
  const sources = Object.fromEntries(fs.readdirSync(bridge)
    .filter(file => file.endsWith('.ts'))
    .map(file => [`${bridgeDir}/${file}`, fs.readFileSync(path.join(bridge, file), 'utf8')]));
  return compareTauriCommands(fs.readFileSync(path.join(root, handlerFile), 'utf8'), sources);
}

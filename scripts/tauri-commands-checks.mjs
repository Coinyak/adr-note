import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkTauriCommands, compareTauriCommands, registeredCommands } from './tauri-commands.mjs';

const rust = `
  .invoke_handler(tauri::generate_handler![
      commands::load_cases_cmd,
      // commands::old_cmd,
      #[cfg(windows)]
      emr_commands::index_emr_cmd,
  ])
`;
const bridge = (body) => ({ 'src/services/tauri/example.ts': body });
const load = "tauriInvoke<void>('load_cases_cmd');";
const index = "tauriInvoke<Status[]>(\n  'index_emr_cmd',\n  { id },\n);";

test('Tauri command names on both sides match in the repository', () => {
  assert.deepEqual(checkTauriCommands(), []);
});

test('Tauri command check reads module paths, comments, attributes, and multi-line calls', () => {
  assert.deepEqual(registeredCommands(rust), ['load_cases_cmd', 'index_emr_cmd']);
  assert.deepEqual(compareTauriCommands(rust, bridge(load + index)), []);
});

test('Tauri command check rejects unregistered, unused, and unreadable commands', () => {
  const misspelled = compareTauriCommands(rust, bridge(`${load}${index}tauriInvoke('load_case_cmd');`));
  assert.equal(misspelled.length, 1);
  assert.match(misspelled[0], /load_case_cmd.*no matching command/);

  const unused = compareTauriCommands(rust, bridge(load));
  assert.equal(unused.length, 1);
  assert.match(unused[0], /index_emr_cmd is registered but no/);

  const unreadable = compareTauriCommands(rust, bridge(`${load}${index}\ntauriInvoke(name);`));
  assert.equal(unreadable.length, 1);
  assert.match(unreadable[0], /example\.ts:5: pass the command name/);
});

test('Tauri command check fails loudly when the registration cannot be found', () => {
  assert.match(compareTauriCommands('fn run() {}', bridge(load))[0], /no commands found/);
});

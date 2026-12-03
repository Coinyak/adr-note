import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Rust test executables have no Tauri application manifest. The dialog dependency
// imports TaskDialogIndirect, which is only available with Common Controls v6.
const manifest = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*" /></dependentAssembly></dependency>
</assembly>\n`;

let directory;
let tempRoot;
let success = false;
try {
  const [source, ...args] = process.argv.slice(2);
  if (!source) throw new Error('Missing Rust test executable');
  tempRoot = fs.realpathSync(path.resolve(os.tmpdir()));
  directory = fs.mkdtempSync(path.join(tempRoot, 'adr-rust-test-'));
  const executable = path.join(directory, path.basename(source));
  fs.copyFileSync(source, executable);
  fs.writeFileSync(`${executable}.manifest`, manifest);
  const appdata = path.join(directory, 'appdata');
  const localappdata = path.join(directory, 'localappdata');
  const home = path.join(directory, 'home');
  fs.mkdirSync(appdata);
  fs.mkdirSync(localappdata);
  fs.mkdirSync(home);
  const result = spawnSync(executable, args, {
    stdio: 'inherit',
    shell: false,
    env: { ...process.env, APPDATA: appdata, LOCALAPPDATA: localappdata, HOME: home, USERPROFILE: home },
  });
  if (result.error) throw result.error;
  if (result.status === null) throw new Error(`Rust test process ended by signal ${result.signal ?? 'unknown'}`);
  process.exitCode = result.status;
  success = result.status === 0;
} catch (error) {
  console.error(`Windows Rust test runner: ${error.message}`);
  process.exitCode = 1;
} finally {
  if (directory && success) {
    try {
      if (!path.isAbsolute(directory) || path.dirname(directory) !== tempRoot ||
          !path.basename(directory).startsWith('adr-rust-test-') || fs.realpathSync(directory) !== directory) {
        throw new Error('Temporary directory is outside the expected location');
      }
      fs.rmSync(directory, { recursive: true, force: true });
    }
    catch (error) { console.error(`Could not remove Rust test directory ${directory}: ${error.message}`); process.exitCode = 1; }
  } else if (directory) {
    console.error(`Rust test files retained for inspection: ${directory}`);
  }
}

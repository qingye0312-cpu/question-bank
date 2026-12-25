import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('closing to tray starts a silent update and blocks exit with the in-progress dialog', () => {
  const lib = read('desktop/src-tauri/src/lib.rs');
  const updater = read('desktop/src-tauri/src/updater.rs');
  const main = read('desktop/src/main.tsx');
  assert.match(lib, /updater::start_background_update\(w\.app_handle\(\)\.clone\(\)\)/);
  assert.match(lib, /background_update_active\(\)[\s\S]{0,160}show_update_blocked\(w\.app_handle\(\)\)/);
  assert.match(lib, /RunEvent::ExitRequested[\s\S]{0,260}api\.prevent_exit\(\)/);
  assert.match(lib, /BACKGROUND_RESTART_FLAG/);
  assert.match(updater, /download_and_install\(\|_, _\| \{\}, \|\| \{\}\)/);
  assert.match(updater, /pub fn background_update_active\(\) -> bool/);
  assert.match(updater, /software-update-blocked/);
  assert.match(updater, /software-update-unblocked/);
  assert.match(main, /listen\('software-update-blocked'/);
  assert.match(main, /升级中，请勿关闭/);
  assert.equal(JSON.parse(read('desktop/src-tauri/tauri.conf.json')).app.windows[0].visible, false);
});

test('Windows background installs use the quiet NSIS mode', () => {
  const writer = read('tools/desktop-release/write-updater-config.mjs');
  assert.match(writer, /windows:\s*\{ installMode: 'quiet' \}/);
});

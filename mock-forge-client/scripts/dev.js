const { spawn } = require('child_process');
const { execFileSync } = require('child_process');
const path = require('path');

// Electron 42+ downloads its binary lazily; requiring the package path
// triggers the download so the plist patch below finds the app bundle.
try {
  require('electron');
} catch {
  // vite-plugin-electron surfaces the real error when it spawns Electron.
}
execFileSync(process.execPath, [path.join(__dirname, 'patch-electron-plist.js')], {
  stdio: 'inherit',
});
execFileSync(process.execPath, [path.join(__dirname, 'build-proxy.js')], {
  stdio: 'inherit',
});

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn('vite', [], {
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32',
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});

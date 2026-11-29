#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';

const node = process.execPath;
run(node, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json']);
run(node, ['scripts/copy-static.mjs']);
if (!existsSync('node_modules/electron/dist/electron')) {
  run(node, ['node_modules/electron/install.js']);
}

rmSync('out', { recursive: true, force: true });
rmSync('dist/linux-unpacked', { recursive: true, force: true });
const env = { ...process.env, BUILD_TARGET: 'linux', CSC_IDENTITY_AUTO_DISCOVERY: 'false' };
delete env.THECLOCKPOKER_RELEASE;
delete env.CSC_LINK;
delete env.CSC_KEY_PASSWORD;
run(node, ['scripts/electron-builder-run.mjs', '--dir-pack', '--', '--linux', '--x64', '--dir'], env);

if (process.platform === 'linux' && existsSync('/usr/bin/xvfb-run')) {
  run('xvfb-run', ['-a', node, 'scripts/packaged-smoke.mjs'], env);
} else {
  run(node, ['scripts/packaged-smoke.mjs'], env);
}

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { stdio: 'inherit', env, shell: false });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

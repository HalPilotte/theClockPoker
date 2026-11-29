import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { ICON_PNG, TRACKED_ICON_FILES, iconGateFailure } from '../src/packaging/icon-gate.js';
import { envPrefixes } from '../src/packaging/retired.js';

const root = join(import.meta.dirname, '..', '..');
const secrets = {
  PATH: process.env.PATH,
  CSC_LINK: 'c2ln',
  CSC_KEY_PASSWORD: 'pw',
  APPLE_API_KEY_P8_B64: 'eA',
  APPLE_API_KEY_ID: 'KEYID12345',
  APPLE_API_ISSUER: 'issuer',
  SKIP_ICON_GATE: '1',
};

type RecordFile = {
  status: string;
  quote: string;
  approvedBy: string;
  approvedAt: string;
  channel: string;
  sha256: Record<string, string>;
};

function loadRecord(): RecordFile {
  return JSON.parse(readFileSync(join(root, 'docs/assets/icon-approval.json'), 'utf8')) as RecordFile;
}

function withRepo(mutate: (dir: string, record: RecordFile) => void, raw?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'icon-gate-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'icon-gate@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Icon Gate'], { cwd: dir });
  for (const rel of TRACKED_ICON_FILES) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    copyFileSync(join(root, rel), join(dir, rel));
  }
  const record = loadRecord();
  mutate(dir, record);
  writeFileSync(join(dir, 'docs/assets/icon-approval.json'), raw ?? `${JSON.stringify(record, null, 2)}\n`);
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '--no-gpg-sign', '-m', 'icons'], { cwd: dir });
  return dir;
}

function runScript(
  script: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  args: string[] = [],
): { status: number | null; output: string } {
  const ran = spawnSync(process.execPath, [join(root, script), ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
  return { status: ran.status, output: `${ran.stdout ?? ''}${ran.stderr ?? ''}` };
}

function assertRejected(dir: string, env: NodeJS.ProcessEnv, pattern: RegExp): void {
  const gate = iconGateFailure(dir, env, 'release');
  assert.match(gate ?? '', pattern);
  const preflight = runScript('scripts/release-preflight.mjs', dir, env);
  assert.notEqual(preflight.status, 0);
  assert.match(preflight.output, pattern);
  assert.doesNotMatch(preflight.output, /electron-builder\/cli/);
  const runner = runScript('scripts/electron-builder-run.mjs', dir, env);
  assert.notEqual(runner.status, 0);
  assert.match(runner.output, pattern);
  assert.doesNotMatch(runner.output, /Cannot find module|electron-builder\/cli/);
}

const cases: Array<{
  name: string;
  pattern: RegExp;
  mutate: (dir: string, record: RecordFile) => void;
  raw?: string;
}> = [
  {
    name: 'status pending',
    pattern: /approval status must be approved/,
    mutate: (_dir, record) => {
      record.status = 'pending';
    },
  },
  {
    name: 'blank quote',
    pattern: /empty approval quote/,
    mutate: (_dir, record) => {
      record.quote = '';
    },
  },
  {
    name: 'wrong approvedBy',
    pattern: /approvedBy must be maintainer/,
    mutate: (_dir, record) => {
      record.approvedBy = 'Someone Else';
    },
  },
  {
    name: 'one sha256 value changed',
    pattern: /approval sha256 mismatch build\/icon\.png/,
    mutate: (_dir, record) => {
      record.sha256['build/icon.png'] = 'a'.repeat(64);
    },
  },
  {
    name: 'tampered icon file',
    pattern: /approval sha256 mismatch build\/icon\.png/,
    mutate: (dir) => {
      const file = join(dir, ICON_PNG);
      const bytes = readFileSync(file);
      bytes[bytes.length - 1] ^= 0xff;
      writeFileSync(file, bytes);
    },
  },
  {
    name: 'missing sha256 key',
    pattern: /approval sha256 must have exactly 8 keys/,
    mutate: (_dir, record) => {
      delete record.sha256['build/icon.png'];
    },
  },
  {
    name: 'extra sha256 key',
    pattern: /approval sha256 must have exactly 8 keys/,
    mutate: (_dir, record) => {
      record.sha256['build/extra.png'] = 'b'.repeat(64);
    },
  },
  {
    name: 'non-JSON record',
    pattern: /icon approval file is not JSON/,
    mutate: () => {},
    raw: '{',
  },
  {
    name: 'whitespace-only quote',
    pattern: /empty approval quote/,
    mutate: (_dir, record) => {
      record.quote = ' \t ';
    },
  },
  {
    name: 'case-folded status',
    pattern: /approval status must be approved/,
    mutate: (_dir, record) => {
      record.status = 'APPROVED';
    },
  },
  {
    name: 'case-folded approvedBy',
    pattern: /approvedBy must be maintainer/,
    mutate: (_dir, record) => {
      record.approvedBy = 'someone-else';
    },
  },
  {
    name: 'empty approvedAt',
    pattern: /empty approval approvedAt/,
    mutate: (_dir, record) => {
      record.approvedAt = '';
    },
  },
  {
    name: 'empty channel',
    pattern: /empty approval channel/,
    mutate: (_dir, record) => {
      record.channel = '';
    },
  },
];

for (const ci of [undefined, '1'] as const) {
  for (const item of cases) {
    test(`the icon gate rejects ${item.name}${ci ? ' when CI is set' : ''}`, () => {
      const dir = withRepo(item.mutate, item.raw);
      try {
        const env: NodeJS.ProcessEnv = { ...secrets };
        if (ci) env.CI = ci;
        else delete env.CI;
        assertRejected(dir, env, item.pattern);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}

test('the approved icon record passes the gate and the release preflight', () => {
  assert.equal(iconGateFailure(root, { ...secrets, CI: '1' }, 'release'), null);
  const ran = runScript('scripts/release-preflight.mjs', root, { ...secrets, CI: '1' });
  assert.equal(ran.status, 0, ran.output);
});

test('the release preflight refuses mixed-case retired variables', () => {
  const [room, initials] = envPrefixes();
  const names = [
    `${room.toLowerCase()}x`,
    `${initials[0]}${initials.slice(1, 3).toLowerCase()}_X`,
    `${room}X`,
  ];
  for (const name of names) {
    const ran = runScript('scripts/release-preflight.mjs', root, { ...secrets, [name]: '1' });
    assert.notEqual(ran.status, 0, name);
    assert.match(ran.output, new RegExp(`retired environment variable: ${name}`, 'i'));
  }
});

for (const ci of [undefined, '1'] as const) {
  test(`the --dir pack path refuses a bad approval record${ci ? ' when CI is set' : ''}`, () => {
    const dir = withRepo((_dir, record) => {
      record.status = 'pending';
    });
    try {
      const env: NodeJS.ProcessEnv = { ...secrets };
      if (ci) env.CI = ci;
      else delete env.CI;
      assert.match(iconGateFailure(dir, env, 'test') ?? '', /approval status must be approved/);
      const preflight = runScript('scripts/release-preflight.mjs', dir, env);
      assert.notEqual(preflight.status, 0);
      assert.match(preflight.output, /approval status must be approved/);
      const runner = runScript('scripts/electron-builder-run.mjs', dir, env, ['--dir-pack', '--', '--linux', '--x64', '--dir']);
      assert.notEqual(runner.status, 0);
      assert.match(runner.output, /approval status must be approved/);
      assert.doesNotMatch(runner.output, /Cannot find module|electron-builder\/cli/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { DialogService } from '../src/desktop/dialogs.js';
import { cliPinShapeOk, readPin, saveDesktopPin, savePin, verifyPin } from '../src/pin.js';
import { createDesktopServers, ensurePin, promptPin, type Log } from '../src/server.js';

const root = join(import.meta.dirname, '..', '..');

test('the CLI PIN stays 6 to 12 digits and the desktop dialog keeps 4 to 12', async () => {
  assert.equal(cliPinShapeOk('0000'), false);
  assert.equal(cliPinShapeOk('1234'), false);
  assert.equal(cliPinShapeOk('12345'), false);
  assert.equal(cliPinShapeOk('135790'), true);
  const prompt = readFileSync(join(root, 'src/server.ts'), 'utf8');
  assert.match(prompt, /Set the staff PIN \(6 to 12 digits\)/);
  assert.match(prompt, /Use 6 to 12 digits\./);
  assert.match(prompt, /cliPinShapeOk\(pin\)/);

  const dir = mkdtempSync(join(tmpdir(), 'cli-pin-'));
  const config = join(dir, 'config.json');
  try {
    for (const pin of ['0000', '1234', '12345']) {
      assert.throws(() => savePin(config, pin), /6 to 12/);
    }
    savePin(config, '135790');
    assert.equal(verifyPin('135790', readPin(config)!), true);
    writeFileSync(join(dir, 'theclockpoker.sqlite'), Buffer.from('db'));
    saveDesktopPin(config, '1357');
    assert.equal(verifyPin('1357', readPin(config)!), true);
    assert.equal(verifyPin('0000', readPin(config)!), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const data = mkdtempSync(join(tmpdir(), 'desk-pin-'));
  const handle = createDesktopServers({
    dataDir: data,
    localPort: 0,
    tunnelPort: 0,
    sleep: async () => {},
    log: { info() {}, warn() {}, error() {} },
  });
  try {
    const service = new DialogService({
      platform: 'linux',
      dataDir: data,
      configPath: join(data, 'config.json'),
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (plain) => Buffer.from(plain),
      },
      applyAcl: () => {},
      stopChild: () => {},
      setPin: (pin, hooks) => handle.setPin(pin, hooks),
      clearHardStops: () => handle.clearHardStops(),
      reloadTunnelConfig: () => handle.reloadTunnelConfig(),
      getTunnelConfig: () => handle.getTunnelConfig(),
    });
    service.open('pin', 7);
    assert.deepEqual(service.setPin(7, '1357', '1357'), { ok: true });
    assert.equal(verifyPin('1357', readPin(join(data, 'config.json'))!), true);
    assert.deepEqual(service.setPin(7, '0000', '0000'), { ok: false, error: 'invalid_pin' });
    assert.deepEqual(service.setPin(7, '1234', '1234'), { ok: false, error: 'invalid_pin' });
    assert.equal(verifyPin('1357', readPin(join(data, 'config.json'))!), true);
  } finally {
    await handle.close();
    rmSync(data, { recursive: true, force: true });
  }
});

test('promptPin accepts 135790 and a newline in one chunk and does not echo it', async () => {
  const entered = await enterPin(['135790\n']);
  assert.equal(entered.pin, '135790');
  assert.equal(entered.output.includes('135790'), false);
  assert.match(entered.output, /It will not be shown: \n$/);
  assert.deepEqual(entered.raw, [true, false]);
});

test('promptPin accepts a pasted PIN ended by CR', async () => {
  const entered = await enterPin(['135790\r']);
  assert.equal(entered.pin, '135790');
  assert.equal(entered.output.includes('135790'), false);
});

test('promptPin accepts a pasted PIN ended by CR LF and ignores bytes after it', async () => {
  const entered = await enterPin(['135790\r\n9999']);
  assert.equal(entered.pin, '135790');
  assert.equal(entered.output.includes('135790'), false);
  assert.equal(entered.output.includes('9999'), false);
});

test('promptPin accepts a PIN split across two chunks', async () => {
  const entered = await enterPin(['135', '790\n']);
  assert.equal(entered.pin, '135790');
  assert.equal(entered.output.includes('135790'), false);
});

test('promptPin applies backspace and DEL inside a chunk and skips other characters', async () => {
  const deleted = await enterPin(['13579\u007f0\n']);
  assert.equal(deleted.pin, '13570');
  const backed = await enterPin(['13579\b0\n']);
  assert.equal(backed.pin, '13570');
  const skipped = await enterPin(['12ab347890\n']);
  assert.equal(skipped.pin, '12347890');
});

test('promptPin exits when Ctrl-C arrives inside a chunk', () => {
  const io = openPrompt();
  const original = process.exit;
  let code: number | undefined;
  process.exit = ((status?: number) => {
    code = status;
    throw new Error('exit');
  }) as typeof process.exit;
  try {
    void promptPin(io.stdin, io.stdout);
    assert.throws(() => io.stdin.write('135\u0003'), /exit/);
    assert.equal(code, 1);
    assert.equal(io.text().includes('135'), false);
    assert.match(io.text(), /It will not be shown: \n$/);
  } finally {
    process.exit = original;
  }
});

test('promptPin still accepts one character per chunk, including backspace', async () => {
  const entered = await enterPin(['1', '3', '5', '7', '9', '\u007f', '0', '\n']);
  assert.equal(entered.pin, '13570');
  assert.equal(entered.output.includes('13570'), false);
  assert.deepEqual(entered.raw, [true, false]);
});

test('promptPin still exits when Ctrl-C is its own chunk', () => {
  const io = openPrompt();
  const original = process.exit;
  let code: number | undefined;
  process.exit = ((status?: number) => {
    code = status;
    throw new Error('exit');
  }) as typeof process.exit;
  try {
    void promptPin(io.stdin, io.stdout);
    assert.throws(() => io.stdin.write('\u0003'), /exit/);
    assert.equal(code, 1);
  } finally {
    process.exit = original;
  }
});

test('promptPin keeps at most 12 digits from one chunk', async () => {
  const entered = await enterPin(['1234567890123456\n']);
  assert.equal(entered.pin, '123456789012');
});

test('ensurePin still rejects a PIN shorter than 6 digits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-pin-short-'));
  const config = join(dir, 'config.json');
  const logs: string[] = [];
  const log: Log = {
    info(message) { logs.push(message); },
    warn(message) { logs.push(message); },
    error(message) { logs.push(message); },
  };
  let calls = 0;
  try {
    await ensurePin(config, log, async () => {
      calls += 1;
      return calls === 1 ? '12345' : '135790';
    }, true);
    assert.equal(calls, 2);
    assert.equal(logs.includes('Use 6 to 12 digits.'), true);
    assert.equal(verifyPin('135790', readPin(config)!), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

type ScriptedStdin = PassThrough & {
  setRawMode(mode: boolean): void;
  raw: boolean[];
};

function openPrompt(): { stdin: ScriptedStdin; stdout: Writable; text: () => string } {
  const stdin = new PassThrough() as ScriptedStdin;
  stdin.raw = [];
  stdin.setRawMode = (mode: boolean) => {
    stdin.raw.push(mode);
  };
  let output = '';
  const stdout = new Writable({
    write(chunk, _encoding, callback) {
      output += chunk.toString();
      callback();
    },
  });
  return { stdin, stdout, text: () => output };
}

async function enterPin(chunks: string[]): Promise<{ pin: string; output: string; raw: boolean[] }> {
  const io = openPrompt();
  const pending = promptPin(io.stdin, io.stdout);
  for (const chunk of chunks) io.stdin.write(chunk);
  const pin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`promptPin ignored ${JSON.stringify(chunks)}`)), 250);
    pending.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
  return { pin, output: io.text(), raw: io.stdin.raw };
}

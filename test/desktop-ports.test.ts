import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { parseDesktopPort, resolveDesktopPorts } from '../src/desktop/ports.js';
import { startDesktop } from '../src/desktop/runtime.js';

test('desktop ports default to 8080, 8081, and 8082', () => {
  assert.deepEqual(resolveDesktopPorts({}), { localPort: 8080, tunnelPort: 8081, lanPort: 8082 });
  assert.equal(parseDesktopPort('1024', 'THECLOCKPOKER_LOCAL_PORT'), 1024);
  assert.equal(parseDesktopPort('65535', 'THECLOCKPOKER_LOCAL_PORT'), 65535);
});

test('desktop ports refuse 5000, 7000, 20241-20245, and collisions before listen', async () => {
  for (const port of ['80', '1023', '5000', '7000', '20241', '20242', '20243', '20244', '20245', '65536', '0', '8080.5', 'abc', '']) {
    assert.throws(() => resolveDesktopPorts({ THECLOCKPOKER_LOCAL_PORT: port }), Error, port);
  }
  assert.throws(() => resolveDesktopPorts({ THECLOCKPOKER_LOCAL_PORT: '8080', THECLOCKPOKER_TUNNEL_PORT: '8080', THECLOCKPOKER_LAN_PORT: '8082' }));
  assert.throws(() => resolveDesktopPorts({ THECLOCKPOKER_LOCAL_PORT: '8080', THECLOCKPOKER_TUNNEL_PORT: '8081', THECLOCKPOKER_LAN_PORT: '8080' }));
  assert.throws(() => resolveDesktopPorts({ THECLOCKPOKER_LOCAL_PORT: '8080', THECLOCKPOKER_TUNNEL_PORT: '8081', THECLOCKPOKER_LAN_PORT: '8081' }));

  const dir = mkdtempSync(join(tmpdir(), 'theclockpoker-port-'));
  try {
    await assert.rejects(() =>
      startDesktop({
        env: {
          THECLOCKPOKER_DATA_DIR: dir,
          THECLOCKPOKER_LOCAL_PORT: '18080',
          THECLOCKPOKER_TUNNEL_PORT: '5000',
          THECLOCKPOKER_LAN_PORT: '18082',
        },
      }),
    );
    assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), false);
    await assert.rejects(() =>
      startDesktop({
        env: {
          THECLOCKPOKER_DATA_DIR: dir,
          THECLOCKPOKER_LOCAL_PORT: '18080',
          THECLOCKPOKER_TUNNEL_PORT: '18080',
          THECLOCKPOKER_LAN_PORT: '18082',
        },
      }),
    );
    assert.equal(existsSync(join(dir, 'theclockpoker.sqlite')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

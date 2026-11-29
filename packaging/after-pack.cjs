'use strict';

async function afterPack(context) {
  const { flipPackagedApp } = await import('../dist/src/packaging/fuses.js');
  await flipPackagedApp(context);
}

module.exports = afterPack;

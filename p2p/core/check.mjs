import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const dir = resolve(process.argv[2] || '_p2p');
const {default: makeCore} = await import(pathToFileURL(resolve(dir, 'goal3-core.mjs')));
const wasmBinary = readFileSync(resolve(dir, 'goal3-core.wasm'));

// Original test cartridge. Latch pads, then save the A bits read from $4016/$4017.
const probe = Buffer.alloc(16 + 32768 + 8192);
probe.set([0x4e, 0x45, 0x53, 0x1a, 2, 1, 0, 0, 0, 0, 0, 0xc0, 0, 0x21], 0);
probe.set([
  0x78, 0xd8, 0xa2, 0xff, 0x9a,
  0xa9, 0x01, 0x8d, 0x16, 0x40, 0xa9, 0x00, 0x8d, 0x16, 0x40,
  0xad, 0x16, 0x40, 0x29, 0x3f, 0x85, 0x20,
  0xad, 0x17, 0x40, 0x29, 0x3f, 0x85, 0x21,
  0x4c, 0x05, 0x80
], 16);
probe.set([0, 0x80, 0, 0x80, 0, 0x80], 16 + 32768 - 6);

async function setup(rom) {
  let geometry;
  let samples = 0;
  const core = await makeCore({
    wasmBinary, print() {}, printErr() {},
    onVideo(_frame, width, height) { geometry = [width, height]; },
    onAudio(audio) { samples += audio.length; }
  });
  const data = core._malloc(rom.length);
  const pad = core._malloc(12);
  core.HEAPU8.set(rom, data);
  assert.equal(core._goal3_load(data, rom.length), 1);
  return {
    frame(masks) {
      core.HEAPU8.set(masks, pad);
      core._goal3_frame(pad);
      return core._goal3_ram_hash() >>> 0;
    },
    geometry: () => geometry,
    samples: () => samples
  };
}

const a = await setup(probe);
const b = await setup(probe);
const hashes = new Set();
const masks = new Uint8Array(12);
for (let port = -1; port < 12; port++) {
  masks.fill(0);
  if (port >= 0) masks[port] = 16;
  for (let frame = 0; frame < 5; frame++) {
    const hash = a.frame(masks);
    assert.equal(hash, b.frame(masks), 'Independent cores diverged');
    if (frame === 4) hashes.add(hash);
  }
}
assert.equal(hashes.size, 13, 'Each of the twelve controller ports must reach the ROM');
assert.equal(a.geometry()[0], 512);
assert.ok(a.samples() > 0);
console.log('Wasm produced wide video and audio with twelve independent cartridge inputs.');

if (process.argv[3]) {
  const rom = readFileSync(process.argv[3]);
  const left = await setup(rom);
  const right = await setup(rom);
  masks.fill(0);
  for (let frame = 0; frame < 240; frame++) assert.equal(left.frame(masks), right.frame(masks));
  assert.equal(left.geometry()[0], 512);
  assert.ok(left.samples() > 0);
  console.log('Private cartridge ran 240 deterministic frames, without sending game buttons.');
}

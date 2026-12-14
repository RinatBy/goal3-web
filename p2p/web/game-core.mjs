import createCore from './goal3-core.mjs';
import {attachMenuHover} from './menu-hover.mjs';

const ROM_SHA256 = '15aa51e173dc2fe484e6e06818101eb703505108a64356aa6890aed5e2f69f81';
const T343_ROM_SIZE = 10485776;
const PORTS = 12;
const MAX_STATE_SIZE = 16 * 1024 * 1024;
const STATE_BLOCK_BYTES = 4096;
const T343_BOOT_FRAMES = 240;

async function validateRom(bytes) {
  if (bytes.length !== T343_ROM_SIZE) throw new Error('rom');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const digest = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
  if (digest !== ROM_SHA256) throw new Error('rom');
  return bytes;
}

export async function fetchRom(signalUrl, ticket, signal) {
  const url = new URL('rom/' + ROM_SHA256, signalUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  const cache = await globalThis.caches?.open('goal3-rom-v1').catch(() => null);
  const stored = await cache?.match(url.href).catch(() => null);
  if (stored) {
    try { return await validateRom(new Uint8Array(await stored.arrayBuffer())); }
    catch { await cache.delete(url.href).catch(() => {}); }
  }
  if (!ticket) throw new Error('rom-network');
  const response = await fetch(url, {
    headers: {Authorization: 'Bearer ' + ticket}, cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)])
  });
  if (!response.ok) throw new Error('rom-network');
  const bytes = await validateRom(new Uint8Array(await response.arrayBuffer()));
  await cache?.put(url.href, new Response(bytes)).catch(() => {});
  return bytes;
}

function encodeState(raw, bitmapBytes) {
  // Most cartridge graphics stay unchanged. Store one bit per nonzero block.
  const bitmap = new Uint8Array(bitmapBytes);
  const blocks = [];
  let length = bitmapBytes;
  for (let offset = 0, index = 0; offset < raw.length; offset += STATE_BLOCK_BYTES, index++) {
    const end = Math.min(offset + STATE_BLOCK_BYTES, raw.length);
    let first = offset;
    while (first < end && raw[first] === 0) first++;
    if (first === end) continue;
    bitmap[index >> 3] |= 1 << (index & 7);
    blocks.push(raw.subarray(offset, end));
    length += end - offset;
  }
  const result = new Uint8Array(length);
  result.set(bitmap);
  let offset = bitmapBytes;
  for (const block of blocks) {
    result.set(block, offset);
    offset += block.length;
  }
  return result;
}

function decodeState(packed, raw, bitmapBytes) {
  const blocks = Math.ceil(raw.length / STATE_BLOCK_BYTES);
  const excessBits = bitmapBytes * 8 - blocks;
  if (excessBits && packed[bitmapBytes - 1] >> (8 - excessBits)) return false;
  raw.fill(0);
  let read = bitmapBytes;
  for (let index = 0; index < blocks; index++) {
    if (!(packed[index >> 3] & (1 << (index & 7)))) continue;
    const offset = index * STATE_BLOCK_BYTES;
    const end = read + Math.min(STATE_BLOCK_BYTES, raw.length - offset);
    if (end > packed.length) return false;
    raw.set(packed.subarray(read, end), offset);
    read = end;
  }
  return read === packed.length;
}

export async function loadGame(bytes, canvas) {
  const context = canvas.getContext('2d', {alpha: false});
  let image;
  let menuHover;
  let audio;
  let output;
  let audioTime = 0;
  let audioRate;
  let bootFrames = 0;
  let preparingRestore = false;
  const core = await createCore({
    print: () => {},
    onVideo(pixels, width, height, stride) {
      if (preparingRestore) return;
      if (!image || image.width !== width || image.height !== height) {
        canvas.width = width;
        canvas.height = height;
        image = context.createImageData(width, height);
      }
      const rgba = new Uint32Array(image.data.buffer);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const pixel = pixels[y * stride + x];
          const red = (pixel >> 11) & 31;
          const green = (pixel >> 5) & 63;
          const blue = pixel & 31;
          rgba[y * width + x] = 0xff000000 | ((blue << 3 | blue >> 2) << 16) |
            ((green << 2 | green >> 4) << 8) | (red << 3 | red >> 2);
        }
      }
      context.putImageData(image, 0, 0);
      menuHover?.frame(pixels, width, height, stride);
    },
    onAudio(samples) {
      if (preparingRestore || audio?.state !== 'running' || output.gain.value === 0 || samples.length === 0) return;
      const now = audio.currentTime;
      if (audioTime > now + 0.1) return;
      if (audioTime < now) audioTime = now + 0.025;
      const buffer = audio.createBuffer(2, samples.length / 2, audioRate);
      for (let channel = 0; channel < 2; channel++) {
        const output = buffer.getChannelData(channel);
        for (let i = 0; i < output.length; i++) output[i] = samples[i * 2 + channel] / 32768;
      }
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(output);
      source.start(audioTime);
      audioTime += buffer.duration;
    }
  });
  const romPointer = core._malloc(bytes.length);
  const maskPointer = core._malloc(PORTS);
  if (!romPointer || !maskPointer) throw new Error('core');
  core.HEAPU8.set(bytes, romPointer);
  if (!core._goal3_load(romPointer, bytes.length)) throw new Error('core');
  const stateSize = core._goal3_state_size();
  const statePointer = stateSize > 0 && stateSize <= MAX_STATE_SIZE ? core._malloc(stateSize) : 0;
  if (!statePointer) throw new Error('core');
  const fps = core._goal3_fps();
  audioRate = core._goal3_audio_rate();
  const t343 = bytes.length === T343_ROM_SIZE;
  const bitmapBytes = t343 ? Math.ceil(stateSize / (8 * STATE_BLOCK_BYTES)) : 0;
  const acceptsStateSize = size => Number.isSafeInteger(size) &&
    (t343 ? size >= bitmapBytes && size <= bitmapBytes + stateSize : size === stateSize);
  if (!t343) menuHover = attachMenuHover(canvas);
  return {
    fps,
    frame(masks) {
      core.HEAPU8.set(masks, maskPointer);
      core._goal3_frame(maskPointer);
      if (t343 && bootFrames < T343_BOOT_FRAMES) bootFrames++;
    },
    hash: () => core._goal3_ram_hash() >>> 0,
    acceptsStateSize,
    snapshot() {
      if (!core._goal3_save_state(statePointer, stateSize)) throw new Error('checkpoint');
      const state = core.HEAPU8.subarray(statePointer, statePointer + stateSize);
      return t343 ? encodeState(state, bitmapBytes) : state.slice();
    },
    restore(bytes) {
      if (!(bytes instanceof Uint8Array) || !acceptsStateSize(bytes.length)) return false;
      const state = core.HEAPU8.subarray(statePointer, statePointer + stateSize);
      if (t343) {
        if (!decodeState(bytes, state, bitmapBytes)) return false;
        // T343 initializes emulator state during its power-on sequence. A fresh
        // instance needs that initialization before applying a checkpoint.
        if (bootFrames < T343_BOOT_FRAMES) {
          preparingRestore = true;
          try {
            core.HEAPU8.fill(0, maskPointer, maskPointer + PORTS);
            while (bootFrames < T343_BOOT_FRAMES) {
              core._goal3_frame(maskPointer);
              bootFrames++;
            }
          } finally {
            preparingRestore = false;
          }
        }
      } else {
        state.set(bytes);
      }
      return !!core._goal3_restore_state(statePointer, stateSize);
    },
    async toggleSound() {
      if (!audio) {
        audio = new AudioContext();
        output = audio.createGain();
        output.gain.value = 0;
        output.connect(audio.destination);
      }
      if (output.gain.value !== 0) {
        output.gain.value = 0;
        return false;
      }
      await audio.resume();
      output.gain.value = 1;
      return true;
    },
    dispose() {
      menuHover?.dispose();
      if (audio) void audio.close();
    }
  };
}

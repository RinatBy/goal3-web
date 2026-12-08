import createCore from './goal3-core.mjs';
import {attachMenuHover} from './menu-hover.mjs';

const ROM_SHA256 = '14051a7d4b3a4608263f267c7b306411582b227863205f1d79167bd3c6921628';
const PORTS = 12;
const MAX_STATE_SIZE = 1024 * 1024;

async function validateRom(bytes) {
  if (bytes.length !== 524304) throw new Error('rom');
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
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
  });
  if (!response.ok) throw new Error('rom-network');
  const bytes = await validateRom(new Uint8Array(await response.arrayBuffer()));
  await cache?.put(url.href, new Response(bytes)).catch(() => {});
  return bytes;
}

export async function loadGame(bytes, canvas) {
  const context = canvas.getContext('2d', {alpha: false});
  let image;
  let menuHover;
  let audio;
  let output;
  let audioTime = 0;
  let audioRate;
  const core = await createCore({
    print: () => {},
    onVideo(pixels, width, height, stride) {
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
      if (audio?.state !== 'running' || output.gain.value === 0 || samples.length === 0) return;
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
  menuHover = attachMenuHover(canvas);
  return {
    fps,
    frame(masks) {
      core.HEAPU8.set(masks, maskPointer);
      core._goal3_frame(maskPointer);
    },
    hash: () => core._goal3_ram_hash() >>> 0,
    stateSize,
    snapshot() {
      if (!core._goal3_save_state(statePointer, stateSize)) throw new Error('checkpoint');
      return core.HEAPU8.slice(statePointer, statePointer + stateSize);
    },
    restore(bytes) {
      if (!(bytes instanceof Uint8Array) || bytes.length !== stateSize) return false;
      core.HEAPU8.set(bytes, statePointer);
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

/* SPDX-License-Identifier: GPL-2.0-only */
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <emscripten.h>
#include "libretro.h"
/* CHR banks exposed by the pinned FCEUmm core. */
extern uint8_t *CHRptr[128];
extern uint32_t CHRsize[32];

enum {
    PORTS = 12,
    T343_ROM_SIZE = 10485776,
    MAX_CORE_STATE_SIZE = 1024 * 1024,
    MAX_T343_STATE_SIZE = 16 * 1024 * 1024
};
static uint8_t pads[PORTS];
static bool loaded;
static bool t343;
static uint8_t *state_layout;
static size_t state_size;
static uint8_t *original_chr;
static size_t chr_size;

static uint32_t read_le32(const uint8_t *data) {
    return (uint32_t)data[0] | ((uint32_t)data[1] << 8) |
        ((uint32_t)data[2] << 16) | ((uint32_t)data[3] << 24);
}

static bool valid_state(const uint8_t *data) {
    if (memcmp(data, state_layout, 16) != 0) return false;
    for (size_t chunk = 16; chunk < state_size;) {
        if (state_size - chunk < 5 || memcmp(data + chunk, state_layout + chunk, 5) != 0)
            return false;
        size_t end = chunk + 5 + read_le32(state_layout + chunk + 1);
        if (end > state_size) return false;
        for (size_t field = chunk + 5; field < end;) {
            if (end - field < 8 || memcmp(data + field, state_layout + field, 8) != 0)
                return false;
            size_t length = read_le32(state_layout + field + 4);
            if (length > end - field - 8) return false;
            field += 8 + length;
        }
        chunk = end;
    }
    return true;
}

EM_JS(void, deliver_video, (const void *data, unsigned width, unsigned height, size_t pitch), {
    if (Module.onVideo && data) {
        Module.onVideo(HEAPU16.subarray(data >> 1, (data + height * pitch) >> 1),
                       width, height, pitch >> 1);
    }
});

EM_JS(void, deliver_audio, (const int16_t *data, size_t frames), {
    if (Module.onAudio) Module.onAudio(HEAP16.subarray(data >> 1, (data >> 1) + frames * 2));
});

static bool environment(unsigned command, void *data) {
    if (command == RETRO_ENVIRONMENT_SET_PIXEL_FORMAT)
        return *(enum retro_pixel_format *)data == RETRO_PIXEL_FORMAT_RGB565;
    if (command == RETRO_ENVIRONMENT_GET_VARIABLE) {
        struct retro_variable *var = data;
        if (strcmp(var->key, "fceumm_exp") == 0) {
            var->value = "4player";
            return true;
        }
        if (t343 && strcmp(var->key, "fceumm_nospritelimit") == 0) {
            /* In the pinned fork, "disabled" sets the extended OAM limit to 256. */
            var->value = "disabled";
            return true;
        }
    }
    if (command == RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE) {
        *(bool *)data = false;
        return true;
    }
    return false;
}

static void poll(void) {}
static void sample(int16_t left, int16_t right) {
    const int16_t stereo[] = { left, right };
    deliver_audio(stereo, 1);
}
static size_t audio_batch(const int16_t *data, size_t frames) {
    deliver_audio(data, frames);
    return frames;
}

static int16_t input(unsigned port, unsigned device, unsigned index, unsigned id) {
    static const uint8_t masks[] = {32, 0, 128, 64, 1, 2, 4, 8, 16};
    if (port >= PORTS || device != RETRO_DEVICE_JOYPAD || index || id >= sizeof(masks))
        return 0;
    return (pads[port] & masks[id]) != 0;
}

EMSCRIPTEN_KEEPALIVE int goal3_load(const void *rom, size_t length) {
    if (loaded || length < 16 || memcmp(rom, "NES\x1a", 4) != 0) return 0;
    t343 = length == T343_ROM_SIZE;
    retro_set_environment(environment);
    retro_set_video_refresh(deliver_video);
    retro_set_audio_sample(sample);
    retro_set_audio_sample_batch(audio_batch);
    retro_set_input_poll(poll);
    retro_set_input_state(input);
    retro_init();
    const struct retro_game_info game = { "game.nesm", rom, length, NULL };
    if (!retro_load_game(&game)) return 0;
    for (unsigned port = 0; port < PORTS; port++)
        retro_set_controller_port_device(port, RETRO_DEVICE_SUBCLASS(RETRO_DEVICE_JOYPAD, 1));
    state_size = retro_serialize_size();
    chr_size = CHRsize[0];
    const size_t max_total = t343 ? MAX_T343_STATE_SIZE : MAX_CORE_STATE_SIZE;
    if (state_size < 16 || state_size > MAX_CORE_STATE_SIZE || chr_size > max_total - state_size) return 0;
    state_layout = malloc(state_size);
    original_chr = chr_size ? malloc(chr_size) : NULL;
    if (!state_layout || (chr_size && (!original_chr || !CHRptr[0])) ||
        !retro_serialize(state_layout, state_size)) {
        free(state_layout);
        free(original_chr);
        return 0;
    }
    if (chr_size) memcpy(original_chr, CHRptr[0], chr_size);
    loaded = true;
    return 1;
}

EMSCRIPTEN_KEEPALIVE void goal3_frame(const uint8_t *input_masks) {
    if (loaded) {
        memcpy(pads, input_masks, sizeof(pads));
        retro_run();
    }
}

EMSCRIPTEN_KEEPALIVE size_t goal3_state_size(void) {
    return loaded ? state_size + chr_size : 0;
}

EMSCRIPTEN_KEEPALIVE int goal3_save_state(uint8_t *data, size_t size) {
    if (!loaded || size != state_size + chr_size || !retro_serialize(data, state_size)) return 0;
    /* This fork can write to cartridge graphics banks. Save only changes to the cartridge. */
    for (size_t i = 0; i < chr_size; i++) data[state_size + i] = CHRptr[0][i] ^ original_chr[i];
    return 1;
}

EMSCRIPTEN_KEEPALIVE int goal3_restore_state(const uint8_t *data, size_t size) {
    if (!loaded || size != state_size + chr_size || !valid_state(data)) return 0;
    for (size_t i = 0; i < chr_size; i++) CHRptr[0][i] = data[state_size + i] ^ original_chr[i];
    return retro_unserialize(data, state_size);
}

EMSCRIPTEN_KEEPALIVE double goal3_fps(void) {
    struct retro_system_av_info info;
    retro_get_system_av_info(&info);
    return info.timing.fps;
}

EMSCRIPTEN_KEEPALIVE unsigned goal3_audio_rate(void) {
    struct retro_system_av_info info;
    retro_get_system_av_info(&info);
    return (unsigned)info.timing.sample_rate;
}

EMSCRIPTEN_KEEPALIVE uint32_t goal3_ram_hash(void) {
    const uint8_t *ram = retro_get_memory_data(RETRO_MEMORY_SYSTEM_RAM);
    const size_t size = retro_get_memory_size(RETRO_MEMORY_SYSTEM_RAM);
    uint32_t hash = 2166136261u;
    if (ram) for (size_t i = 0; i < size; i++) hash = (hash ^ ram[i]) * 16777619u;
    return hash;
}

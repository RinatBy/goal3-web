/* SPDX-License-Identifier: GPL-2.0-only */
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <emscripten.h>
#include "libretro.h"

enum { PORTS = 12 };
static uint8_t pads[PORTS];
static bool loaded;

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
    return loaded ? retro_serialize_size() : 0;
}

EMSCRIPTEN_KEEPALIVE int goal3_save_state(void *data, size_t size) {
    return loaded && retro_serialize(data, size);
}

EMSCRIPTEN_KEEPALIVE int goal3_restore_state(const uint8_t *data, size_t size) {
    if (!loaded || size < 16 || memcmp(data, "FCS\xff", 4) != 0) return 0;
    uint32_t payload = (uint32_t)data[4] | ((uint32_t)data[5] << 8) |
        ((uint32_t)data[6] << 16) | ((uint32_t)data[7] << 24);
    return payload == size - 16 && retro_unserialize(data, size);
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

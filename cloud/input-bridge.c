#define _WIN32_WINNT 0x0600
#include <windows.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include "keymap.h"

static HWND game_window;
static BOOL CALLBACK find_game(HWND window, LPARAM unused) {
    DWORD pid;
    char image[1024];
    DWORD length = sizeof(image);
    HANDLE process;
    (void)unused;
    if (!IsWindowVisible(window)) return TRUE;
    GetWindowThreadProcessId(window, &pid);
    process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!process) return TRUE;
    if (QueryFullProcessImageNameA(process, 0, image, &length)) {
        char *base = strrchr(image, '\\');
        if (base && _stricmp(base + 1, "mednafen.exe") == 0) game_window = window;
    }
    CloseHandle(process);
    return game_window ? FALSE : TRUE;
}

static int send_key(unsigned index, int down) {
    INPUT event;
    ZeroMemory(&event, sizeof(event));
    event.type = INPUT_KEYBOARD;
    event.ki.wScan = (WORD)MapVirtualKeyA(virtual_keys[index], MAPVK_VK_TO_VSC);
    event.ki.dwFlags = KEYEVENTF_SCANCODE | (extended_keys[index] ? KEYEVENTF_EXTENDEDKEY : 0)
                      | (down ? 0 : KEYEVENTF_KEYUP);
    return SendInput(1, &event, sizeof(event)) == 1;
}

int main(int argc, char **argv) {
    unsigned pressed[96] = {0};
    unsigned scans[96];
    unsigned i, j;
    DWORD geometry_stamp = 0;
    for (i = 0; i < 96; i++) {
        scans[i] = MapVirtualKeyA(virtual_keys[i], MAPVK_VK_TO_VSC) | (extended_keys[i] << 16);
        if (!(scans[i] & 0xffff)) return 2;
        for (j = 0; j < i; j++) if (scans[j] == scans[i]) return 3;
    }
    printf("INPUT=%u; unique scan codes=96\n", (unsigned)sizeof(INPUT));
    fflush(stdout);
    if (argc > 1 && strcmp(argv[1], "--validate") == 0) return sizeof(INPUT) == 28 ? 0 : 4;
    while (GetFileAttributesA("Z:\\tmp\\goal3-stop") == INVALID_FILE_ATTRIBUTES) {
        unsigned masks[12] = {0};
        FILETIME now;
        WIN32_FILE_ATTRIBUTE_DATA attributes;
        ULARGE_INTEGER clock_time, file_time;
        int fresh = 0;
        HANDLE state = CreateFileA("Z:\\tmp\\goal3-input.txt", GENERIC_READ,
                                  FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                  NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
        if (state != INVALID_HANDLE_VALUE) {
            char text[512] = {0};
            DWORD count = 0;
            ReadFile(state, text, sizeof(text) - 1, &count, NULL);
            CloseHandle(state);
            if (GetFileAttributesExA("Z:\\tmp\\goal3-input.txt", GetFileExInfoStandard, &attributes)) {
                GetSystemTimeAsFileTime(&now);
                clock_time.LowPart = now.dwLowDateTime; clock_time.HighPart = now.dwHighDateTime;
                file_time.LowPart = attributes.ftLastWriteTime.dwLowDateTime;
                file_time.HighPart = attributes.ftLastWriteTime.dwHighDateTime;
                fresh = clock_time.QuadPart >= file_time.QuadPart &&
                        clock_time.QuadPart - file_time.QuadPart < 7500000ULL;
            }
            if (fresh) {
                char *cursor = text;
                for (i = 0; i < 12; i++) masks[i] = (unsigned)strtoul(cursor, &cursor, 10) & 255;
            }
        }
        if (!game_window || !IsWindow(game_window)) {
            game_window = NULL;
            EnumWindows(find_game, 0);
        }
        if (game_window) SetForegroundWindow(game_window);
        fresh = fresh && game_window && GetForegroundWindow() == game_window;
        for (i = 0; i < 96; i++) {
            unsigned down = fresh && ((masks[i / 8] >> (i % 8)) & 1);
            if (pressed[i] != down && send_key(i, (int)down)) pressed[i] = down;
        }
        if (game_window && GetTickCount() - geometry_stamp > 250) {
            RECT rect;
            POINT origin = {0, 0};
            FILE *file;
            GetClientRect(game_window, &rect); ClientToScreen(game_window, &origin);
            file = fopen("Z:\\tmp\\goal3-window.txt", "w");
            if (file) {
                fprintf(file, "%ld %ld %ld %ld\n", origin.x, origin.y, rect.right, rect.bottom);
                fclose(file);
            }
            geometry_stamp = GetTickCount();
        }
        Sleep(8);
    }
    for (i = 0; i < 96; i++) if (pressed[i]) send_key(i, 0);
    return 0;
}

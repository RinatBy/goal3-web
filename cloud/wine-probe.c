/* Synthetic Win32 window. Contains no game or emulator code. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <string.h>
static int key_down_seen, key_up_seen, sent;
static DWORD started;

static LRESULT CALLBACK window_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
    if (message == WM_PAINT) {
        PAINTSTRUCT paint;
        HDC dc = BeginPaint(window, &paint);
        RECT rect = {0, 0, 400, 240};
        HBRUSH brush = CreateSolidBrush(RGB(32, 180, 90));
        FillRect(dc, &rect, brush);
        DeleteObject(brush);
        SetTextColor(dc, RGB(255,255,255));
        SetBkMode(dc, TRANSPARENT);
        TextOutA(dc, 24, 80, "GOAL3 CLOUD PROBE", 17);
        EndPaint(window, &paint);
        return 0;
    }
    if (message == WM_KEYDOWN && wparam == 'A') key_down_seen = 1;
    if (message == WM_KEYUP && wparam == 'A') key_up_seen = 1;
    if (message == WM_TIMER) {
        DWORD elapsed = GetTickCount() - started;
        if (!sent && elapsed > 500) {
            INPUT input[2];
            memset(input, 0, sizeof(input));
            input[0].type = input[1].type = INPUT_KEYBOARD;
            input[0].ki.wScan = input[1].ki.wScan = (WORD)MapVirtualKeyA('A', MAPVK_VK_TO_VSC);
            input[0].ki.dwFlags = KEYEVENTF_SCANCODE;
            input[1].ki.dwFlags = KEYEVENTF_SCANCODE | KEYEVENTF_KEYUP;
            SetForegroundWindow(window);
            sent = (int)SendInput(2, input, sizeof(INPUT));
        }
        if (elapsed > 5000) {
            FILE *file = fopen("probe-result.json", "wb");
            if (file) {
                fprintf(file, "{\"win32\":true,\"inputSize\":%u,\"sent\":%d,\"down\":%d,\"up\":%d}\n",
                    (unsigned)sizeof(INPUT), sent, key_down_seen, key_up_seen);
                fclose(file);
            }
            PostQuitMessage((sent == 2 && key_down_seen && key_up_seen) ? 0 : 1);
        }
        return 0;
    }
    if (message == WM_DESTROY) { PostQuitMessage(1); return 0; }
    return DefWindowProcA(window, message, wparam, lparam);
}

int main(void) {
    WNDCLASSA wc;
    MSG msg;
    memset(&wc, 0, sizeof(wc));
    wc.lpfnWndProc = window_proc;
    wc.hInstance = GetModuleHandleA(NULL);
    wc.lpszClassName = "Goal3CloudProbe";
    if (!RegisterClassA(&wc)) return 2;
    HWND window = CreateWindowA(wc.lpszClassName, "Goal3 Cloud Probe",
        WS_OVERLAPPEDWINDOW | WS_VISIBLE, 0, 0, 420, 280, NULL, NULL, wc.hInstance, NULL);
    if (!window) return 3;
    started = GetTickCount();
    SetTimer(window, 1, 50, NULL);
    while (GetMessageA(&msg, NULL, 0, 0) > 0) { TranslateMessage(&msg); DispatchMessageA(&msg); }
    return (int)msg.wParam;
}

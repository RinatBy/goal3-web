"""Isolated compatibility probe; never starts a public listener."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import time

ROM_NAME = "goal_3_test_002f3.nesm"
ROM_SHA256 = "14051a7d4b3a4608263f267c7b306411582b227863205f1d79167bd3c6921628"
EXE_SHA256 = "85c34813c1302eed4f16c1d978420bef9d8acb7a3d42414b9fee9c8ed95e8abd"

def run(args, **kwargs):
    return subprocess.run(args, check=True, timeout=60, **kwargs)

def wait_display(process):
    for _ in range(100):
        if process.poll() is not None:
            raise RuntimeError("Virtual display exited")
        if subprocess.run(["xdpyinfo"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
            return
        time.sleep(0.1)
    raise RuntimeError("Virtual display did not start")

def capture(output):
    run(["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "x11grab",
         "-video_size", "800x600", "-i", ":99", "-frames:v", "1",
         "-threads", "1", "-y", str(output)])

def prepare_runtime(source, runtime):
    rom = source / ROM_NAME
    if hashlib.sha256(rom.read_bytes()).hexdigest() != ROM_SHA256:
        raise RuntimeError("The supplied ROM does not match the reviewed file")
    if hashlib.sha256((source / "mednafen.exe").read_bytes()).hexdigest() != EXE_SHA256:
        raise RuntimeError("The supplied emulator does not match the reviewed H7 build")
    for item in source.iterdir():
        if item.is_file() and item.suffix.lower() in {".dll", ".exe", ".cfg", ".nesm", ".pal"}:
            shutil.copyfile(item, runtime / item.name)
        elif item.is_dir() and item.name in {"palettes", "pgconfig"}:
            shutil.copytree(item, runtime / item.name, dirs_exist_ok=True)
    config = runtime / "mednafen-09x.cfg"
    text = config.read_text(encoding="utf-8-sig")
    lines = []
    for line in text.splitlines():
        # No emulator hotkeys in the server copy. Never edit user originals.
        if line.startswith("command."):
            line = line.split()[0] + " "
        lines.append(line)
    config.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return runtime / "mednafen.exe"

def probe(output, source=None):
    output.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    env["DISPLAY"] = ":99"
    Path(env["WINEPREFIX"]).mkdir(mode=0o700, parents=True, exist_ok=True)
    xvfb_log = (output / "xvfb.log").open("wb")
    display = subprocess.Popen(["Xvfb", ":99", "-screen", "0", "800x600x24", "-nolisten", "tcp"],
                               stdout=xvfb_log, stderr=subprocess.STDOUT, env=env)
    game = None
    game_log = None
    try:
        wait_display(display)
        with (output / "wineboot.log").open("wb") as boot_log:
            try:
                run(["wineboot", "-u"], env=env, stdout=boot_log, stderr=subprocess.STDOUT)
            except subprocess.CalledProcessError:
                print((output / "wineboot.log").read_text(errors="replace")[-12000:], flush=True)
                raise
        # Exclude first-run configuration dialogs from the capture.
        run(["wineserver", "-w"], env=env)
        runtime = Path("/tmp/goal3-runtime")
        runtime.mkdir(exist_ok=True)
        if source is None:
            command = ["wine", "/opt/goal3/wine-probe.exe"]
        else:
            executable = prepare_runtime(source, runtime)
            command = ["wine", str(executable), "-video.fs", "0", "-video.driver", "sdl",
                       "-sound", "0", "-nes.xscale", "2", "-nes.yscale", "2", ROM_NAME]
        game_log = (output / "wine.log").open("wb")
        game = subprocess.Popen(command, cwd=runtime, env=env, stdout=game_log,
                                stderr=subprocess.STDOUT, start_new_session=True)
        time.sleep(2)
        if game.poll() is not None:
            raise RuntimeError("Windows program exited before capture; inspect wine.log")
        capture(output / "screen.png")
        if source is None:
            if game.wait(timeout=15) != 0:
                raise RuntimeError("Win32 input probe failed")
            result = json.loads((runtime / "probe-result.json").read_text())
            if not (result.get("win32") and result.get("down") and result.get("up") and result.get("sent") == 2):
                raise RuntimeError("Win32 input probe did not receive both transitions")
            pixel = run(["ffmpeg", "-nostdin", "-loglevel", "error", "-i", str(output / "screen.png"),
                         "-vf", "crop=1:1:200:150", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                        stdout=subprocess.PIPE).stdout
            if pixel != bytes([32, 180, 90]):
                raise RuntimeError("Captured pixel does not match the test window")
            result["capturedWindowVerified"] = True
            result["scope"] = "synthetic-window"
        else:
            time.sleep(8)
            if game.poll() is not None:
                raise RuntimeError("Mednafen did not remain running")
            capture(output / "screen.png")
            log_file = runtime / "stdout.txt"
            log = log_file.read_text(errors="replace") if log_file.exists() else ""
            (output / "mednafen-stdout.txt").write_text(log)
            if "Initializing video" not in log or "0.9.48.0.H7" not in log:
                raise RuntimeError("Expected H7 video initialization was not logged")
            result = {"scope": "supplied-H7-video-only", "romVerified": True, "running": True}
        result["screenshotBytes"] = (output / "screen.png").stat().st_size
        if result["screenshotBytes"] < 1000:
            raise RuntimeError("Capture appears empty")
        (output / "result.json").write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps(result))
    finally:
        if game is not None and game.poll() is None:
            os.killpg(game.pid, signal.SIGTERM)
            try:
                game.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(game.pid, signal.SIGKILL)
                game.wait()
        subprocess.run(["wineserver", "-k"], env=env, timeout=10, check=False)
        display.terminate()
        try:
            display.wait(timeout=5)
        except subprocess.TimeoutExpired:
            display.kill()
            display.wait()
        if game_log:
            game_log.close()
        xvfb_log.close()

if __name__ == "__main__":
    assets = Path("/assets")
    probe(Path("/output"), assets if (assets / "mednafen.exe").exists() else None)

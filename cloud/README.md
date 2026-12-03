# VDS browser-host migration

Work in progress on the cloud-host branch. The published frontend and current relay are not changed by this branch.

The supplied H7 executable is 32-bit Windows, and its configuration exposes NES ports 1–12. A standard Linux Mednafen package is not a verified replacement. The first gate is running the supplied binary in an isolated Wine/Xvfb worker on the VDS. No desktop on a player's PC is captured.

## Compatibility probe

Build from this directory only, so the Docker context contains no ROM or private runtime:

    docker build -t goal3-cloud-probe ./cloud

The image uses Wine 11 new WoW64 mode and runs as uid 10001. The old pure 32-bit Unix Wine loader fails with the socketcall restriction in current Docker; the default seccomp profile is retained. Wine's WoW64 architecture avoids requiring a pure i386 Unix process for the application. This is a compatibility probe, not proof of H7 support.

References: https://list.winehq.org/hyperkitty/list/wine-releases@list.winehq.org/message/UL6L2GJ55VYUJ5KUMBZ3TZSXRFJ52QG6/ ; https://docs.docker.com/engine/release-notes/29/

The image runs as uid 10001. It opens no listener. Start without assets for a synthetic Win32 window, native SendInput and screenshot test. A bind-mounted output directory must be writable by uid 10001:

    docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 256 --memory 2g --cpus 2 --tmpfs /tmp:rw,exec,nosuid,nodev,size=1536m --mount type=bind,src=/absolute/output,dst=/output goal3-cloud-probe

For the real H7 test, add a read-only mount of the original supplied folder at /assets. Never commit or publish that folder. The probe verifies the reviewed ROM SHA-256, copies files to temporary storage, removes hotkeys only in the temporary copy, disables fullscreen, and captures the virtual screen. Audio is deliberately disabled in this first compatibility probe.

Run python3 cloud/preflight.py on the VDS before installing or starting anything. It only reports architecture, CPU count, available memory, free disk and Docker availability. Resource suitability requires measurements under load, not CPU count alone.

## Remaining gates

1. Read-only VDS preflight; build the compatibility image.
2. Run the exact private H7 files under Wine and inspect the captured game screen. The synthetic CI probe does not establish emulator compatibility.
3. Add a private audio sink, captured video/audio, and independent browser inputs for all 12 ports. Ensure disconnects release all keys.
4. Integrate room creation so all players join as browser clients; no local host reservation.
5. Test two actual browsers, then six players. Benchmark CPU, memory, bandwidth and latency before twelve.
6. Switch the public UI only after the actual game, audio and input checks pass.

Do not expose VNC, X11, Wine, a host desktop or Docker to the internet. TLS nginx remains the public entry point. A service/container should be stopped when the room closes, with a resource limit and a single-room initial capacity.

## Current blocker

The assistant's built-in browser/native pipe and local execution backend are unavailable. The Timeweb console cannot currently be operated. This branch is preparation, not a completed VDS deployment.

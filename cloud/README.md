# VDS browser-host migration

Work in progress on the cloud-host branch. The published frontend and current relay are not changed by this branch.

The supplied H7 executable is 32-bit Windows, and its configuration exposes NES ports 1-12. A standard Linux Mednafen package is not a verified replacement. The first gate is running the supplied binary in an isolated Wine/Xvfb worker on the VDS. No desktop on a player's PC is captured.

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

## VDS checkpoint, 2026-12-04

Browser console access is restored. The exact private H7 executable and ROM have been transferred to /opt/goal3-cloud/assets and verified against the local hashes. They are not included in this repository. Wine 11, a synthetic Win32 window, native SendInput and capture passed on the actual VDS with the default container security profile, network disabled and a 640 MiB memory cap. The real H7 video-only probe then passed, with a visually inspected game frame. H7 requires video.driver=sdl; softfb is a newer Mednafen option and is rejected by this build.

The VDS has one CPU and 2 GiB RAM. Its Wine prefix uses a private disk-backed directory, not the 1536 MiB tmpfs used in CI. The build used a separate resource-limited builder, which was stopped after building. Existing game services remained running.

The experimental worker is built with Dockerfile.worker after building goal3-cloud-probe. It uses one shared MPEG1/MP2 encoder and WebSocket fan-out, with independent input masks for twelve browser seats. The supplied Windows program remains in a container with --network none. aiohttp exposes only a Unix socket to nginx; Wine, X11, PulseAudio and Docker have no public listeners. The native bridge validates 96 unique Win32 (virtual key, extended flag) pairs and releases stale inputs. Virtual-key events are necessary because Wine's X11 keyboard map has no scan codes for several otherwise valid keys. F13-F15 are replaced with LCtrl, RCtrl and Escape in the private mapping. A room stops its game after 30 seconds without players; a create request first closes an empty old room.

For the resource-limited VDS, the worker renders at native scale and explicitly encodes25fps with independent I-frames, instead of a predictive stream. The latter showed decoding errors during the actual browser test. The test records must remain private and must not enter the repository. CPU quota is0.8 with low CPU shares128, memory cap640MiB. A measured0.65CPU quota throttled all20 scheduling periods in a2-second sample and caused audible slowdown. Do not remove resource limits or raise these blindly on this shared game server.

The unit supports readonly source/native bind mounts for incremental testing. Build the bridge artifact before starting this unit (the image build still includes the same executable):

    docker buildx build --builder goal3-build -f /opt/goal3-cloud/Worker.Dockerfile --target bridge-artifact --output type=local,dest=/opt/goal3-cloud/native /opt/goal3-cloud/cloud

Native artifacts, ROM and Wine prefix are private VDS files. Only source text belongs in cloud-host. No public frontend promotion is implied by a branch commit.

goal3-cloud.service and nginx-cloud.conf describe the VDS deployment. The /cloud/ preview must pass actual video, audio and input checks before replacing the published local-host UI. Six and twelve human players and latency under real network conditions remain unverified.

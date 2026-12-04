# Goal 3 Online

All players use https://goal3.uplay2.ru in a browser. GitHub Pages serves the browser client and the WebAssembly build of FCEUmm Mod. Each browser runs the game and renders its own video and audio. The VDS hosts the room code and WebRTC signaling service at wss://goal3-api.uplay2.ru/p2p/ws.

## Playing

Create a room and share its code or invitation. Each browser automatically loads the ROM from the VDS after joining and checks the expected SHA-256. It reuses the verified file from Cache Storage until the version changes or the browser clears it. When everyone is ready, the host clicks Start match. Select multiplayer mode in the game. Use arrows, Z/X, Enter and Shift, or a gamepad. Enable sound in each browser.

The VDS ROM is configured with GOAL3_ROM. On joining, the signaling service sends a download ticket valid while that connection is open. The ROM stays out of GitHub Pages and the Git repository.

The host browser orders twelve player masks by frame and sends them via WebRTC data channels. Other browsers emulate those frames in order and compare a periodic RAM checksum. The current transport requires a direct WebRTC connection. Keep the host tab active during play. Twelve room seats and cartridge ports are checked automatically, while real six- and twelve-player matches need separate validation.

## Publishing

The Pages workflow compiles the pinned GPLv2 core, checks twelve cartridge ports on an original synthetic ROM, and builds only the browser assets and corresponding emulator source into _site. It checks the public signaling endpoint before publishing and verifies the WebAssembly and page after publishing.

- p2p/web/: room UI, WebRTC connections, frame synchronization and local rendering.
- p2p/core/: FCEUmm Mod build, libretro bridge and cartridge probe.
- p2p/signal.cjs: code assignment, room membership and WebRTC signaling.
- p2p/goal3-signal.service and p2p/nginx-signal.conf: VDS service and HTTPS/WSS route.

## Earlier local-host prototype

The earlier streaming prototype remains in cloud/. The original Windows prototype remains in public/, windows/, host-agent.js and START_LOCAL.bat.

The original 0948h7_7 directory and ROM stay private. windows/prepare.ps1 creates an ignored runtime and verifies the ROM hash. Never commit the ROM, emulator executable, DLLs, Wine prefix or recorded game streams.

## Checks

npm run check and npm test validate the retained relay prototype, including slot allocation, room isolation, stale input, disconnect release and temporary state-file locks. They do not establish twelve-player cloud gameplay.

node p2p/check-signal.cjs checks twelve room seats and the signaling boundary. node p2p/core/check.mjs checks the compiled emulator. The browser-netplay workflow also runs two Chromium sessions with a synthetic cartridge and checks that the match continues after the signaling service shuts down.

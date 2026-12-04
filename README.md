# Goal 3 Online

All players use https://goal3.uplay2.ru in a browser. GitHub Pages serves the frontend; the private Mednafen H7 runtime runs on the VDS. No local launcher or window sharing is required. The browser connects directly to https://goal3-api.uplay2.ru/cloud/ over WSS, without the temporary preview tunnel.

## Playing

Enter your name, create a room and send its invitation to friends. Keyboard controls are arrows, Z/X, Enter and Shift; touch buttons and gamepads are also supported. Enable sound with the sound button. Multiplayer mode still needs to be selected inside the supplied game's menus.

The deployment remains experimental. Video latency and smoothness need further work; six and twelve human players have not been verified. See cloud/README.md for the isolated VDS worker and resource limits. Private game assets are never published to GitHub or Pages.

## Publishing

The Pages workflow builds only cloud/web into _site using scripts/build-cloud-page.cjs. It checks direct VDS health and the browser-origin WebSocket before deployment, then checks the published page. These checks do not create a game room or send game inputs.

- cloud/web/: browser frontend and vendored MIT JSMpeg decoder.
- cloud/worker.py: one shared server game and twelve browser seats.
- cloud/goal3-cloud.service: isolated Docker worker with a private Unix socket.
- cloud/nginx-cloud.conf: HTTPS/WSS routing under /cloud/.
- scripts/verify-cloud-public.cjs: direct API and published frontend smoke checks.

## Earlier local-host prototype

The original Windows prototype is retained separately in public/, windows/, host-agent.js and START_LOCAL.bat. Those public/ files are no longer the Pages deployment source. The old relay server.js remains independent of the cloud game worker.

The original 0948h7_7 directory and ROM stay private. windows/prepare.ps1 creates an ignored runtime and verifies the ROM hash. Never commit the ROM, emulator executable, DLLs, Wine prefix or recorded game streams.

## Checks

npm run check and npm test validate the retained relay prototype, including slot allocation, room isolation, stale input, disconnect release and temporary state-file locks. They do not establish twelve-player cloud gameplay.

node --check cloud/web/client.js checks frontend syntax. node scripts/build-cloud-page.cjs builds the public artifact. node scripts/verify-cloud-public.cjs --api-only checks the existing VDS without creating a room or sending buttons. Omit --api-only to check the published Pages frontend as well.

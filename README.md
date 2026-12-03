# Goal 3 Online

Browser guests connect to a Windows host running the supplied Mednafen H7 build. The public relay transports room messages, WebRTC signaling and game buttons. It does not run or distribute the game.

## First match

1. On the host computer, open `START_LOCAL.bat`.
2. On the local page, expand **Я ведущий** and create a room.
3. Choose **Показать окно игры** and share the Mednafen window. Enable audio sharing if the browser offers it.
4. Send the invitation to the other players. They open it in a browser and choose an available place.
5. In Mednafen select the required multiplayer mode. On the host page choose **Разрешить управление**, then return focus to Mednafen.
6. To allow another player to join, use **Пауза управления / открыть вход**. Closing Mednafen stops the local helpers.

The host uses the original port 1 gamepad mapping. Alt+Shift+1 configures that gamepad; Escape closes the private emulator copy. Remote input is restricted to that emulator process while its window has focus. Windows may block input if the emulator runs as administrator and the bridge does not; run both normally.

## Files and hosting

- The original `0948h7_7` directory remains next to `app` on the host computer. `windows/prepare.ps1` copies it to an ignored private runtime and verifies the ROM SHA-256. No ROM or emulator executable is published.
- `server.js` runs on Linux at `127.0.0.1:8091`, behind nginx HTTPS/WSS.
- `host-agent.js` runs only on `127.0.0.1:8088` on the Windows host, with an outgoing WSS connection to the public relay. There is no inbound Windows router port to open.
- `public/` is the GitHub Pages frontend; `public/config.js` holds the public API and invitation origins.
- Dependencies: Node.js 20+ and the pinned `ws` package. `npm ci --ignore-scripts --omit=optional` installs the relay dependency.

## Validation and limits

`npm test` exercises room allocation for 11 guests, isolated input, disconnect and stale-input release, origin rejection and delivery into the local host state file. `npm run check` checks JavaScript syntax. `windows/bridge.ps1 -ValidateOnly` checks the native Windows INPUT structure without sending keys.

There are 12 room places and 88 unique key bindings for ports 2–12. This is not a claim that a 12-person match has passed an end-to-end gameplay test. Start with two players, then test six and twelve. The supplied ROM must be configured for the corresponding players in its own menus.

Video/audio and native Mednafen input require a real host/guest test. Each guest receives a separate WebRTC video stream from the host, so host upload bandwidth grows with the player count. TURN is optional configuration and currently not assumed: some NAT/mobile networks need a TURN relay. Audio capture support varies by browser and selected capture source.

The relay is a test service: rooms disappear on restart. The 12-character invitation is a room access capability; share it with the intended players.

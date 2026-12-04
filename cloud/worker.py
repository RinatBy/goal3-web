"""One isolated game, twelve browser seats, one shared MPEG-TS encoder."""
import asyncio
import contextlib
import json
import os
from pathlib import Path
import secrets
import signal
import string
import time

from aiohttp import web, WSMsgType
from probe import prepare_runtime

ROOT = Path('/opt/goal3')
TMP = Path('/tmp')
BUTTONS = ('up', 'down', 'left', 'right', 'a', 'b', 'start', 'select')
KEYMAP = json.loads((ROOT / 'keymap.json').read_text())
ORIGINS = {'https://goal3.uplay2.ru', 'https://goal3-api.uplay2.ru'}


def valid_origin(request):
    origin = request.headers.get('Origin', '')
    return origin in ORIGINS or origin == 'https://' + request.host or (
        request.host.startswith(('127.0.0.1:', 'localhost:')) and origin == 'http://' + request.host)


class Room:
    def __init__(self, owner):
        self.owner = owner
        self.code = ''.join(secrets.choice('ABCDEFGHJKLMNPQRSTUVWXYZ23456789') for _ in range(8))
        self.players = {}
        self.media = {}
        self.processes = []
        self.tasks = []
        self.files = []
        self.state = 'preparing'
        self.last_occupied = time.monotonic()
        self.stream_bytes = 0
        self.closed = False
        self.launch_task = None

    async def spawn(self, args, label, pipe=False, cwd=None):
        log = (TMP / ('goal3-' + label + '.log')).open('wb')
        self.files.append(log)
        process = await asyncio.create_subprocess_exec(
            *map(str, args), stdout=asyncio.subprocess.PIPE if pipe else log,
            stderr=log, start_new_session=True, cwd=cwd)
        self.processes.append(process)
        return process

    async def command(self, *args):
        process = await asyncio.create_subprocess_exec(*args, stdout=asyncio.subprocess.PIPE,
                                                     stderr=asyncio.subprocess.STDOUT)
        try:
            output, _ = await asyncio.wait_for(process.communicate(), 60)
        except BaseException:
            with contextlib.suppress(ProcessLookupError):
                process.kill()
            await process.wait()
            raise
        if process.returncode:
            raise RuntimeError('Initialization command failed: ' + args[0] + ': ' +
                               output.decode(errors='replace')[-2000:])

    async def launch(self):
        try:
            for name in ('goal3-xdg', 'goal3-pulse', 'cache', 'config'):
                (TMP / name).mkdir(mode=0o700, exist_ok=True)
            for name in ('goal3-stop', 'goal3-window.txt'):
                (TMP / name).unlink(missing_ok=True)
            await self.spawn(['Xvfb', ':99', '-screen', '0', '1280x720x24', '-nolisten', 'tcp'], 'display')
            for _ in range(100):
                if (TMP / '.X11-unix/X99').exists():
                    break
                await asyncio.sleep(.1)
            else:
                raise RuntimeError('Virtual display did not start')
            await self.spawn(['pulseaudio', '-n', '--daemonize=no', '--exit-idle-time=-1',
                              '--use-pid-file=no', '--disable-shm=yes', '--log-target=stderr',
                              '--load=module-native-protocol-unix socket=/tmp/goal3-pulse/native auth-anonymous=1',
                              '--load=module-null-sink sink_name=goal3 rate=44100 channels=2'], 'pulse')
            for _ in range(100):
                if (TMP / 'goal3-pulse/native').exists():
                    break
                await asyncio.sleep(.1)
            else:
                raise RuntimeError('Private audio sink did not start')
            await self.command('wineboot', '-u')
            await self.command('wineserver', '-w')
            await self.command('wine', str(ROOT / 'input-bridge.exe'), '--validate')
            runtime = TMP / 'goal3-runtime'
            runtime.mkdir(exist_ok=True)
            executable = prepare_runtime(Path('/assets'), runtime)
            override = []
            for slot, buttons in KEYMAP.items():
                override.append(f'nes.input.port{slot} gamepad')
                for button, key in buttons.items():
                    override.append(f'nes.input.port{slot}.gamepad.{button} keyboard {key["sdl"]}')
            (runtime / 'pgconfig').mkdir(exist_ok=True)
            (runtime / 'pgconfig/goal_3_test_002f3.nes.cfg').write_text('\n'.join(override) + '\n')
            # Mednafen uses the executable directory as its private base directory.
            await self.spawn(['wine', executable, '-video.fs', '0', '-video.driver', 'sdl',
                              '-sound', '1', '-sound.rate', '44100', '-nes.xscale', '1',
                              '-nes.yscale', '1', 'goal_3_test_002f3.nesm'], 'game', cwd=runtime)
            await self.spawn(['wine', ROOT / 'input-bridge.exe'], 'bridge')
            geometry = None
            for _ in range(200):
                try:
                    values = list(map(int, (TMP / 'goal3-window.txt').read_text().split()))
                    x, y, width, height = values
                    if 0 <= x and 0 <= y and 32 <= width <= 1280 and 32 <= height <= 720:
                        geometry = values
                        break
                except (OSError, ValueError):
                    pass
                await asyncio.sleep(.1)
            if geometry is None:
                raise RuntimeError('Game window did not appear')
            x, y, width, height = geometry
            encoder = await self.spawn([
                'ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'warning',
                '-thread_queue_size', '32', '-f', 'x11grab', '-framerate', '25',
                '-video_size', f'{width}x{height}', '-draw_mouse', '0', '-i', f':99.0+{x},{y}',
                '-thread_queue_size', '32', '-f', 'pulse', '-fragment_size', '4096', '-i', 'goal3.monitor',
                '-map', '0:v:0', '-map', '1:a:0', '-vf', 'scale=512:224:flags=neighbor',
                '-c:v', 'mpeg1video', '-r', '25', '-fps_mode', 'cfr', '-pix_fmt', 'yuv420p',
                '-b:v', '1200k', '-g', '1', '-bf', '0', '-threads', '1',
                '-c:a', 'mp2', '-b:a', '128k', '-ar', '44100', '-ac', '2',
                '-f', 'mpegts', '-muxdelay', '.001', '-flush_packets', '1', 'pipe:1'], 'encoder', pipe=True)
            self.tasks.append(asyncio.create_task(self.pump(encoder)))
            self.state = 'playing'
            await self.broadcast()
        except asyncio.CancelledError:
            raise
        except Exception as error:
            print('Game initialization:', repr(error), flush=True)
            await self.stop('Could not start the game. Please try again.')

    async def pump(self, encoder):
        while not self.closed:
            data = await encoder.stdout.read(188 * 32)
            if not data:
                asyncio.create_task(self.stop('Video encoder stopped.'))
                return
            self.stream_bytes += len(data)
            for ws, queue in list(self.media.values()):
                try:
                    queue.put_nowait(data)
                except asyncio.QueueFull:
                    asyncio.create_task(ws.close(code=1013, message=b'Stream connection too slow'))

    async def broadcast(self):
        data = {'type': 'room', 'code': self.code, 'state': self.state,
                'players': [{'slot': s, 'name': p['name']} for s, p in self.players.items()]}
        for player in list(self.players.values()):
            if not player['ws'].closed:
                await player['ws'].send_json(data)

    async def stop(self, reason='Room closed.'):
        if self.closed:
            return
        self.closed = True
        (TMP / 'goal3-stop').touch()
        (TMP / 'goal3-input.txt').write_text('0 ' * 12)
        for task in self.tasks:
            if task is not asyncio.current_task():
                task.cancel()
        if self.launch_task and self.launch_task is not asyncio.current_task():
            self.launch_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self.launch_task
        for ws, _ in list(self.media.values()):
            await ws.close()
        for player in list(self.players.values()):
            with contextlib.suppress(ConnectionError):
                await player['ws'].send_json({'type': 'closed', 'message': reason})
                await player['ws'].close()
        await asyncio.sleep(.1)
        for process in reversed(self.processes):
            if process.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGTERM)
        for process in reversed(self.processes):
            try:
                await asyncio.wait_for(process.wait(), 3)
            except asyncio.TimeoutError:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGKILL)
                await process.wait()
        process = await asyncio.create_subprocess_exec('wineserver', '-k')
        await process.wait()
        for file in self.files:
            file.close()
        if self.owner.room is self:
            self.owner.room = None
        print('Room stopped', flush=True)


class Worker:
    def __init__(self):
        self.room = None
        self.last_create = 0

    async def control(self, request):
        if not valid_origin(request):
            raise web.HTTPForbidden()
        ws = web.WebSocketResponse(heartbeat=10, max_msg_size=512)
        await ws.prepare(request)
        room, slot = None, None
        try:
            message = await asyncio.wait_for(ws.receive_json(), 10)
            if not isinstance(message, dict):
                raise ValueError('Expected join message')
            create = message.get('type') == 'create'
            if create:
                if self.room and not self.room.players:
                    await self.room.stop()
                if self.room or time.monotonic() - self.last_create < 10:
                    raise ValueError('The server is busy. Join the existing room or try again shortly.')
                self.last_create = time.monotonic()
                self.room = Room(self)
            room = self.room
            if not room or room.closed or (not create and message.get('code', '').upper() != room.code):
                raise ValueError('Room not found')
            requested = message.get('slot', 0)
            if type(requested) is not int or requested < 0 or requested > 12:
                raise ValueError('Invalid seat')
            slot = requested or next((s for s in range(1, 13) if s not in room.players), None)
            if slot is None or slot in room.players:
                raise ValueError('This seat is occupied')
            name = str(message.get('name', 'Player')).strip()[:24] or 'Player'
            player = {'ws': ws, 'name': name, 'token': secrets.token_urlsafe(24),
                      'mask': 0, 'last': 0, 'rate_stamp': 0, 'rate': 0}
            room.players[slot] = player
            room.last_occupied = time.monotonic()
            await ws.send_json({'type': 'joined', 'slot': slot, 'code': room.code, 'token': player['token']})
            await room.broadcast()
            if create:
                room.launch_task = asyncio.create_task(room.launch())
            async for event in ws:
                if event.type != WSMsgType.TEXT:
                    continue
                now = time.monotonic()
                if now - player['rate_stamp'] >= 1:
                    player['rate_stamp'], player['rate'] = now, 0
                player['rate'] += 1
                if player['rate'] > 120:
                    raise ValueError('Input rate exceeded')
                value = json.loads(event.data)
                if not isinstance(value, dict):
                    raise ValueError('Invalid input')
                if value.get('type') == 'input':
                    mask = value.get('mask')
                    if type(mask) is not int or not 0 <= mask <= 255:
                        raise ValueError('Invalid buttons')
                    player['mask'], player['last'] = mask, now
        except (ValueError, KeyError, TypeError, asyncio.TimeoutError) as error:
            if not ws.closed:
                await ws.send_json({'type': 'error', 'message': str(error)})
        finally:
            if room and slot in room.players and room.players[slot]['ws'] is ws:
                player = room.players.pop(slot)
                media = room.media.pop(player['token'], None)
                if media:
                    await media[0].close()
                room.last_occupied = time.monotonic()
                if not room.closed:
                    await room.broadcast()
            await ws.close()
        return ws

    async def stream(self, request):
        if not valid_origin(request):
            raise web.HTTPForbidden()
        room = self.room
        token = request.query.get('token')
        if not room or not any(p['token'] == token for p in room.players.values()):
            raise web.HTTPForbidden()
        if token in room.media:
            await room.media[token][0].close()
        ws = web.WebSocketResponse(heartbeat=10, max_msg_size=32)
        await ws.prepare(request)
        queue = asyncio.Queue(maxsize=8)
        room.media[token] = (ws, queue)
        async def send():
            while not ws.closed:
                data = await queue.get()
                await asyncio.wait_for(ws.send_bytes(data), .75)
        sender = asyncio.create_task(send())
        try:
            async for _ in ws:
                pass
        finally:
            sender.cancel()
            with contextlib.suppress(asyncio.CancelledError, asyncio.TimeoutError, ConnectionError):
                await sender
            if room.media.get(token, (None,))[0] is ws:
                room.media.pop(token, None)
        return ws

    async def maintenance(self):
        while True:
            room = self.room
            if room and not room.closed:
                now = time.monotonic()
                masks = [room.players[s]['mask'] if s in room.players and
                         now - room.players[s]['last'] < .75 else 0 for s in range(1, 13)]
                temporary = TMP / 'goal3-input.next'
                temporary.write_text(' '.join(map(str, masks)))
                temporary.replace(TMP / 'goal3-input.txt')
                if not room.players and now - room.last_occupied > 30:
                    await room.stop()
                elif room.state == 'playing' and any(p.returncode is not None for p in room.processes):
                    await room.stop('Game process stopped.')
            await asyncio.sleep(.016)


worker = Worker()

async def health(request):
    room = worker.room
    return web.json_response({'ok': True, 'maxPlayers': 12, 'active': bool(room),
                              'players': len(room.players) if room else 0,
                              'state': room.state if room else 'idle',
                              'streamBytes': room.stream_bytes if room else 0})

async def lifecycle(app):
    task = asyncio.create_task(worker.maintenance())
    yield
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task
    if worker.room:
        await worker.room.stop()

app = web.Application(client_max_size=1024)
app.cleanup_ctx.append(lifecycle)
app.router.add_get('/api/health', health)
app.router.add_get('/ws', worker.control)
app.router.add_get('/stream', worker.stream)
app.router.add_get('/', lambda request: web.FileResponse(ROOT / 'web/index.html'))
app.router.add_static('/', ROOT / 'web', show_index=False)
if __name__ == '__main__':
    os.umask(0o007)
    web.run_app(app, path='/run/goal3/worker.sock', access_log=None, shutdown_timeout=10)

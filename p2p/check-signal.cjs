'use strict';
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {createHash} = require('node:crypto');
const {WebSocket} = require('ws');
const {createSignalingServer} = require('./signal.cjs');

async function verify(url, origin, romVersion, reconnectMs = 0) {
  const sockets = [];
  function peer() {
    const ws = new WebSocket(url, {origin, handshakeTimeout: 8000});
    const inbox = [];
    ws.on('error', () => {});
    ws.on('message', raw => inbox.push(JSON.parse(raw)));
    sockets.push(ws);
    return {
      ws, inbox,
      open: once(ws, 'open'),
      send(data) {
        const flags = data.type === 'create' || data.type === 'join' ? {reconnect: true, matchRecovery: true, slotSwap: true, hostTransfer: true} : data.type === 'resume' ? {slotSwap: true, hostTransfer: true} : {};
        ws.send(JSON.stringify({...flags, ...data}));
      }
    };
  }
  async function message(client, type, predicate = () => true) {
    for (let attempt = 0; attempt < 160; attempt++) {
      const position = client.inbox.findIndex(data => data.type === type && predicate(data));
      if (position >= 0) return client.inbox.splice(position, 1)[0];
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('No ' + type + ' response');
  }
  try {
    const host = peer();
    await host.open;
    host.send({type: 'create', name: 'Room check'});
    const room = await message(host, 'joined');
    assert.match(room.code, /^[A-HJ-NP-Z2-9]{8}$/);
    assert.equal(room.slot, 1);
    const oldTab = peer();
    await oldTab.open;
    oldTab.send({type: 'join', code: room.code, reconnect: true, matchRecovery: false});
    assert.equal((await message(oldTab, 'error')).reason, 'Обнови страницу игры (Ctrl+F5) и войди снова.');
    assert.ok(oldTab.inbox.every(value => value.type !== 'joined'));
    const oldHost = peer();
    await oldHost.open;
    oldHost.send({type: 'create', reconnect: false, matchRecovery: false});
    assert.equal((await message(oldHost, 'error')).reason, 'Обнови страницу игры (Ctrl+F5) и войди снова.');
    if (romVersion) {
      const romUrl = new URL('rom/' + romVersion, url);
      romUrl.protocol = romUrl.protocol === 'wss:' ? 'https:' : 'http:';
      const request = headers => fetch(romUrl, {headers, signal: AbortSignal.timeout(8000)});
      assert.equal((await request({origin})).status, 403);
      assert.equal((await request({origin: 'https://other.invalid',
        authorization: 'Bearer ' + room.romTicket})).status, 403);
      const response = await request({origin, authorization: 'Bearer ' + room.romTicket});
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('access-control-allow-origin'), origin);
      assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'),
        romVersion);
    }
    const guests = [];
    for (let slot = 2; slot <= 12; slot++) {
      const guest = peer();
      await guest.open;
      guest.send({type: 'join', code: room.code, name: 'Guest ' + slot});
      const joined = await message(guest, 'joined');
      assert.equal(joined.slot, slot);
      assert.equal(joined.host, room.id);
      guests.push({...guest, id: joined.id});
    }
    const extra = peer();
    await extra.open;
    extra.send({type: 'join', code: room.code});
    assert.equal((await message(extra, 'error')).reason, 'full');
    host.send({type: 'signal', to: guests[10].id, signal: {type: 'offer', sdp: 'offer test'}});
    assert.equal((await message(guests[10], 'signal')).from, room.id);
    guests[10].send({type: 'signal', to: room.id, signal: {type: 'answer', sdp: 'answer test'}});
    assert.equal((await message(host, 'signal')).from, guests[10].id);
    guests[10].send({type: 'input', mask: 16});
    host.send({type: 'lock', players: [room.id, ...guests.map(guest => guest.id)]});
    await message(host, 'room', value => value.locked && value.recoverable);
    assert.ok(host.inbox.every(value => value.type !== 'input'));
    host.send({type: 'leave'});
    assert.equal((await message(guests[0], 'closed')).reason, 'host-left');
    if (reconnectMs) {
      await verifyReconnect();
    }
    await verifySwap();

    async function verifySwap() {
      async function connect(data) {
        const client = peer();
        await client.open;
        client.send({slotSwap: true, ...data});
        return client;
      }
      async function swap(client, from, fromSlot, toSlot, to, ok, note) {
        client.send({type:'swap', from, to, fromSlot, toSlot});
        assert.equal((await message(client, 'swap-result')).ok, ok, note);
      }
      async function roster(client, expected) {
        const state = await message(client, 'room', value =>
          JSON.stringify(value.players.map(p => [p.slot,p.id])) === JSON.stringify(expected));
        return state;
      }
      const owner = await connect({type:'create', name:'Owner'});
      const host = await message(owner, 'joined');
      const two = await connect({type:'join', code:host.code, name:'Two'});
      const g2 = await message(two, 'joined');
      const three = await connect({type:'join', code:host.code, name:'Three'});
      const g3 = await message(three, 'joined');
      const four = await connect({type:'join', code:host.code, name:'Four'});
      const g4 = await message(four, 'joined');
      await roster(owner, [[1,host.id],[2,g2.id],[3,g3.id],[4,g4.id]]);
      await swap(two, g3.id, 3, 2, g2.id, false, 'Non-host cannot swap');
      const old = await connect({type:'join', code:host.code, hostTransfer:false});
      await message(old, 'joined');
      await message(owner, 'room', v => v.players.length === 5 && !v.swapAllowed);
      await swap(owner,g3.id,3,2,g2.id,false,'Mixed versions cannot swap');
      old.send({type:'leave'});
      await message(owner,'room',v => v.players.length === 4 && v.swapAllowed);
      await swap(owner,host.id,1,11,null,false,'1P cannot be dragged to vacant seat');
      await swap(owner,g2.id,2,12,null,false,'2P cannot be dragged to vacant seat');
      await swap(owner,host.id,1,3,g3.id,false,'1P cannot be a drag source');
      await swap(owner,g2.id,2,1,host.id,false,'2P cannot be a drag source');
      await swap(owner,g3.id,3,2,g2.id,true,'3P can replace 2P');
      for (const c of [owner,two,three,four]) await roster(c,[[1,host.id],[2,g3.id],[3,g2.id],[4,g4.id]]);
      await swap(owner,g2.id,3,1,host.id,true,'3P can replace 1P');
      for (const c of [owner,two,three,four]) {
        const state = await roster(c,[[1,g2.id],[2,g3.id],[3,host.id],[4,g4.id]]);
        assert.equal(state.host,g2.id,'Host authority follows slot 1');
        assert.equal(state.hostEpoch,1,'Host transfer creates a new topology generation');
        assert.equal(state.negotiatedChannels,true);
      }
      await swap(owner,g4.id,4,12,null,false,'Former 1P no longer has reorder authority');
      await swap(two,g2.id,3,1,host.id,false,'Stale swap cannot be replayed');
      const legacy = await connect({type:'join',code:host.code,slotSwap:false});
      assert.match((await message(legacy,'error')).reason, /Ctrl\+F5/);
      const stale = await connect({type:'join',code:host.code,hostTransfer:false});
      assert.match((await message(stale,'error')).reason, /Ctrl\+F5/);
      // The new host can negotiate; obsolete topology signals must not leak into its links.
      two.send({type:'signal',to:host.id,hostEpoch:0,attempt:1,signal:{type:'offer',sdp:'STALE'}});
      two.send({type:'signal',to:host.id,hostEpoch:1,attempt:2,signal:{type:'offer',sdp:'CURRENT'}});
      const signal = await message(owner,'signal');
      assert.equal(signal.signal.sdp,'CURRENT');
      assert.equal(signal.from,g2.id);
      assert.equal(signal.attempt,2);
      owner.send({type:'link-retry',hostEpoch:0,attempt:1});
      owner.send({type:'link-retry',hostEpoch:1,attempt:2});
      assert.equal((await message(two,'link-retry')).attempt,2);
      owner.send({type:'lock',players:[host.id,g2.id,g3.id,g4.id]});
      await swap(two,g4.id,4,12,null,true,'New 1P can move an ordinary player to the keeper seat');
      await roster(owner,[[1,g2.id],[2,g3.id],[3,host.id],[12,g4.id]]);
      await swap(two,host.id,3,7,null,true,'New 1P can move the former host');
      await roster(owner,[[1,g2.id],[2,g3.id],[7,host.id],[12,g4.id]]);
      await swap(two,host.id,7,12,null,false,'Occupied seat cannot be overwritten');
      for (const toSlot of [0,13,7,4.5]) await swap(two,host.id,7,toSlot,null,false,'Invalid destination');
      three.ws.close();
      await message(owner,'room',v => v.players.some(p=>p.id===g3.id&&p.reconnectMs>0));
      await swap(two,host.id,7,2,g3.id,false,'Reserved priority seat cannot be replaced');
      const incoming = await connect({type:'join',code:host.code});
      const g5 = await message(incoming,'joined');
      assert.equal(g5.slot,3,'New entrant takes the lowest unreserved number');
      incoming.send({type:'leave'});
      await roster(owner,[[1,g2.id],[2,g3.id],[7,host.id],[12,g4.id]]);
      const threeBack = await connect({type:'resume',code:host.code,token:g3.resumeToken});
      const resumedThree = await message(threeBack,'joined');
      assert.equal(resumedThree.slot,2,'Temporary disconnect keeps priority seat');
      await roster(owner,[[1,g2.id],[2,resumedThree.id],[7,host.id],[12,g4.id]]);
      threeBack.send({type:'leave'});
      await roster(owner,[[1,g2.id],[2,host.id],[12,g4.id]]);
      await roster(four,[[1,g2.id],[2,host.id],[12,g4.id]]);
      owner.send({type:'leave'});
      const afterFormerHost = await roster(two,[[1,g2.id],[2,g4.id]]);
      assert.equal(afterFormerHost.host,g2.id,'Leaving the former host cannot close the room');
      two.ws.close();
      await message(four,'room',v=>v.players.some(p=>p.id===g2.id&&p.reconnectMs>0));
      const twoBack = await connect({type:'resume',code:host.code,token:g2.resumeToken});
      const resumedTwo = await message(twoBack,'joined');
      assert.deepEqual([resumedTwo.slot,resumedTwo.host,resumedTwo.hostEpoch],[1,resumedTwo.id,2]);
      four.send({type:'leave'});
      await roster(twoBack,[[1,resumedTwo.id]]);
      twoBack.send({type:'lock',players:[resumedTwo.id]});
      await message(twoBack,'room',v=>v.locked&&v.players.length===1&&v.players[0].slot===1);
      twoBack.send({type:'leave'});

      const playing = await connect({type:'create'});
      const h = await message(playing,'joined');
      const opponent = await connect({type:'join',code:h.code});
      const g = await message(opponent,'joined');
      const extra = await connect({type:'join',code:h.code});
      const e = await message(extra,'joined');
      playing.send({type:'lock',players:[h.id,g.id,e.id]});
      await message(playing,'room',v=>v.locked);
      await swap(playing,e.id,3,1,h.id,false,'Locked rooms cannot swap');
      opponent.send({type:'leave'});
      await roster(playing,[[1,h.id],[3,e.id]]);
      playing.send({type:'leave'});
      await message(extra,'closed');
      console.log('Priority seats accept replacements, transfer host authority, preserve reconnect and solo start, refill on leave, and never remap a running match.');
    }

    async function verifyReconnect() {
      async function connect(data) {
        const client = peer();
        await client.open;
        client.send(data);
        return client;
      }
      const owner = await connect({type: 'create', reconnect: true, name: 'Owner'});
      const {id: hostId, code, resumeToken: hostToken} = await message(owner, 'joined');
      const guest = await connect({type: 'join', reconnect: true, code, name: 'Guest'});
      const {id: guestId, resumeToken: guestToken} = await message(guest, 'joined');
      assert.match(hostToken, /^[\w-]{43}$/);
      assert.match(guestToken, /^[\w-]{43}$/);
      assert.notEqual(hostToken, guestToken);
      const roster = await message(owner, 'room', value => value.players.length === 2);
      assert.ok(roster.players.every(member => !('resumeToken' in member)));
      const active = await connect({type: 'resume', code, token: guestToken});
      assert.equal((await message(active, 'error')).reason, 'resume-active');

      guest.ws.close();
      const waiting = await message(owner, 'room', value => value.players[1]?.reconnectMs > 0);
      assert.equal(waiting.players[1].name, 'Guest');
      assert.ok(waiting.players[1].reconnectMs <= reconnectMs);
      owner.send({type: 'lock', players: [hostId, guestId]});
      assert.equal((await message(owner, 'error')).reason, 'players-changed');
      const other = await connect({type: 'join', reconnect: true, code});
      assert.equal((await message(other, 'joined')).slot, 3);

      const invalid = await connect({type: 'resume', code, token: 'A'.repeat(43)});
      assert.equal((await message(invalid, 'error')).reason, 'resume-expired');
      const back = await connect({type: 'resume', code, token: guestToken});
      const joined = await message(back, 'joined');
      assert.equal(joined.code, code);
      assert.equal(joined.slot, 2);
      assert.notEqual(joined.id, guestId);

      owner.ws.close();
      await message(back, 'room', value => value.players[0]?.reconnectMs > 0);
      const ownerBack = await connect({type: 'resume', code, token: hostToken});
      const resumed = await message(ownerBack, 'joined');
      assert.deepEqual([resumed.code, resumed.slot, resumed.host], [code, 1, resumed.id]);
      await message(back, 'room', value => value.host === resumed.id &&
        value.players.every(member => member.reconnectMs === undefined));

      back.ws.close();
      await message(ownerBack, 'room', value => value.players.some(member =>
        member.slot === 2 && member.reconnectMs > 0));
      await message(ownerBack, 'room', value => value.players.some(member => member.slot === 2 && member.id !== joined.id && member.reconnectMs === undefined));
      const expired = await connect({type: 'resume', code, token: guestToken});
      assert.equal((await message(expired, 'error')).reason, 'resume-expired');
      other.send({type: 'leave'});
      await message(ownerBack, 'room', value => value.host === resumed.id && value.players.length === 1);
      const replacement = await connect({type: 'join', code});
      assert.equal((await message(replacement, 'joined')).slot, 2);
      ownerBack.send({type: 'leave'});
      assert.equal((await message(replacement, 'closed')).reason, 'host-left');

      const expiring = await connect({type: 'create', reconnect: true});
      const {code: expiringCode, resumeToken} = await message(expiring, 'joined');
      const witness = await connect({type: 'join', code: expiringCode});
      await message(witness, 'joined');
      expiring.ws.close();
      await message(witness, 'room', value => value.players[0]?.reconnectMs > 0);
      assert.equal((await message(witness, 'closed')).reason, 'host-left');
      const lateHost = await connect({type: 'resume', code: expiringCode, token: resumeToken});
      assert.equal((await message(lateHost, 'error')).reason, 'resume-expired');
      console.log('Lobby reconnect preserved both seats, expired reservations, and separated explicit leave.');

      const playing = await connect({type: 'create', reconnect: true, matchRecovery: true});
      const match = await message(playing, 'joined');
      const opponent = await connect({type: 'join', reconnect: true, matchRecovery: true, code: match.code});
      const opposition = await message(opponent, 'joined');
      playing.send({type: 'lock', players: [match.id, opposition.id]});
      await message(playing, 'room', value => value.locked && value.recoverable);
      const late = await connect({type: 'join', code: match.code});
      assert.equal((await message(late, 'error')).reason, 'started');
      opponent.ws.close();
      await message(playing, 'room', value => value.players[1]?.reconnectMs > 0);
      const backToMatch = await connect({type: 'resume', code: match.code, token: opposition.resumeToken});
      assert.equal((await message(backToMatch, 'joined')).slot, 2);
      playing.ws.close();
      await message(backToMatch, 'room', value => value.players[0]?.reconnectMs > 0);
      const matchHost = await connect({type: 'resume', code: match.code, token: match.resumeToken});
      const leading = await message(matchHost, 'joined');
      assert.deepEqual([leading.slot, leading.host], [1, leading.id]);
      await message(matchHost, 'room', value => value.locked && value.recoverable);
      matchHost.send({type: 'leave'});
      assert.equal((await message(backToMatch, 'closed')).reason, 'host-left');
      console.log('A running match reserved and restored both places by token.');
    }
  } finally {
    for (const ws of sockets) ws.terminate();
  }
}

(async () => {
  const origin = 'https://goal3.uplay2.ru';
  if (process.argv[2]) {
    await verify(process.argv[2], origin, process.argv[3]);
  } else {
    const rom = Buffer.from('Synthetic cartridge for testing the authorized download');
    const reconnectMs = 1800;
    const server = createSignalingServer({origins: [origin], rom, reconnectMs});
    try {
      server.http.listen(0, '127.0.0.1');
      await once(server.http, 'listening');
      await verify('ws://127.0.0.1:' + server.http.address().port + '/ws', origin,
        createHash('sha256').update(rom).digest('hex'), reconnectMs);
    } finally { await server.close(); }
  }
  console.log('Room code, twelve seats, isolated signals, and host exit passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });

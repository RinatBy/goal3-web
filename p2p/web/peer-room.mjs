const ICE = {iceServers: [{urls: 'stun:stun.l.google.com:19302'}]};
const MAX_BUFFER = 32 * 1024;
const DIRECT_TIMEOUT = 15000;

export class PeerRoom {
  constructor(url, events) {
    this.url = url;
    this.events = events;
    this.links = new Map();
    this.retryTimers = new Map();
    this.retryCounts = new Map();
    this.attemptCounter = 0;
    this.incomingAttempt = 0;
    this.retryRequests = 0;
  }

  connect(request, timeout = 10000) {
    const socket = new WebSocket(this.url);
    this.socket = socket;
    this.socketTimer = setTimeout(() => {
      this.events.error('connection');
      socket.close();
    }, timeout);
    socket.onopen = () => this.signal(request);
    socket.onerror = () => { if (!this.closed) this.events.error('connection'); };
    socket.onclose = () => {
      clearTimeout(this.socketTimer);
      if (!this.closed) this.events.closed();
    };
    socket.onmessage = event => {
      if (this.closed) return;
      const message = JSON.parse(event.data);
      if (message.type === 'joined') {
        clearTimeout(this.socketTimer);
        this.id = message.id;
        this.host = message.host;
        this.hostEpoch = message.hostEpoch;
        this.slot = message.slot;
        this.romTicket = message.romTicket;
        this.resumeToken = message.resumeToken;
      } else if (message.type === 'room') {
        this.update(message);
      } else if (message.type === 'swap-result') {
        this.events.swap?.(message);
      } else if (message.type === 'signal') {
        if (Number.isInteger(message.hostEpoch) && message.hostEpoch !== this.hostEpoch) return;
        const link = this.signalLink(message);
        if (link) {
          link.negotiation = link.negotiation
            .then(() => this.accept(link, message.signal))
            .catch(error => this.negotiationFailed(link, error));
        }
      } else if (message.type === 'link-retry') {
        const link = this.links.get(message.from);
        if (this.isHost && !this.room?.locked && message.hostEpoch === this.hostEpoch &&
            link?.attempt === message.attempt) this.drop(link.id, 'direct', link);
      } else if (message.type === 'error') {
        clearTimeout(this.socketTimer);
        this.events.error(message.reason);
      } else if (message.type === 'closed') {
        this.events.error(message.reason);
      }
    };
  }

  get isHost() { return this.id === this.host; }
  get canSignal() { return this.socket?.readyState === WebSocket.OPEN; }

  signal(message) {
    if (message.type === 'signal' && Number.isInteger(this.hostEpoch)) message = {...message, hostEpoch: this.hostEpoch};
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  update(message) {
    const now = performance.now();
    for (const player of message.players) {
      if (Number.isFinite(player.reconnectMs)) player.reconnectAt = now + player.reconnectMs;
    }
    const hostChanged = this.host !== message.host || this.hostEpoch !== message.hostEpoch;
    this.room = message;
    this.host = message.host;
    this.hostEpoch = message.hostEpoch;
    const own = message.players.find(player => player.id === this.id);
    if (own) this.slot = own.slot;
    if (hostChanged) {
      this.incomingAttempt = 0;
      this.retryRequests = 0;
      this.clearRetries();
      this.resetting = true;
      for (const id of this.links.keys()) this.drop(id);
      this.resetting = false;
    }
    const players = new Set(message.players.filter(player => player.reconnectAt === undefined)
      .map(player => player.id));
    for (const id of this.links.keys()) if (!players.has(id)) this.drop(id);
    if (this.isHost && (!message.locked || message.recoverable)) {
      for (const player of message.players) {
        if (player.id !== this.id && players.has(player.id) && !this.links.has(player.id)) this.offer(player.id);
      }
    }
    if (!this.closed) this.events.room(message);
  }

  signalLink(message) {
    const {from, attempt} = message;
    let link = this.links.get(from);
    if (!Number.isSafeInteger(attempt) || attempt <= 0) return link || this.incoming(from);
    if (this.isHost) return link?.attempt === attempt ? link : null;
    if (from !== this.host || attempt < this.incomingAttempt) return null;
    if (attempt > this.incomingAttempt) {
      this.incomingAttempt = attempt;
      if (link) this.drop(from, undefined, link);
      link = this.incoming(from, attempt);
    }
    return link?.attempt === attempt ? link : null;
  }

  incoming(id, attempt) {
    if (this.isHost || id !== this.host) return null;
    const link = this.makeLink(id, attempt);
    if (this.room?.negotiatedChannels) this.attach(link, link.pc.createDataChannel('goal3', {negotiated:true,id:0}));
    else link.pc.ondatachannel = event => this.attach(link, event.channel);
    return link;
  }

  makeLink(id, attempt) {
    const pc = new RTCPeerConnection(ICE);
    const link = {id, attempt, pc, pending: [], negotiation: Promise.resolve()};
    this.links.set(id, link);
    link.timer = setTimeout(() => {
      if (link.channel?.readyState === 'open') link.channel.onopen();
      else this.drop(id, 'direct', link);
    }, DIRECT_TIMEOUT);
    pc.onicecandidate = event => {
      if (event.candidate && this.links.get(id) === link) {
        this.signal({type: 'signal', to: id, attempt,
          signal: {...event.candidate.toJSON(), type: 'candidate'}});
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') this.drop(id, 'direct', link);
    };
    return link;
  }

  offer(id) {
    const link = this.makeLink(id, ++this.attemptCounter);
    const options = this.room?.negotiatedChannels ? {negotiated:true,id:0} : undefined;
    this.attach(link, link.pc.createDataChannel('goal3', options));
    link.negotiation = this.describe(link).catch(error => this.negotiationFailed(link, error));
  }

  negotiationFailed(link, error) {
    if (this.links.get(link.id) !== link) return;
    console.warn('Direct negotiation failed:', error?.name, error?.message);
    this.drop(link.id, 'direct', link);
  }

  async describe(link) {
    await link.pc.setLocalDescription();
    if (this.links.get(link.id) !== link) return;
    this.signal({type: 'signal', to: link.id, attempt: link.attempt, signal: link.pc.localDescription.toJSON()});
  }

  async accept(link, signal) {
    if (this.links.get(link.id) !== link) return;
    const {pc} = link;
    if (signal.type === 'candidate') {
      const {type, ...candidate} = signal;
      if (pc.remoteDescription) await pc.addIceCandidate(candidate);
      else link.pending.push(candidate);
      return;
    }
    await pc.setRemoteDescription(signal);
    for (const candidate of link.pending.splice(0)) await pc.addIceCandidate(candidate);
    if (signal.type === 'offer') await this.describe(link);
  }

  attach(link, channel) {
    if (this.links.get(link.id) !== link || channel.label !== 'goal3' || link.channel) { channel.close(); return; }
    link.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.onopen = () => {
      if (this.links.get(link.id) !== link || link.open) return;
      link.open = true;
      clearTimeout(link.timer);
      this.retryCounts.delete(link.id);
      clearTimeout(this.retryTimers.get(link.id));
      this.retryTimers.delete(link.id);
      this.events.peer(link.id, true);
    };
    channel.onmessage = event => {
      if (this.links.get(link.id) === link) this.events.data(link.id, event.data);
    };
    channel.onclose = () => this.drop(link.id, undefined, link);
    channel.onerror = () => this.drop(link.id, 'direct', link);
    if (channel.readyState === 'open') channel.onopen();
  }

  send(id, data, optional = false) {
    const link = this.links.get(id);
    const channel = link?.channel;
    if (channel?.readyState !== 'open') return false;
    if (channel.bufferedAmount > MAX_BUFFER) {
      if (!optional) this.drop(id, 'slow');
      return false;
    }
    try { channel.send(data); return true; }
    catch { this.drop(id, 'direct'); return false; }
  }

  async sendState(id, state, current) {
    const channel = this.links.get(id)?.channel;
    const chunkSize = 12 * 1024;
    const deadline = performance.now() + 12000;
    for (let offset = 0; offset < state.length; offset += chunkSize) {
      while (current() && channel?.readyState === 'open' && channel.bufferedAmount > MAX_BUFFER - chunkSize) {
        if (performance.now() >= deadline) return false;
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      if (!current() || channel?.readyState !== 'open' ||
          !this.send(id, state.subarray(offset, offset + chunkSize))) return false;
    }
    return true;
  }

  drop(id, error, expected) {
    const link = this.links.get(id);
    if (!link || (expected && link !== expected)) return;
    this.links.delete(id);
    clearTimeout(link.timer);
    if (error === 'direct' && link.pc.connectionState) {
      console.warn('Direct channel closed:', link.pc.connectionState, link.pc.iceConnectionState, link.pc.signalingState, link.channel?.readyState);
    }
    link.channel?.close();
    link.pc.close();
    if (!this.closed) this.events.peer(id, false, error);
    if (error && !this.closed && !this.resetting && !this.isHost && this.canSignal &&
        !this.room?.locked && this.room?.negotiatedChannels && id === this.host && this.retryRequests < 2 &&
        Number.isSafeInteger(link.attempt)) {
      this.retryRequests++;
      this.signal({type:'link-retry',hostEpoch:this.hostEpoch,attempt:link.attempt});
    }
    this.retryLink(id);
  }

  clearRetries() {
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    this.retryCounts.clear();
  }

  retryLink(id) {
    const eligible = () => !this.closed && !this.resetting && this.isHost && this.canSignal &&
      !this.room?.locked && this.room?.players.some(player => player.id === id && player.reconnectAt === undefined);
    if (!eligible() || this.retryTimers.has(id) || (this.retryCounts.get(id) || 0) >= 2) return;
    this.retryCounts.set(id, (this.retryCounts.get(id) || 0) + 1);
    const epoch = this.hostEpoch;
    const timer = setTimeout(() => {
      this.retryTimers.delete(id);
      if (eligible() && this.hostEpoch === epoch && !this.links.has(id)) this.offer(id);
    }, 750);
    this.retryTimers.set(id, timer);
  }

  close() {
    this.closed = true;
    this.clearRetries();
    clearTimeout(this.socketTimer);
    for (const id of this.links.keys()) this.drop(id);
    this.socket?.close();
  }
}

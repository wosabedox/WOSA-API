import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';

const CLOUD = 'wss://worldsamvoice.granite-cuticle.workers.dev';
const MAX_MESSAGE = 512 * 1024;
const MAX_PENDING_BYTES = 512 * 1024;
const MAX_BUFFERED = 1024 * 1024;
const MAX_CONNECTIONS = 4;
const TICKET = /^\/m\/([a-f0-9]{56})$/;
const LIMIT_WINDOW = 60000;

export function createRelay({ upstreamBase = CLOUD, now = Date.now, connectTimeout = 8000, logger = console.log } = {}) {
  const active = new Set(), limits = new Map();
  let global = { since: 0, count: 0 };
  let diagnostics = { since: 0, count: 0 };
  function logRejected(label) {
    const t=now();
    if (t-diagnostics.since>=LIMIT_WINDOW) diagnostics={since:t,count:0};
    if (++diagnostics.count<=12) logger(label);
  }
  const clean = () => {
    const t = now();
    for (const [k,v] of limits) if (t-v.since >= LIMIT_WINDOW) limits.delete(k);
  };
  function allowed(ip) {
    const t = now();
    if (t-global.since >= LIMIT_WINDOW) global = { since: t, count: 0 };
    if (++global.count > 60) return false;
    clean();
    let v = limits.get(ip);
    if (!v) {
      if (limits.size >= 256) return false;
      limits.set(ip, v = { since: t, count: 0 });
    }
    return ++v.count <= 12;
  }
  function ticketValid(path) {
    const m = TICKET.exec(path ?? '');
    if (!m) return false;
    const expires = parseInt(m[1].slice(24,32),16) * 1000;
    return expires > now() && expires - now() <= 150000;
  }
  function reject(socket, status, message) {
    if (!socket.destroyed) socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
  const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 10000, headersTimeout: 8000 }, (req,res) => {
    const ok = (req.method === 'GET' || req.method === 'HEAD') && (req.url === '/health' || req.url === '/');
    res.writeHead(ok ? 200 : 404, {'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    res.end(JSON.stringify(ok ? {service:'WorldSamVoice Remote',ready:true} : {error:'Not found'}));
  });
  server.maxConnections = 32;
  server.on('clientError', (_e,s) => reject(s,400,'Bad Request'));
  const wss = new WebSocketServer({noServer:true, perMessageDeflate:false, maxPayload:MAX_MESSAGE, handleProtocols:()=>false});
  wss.on('error', () => logger('relay-server-error'));
  wss.on('wsClientError', (_error,socket) => {
    logRejected('minecraft-invalid-websocket-handshake');reject(socket,400,'Bad Request');
  });
  server.on('upgrade',(req,socket,head)=>{
    if (req.method !== 'GET' || !ticketValid(req.url)) {logRejected('minecraft-ticket-format-or-expiry-rejected');return reject(socket,403,'Invalid or expired ticket');}
    if (active.size >= MAX_CONNECTIONS || !allowed(req.socket.remoteAddress || 'unknown')) {logRejected('minecraft-rate-limit-rejected');return reject(socket,429,'Too Many Requests');}
    try { wss.handleUpgrade(req,socket,head,mc=>wss.emit('connection',mc,req)); }
    catch { logRejected('minecraft-invalid-websocket-handshake');socket.destroy(); }
  });
  wss.on('connection',(mc,req)=>{
    const session = {mc,cf:null,closed:false};
    active.add(session);
    let queue=[], queuedBytes=0, relayReady=false, timer;
    function finish(label, code=1011) {
      if (session.closed) return;
      session.closed=true; clearTimeout(timer);
      queue=[]; queuedBytes=0; active.delete(session);
      for (const ws of [session.mc,session.cf]) {
        if (!ws) continue;
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.close(code,'WorldSamVoice relay');
            const hard=setTimeout(()=>{if(ws.readyState!==WebSocket.CLOSED)ws.terminate();},1000);hard.unref();
          } else if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
        } catch { try{ws.terminate();}catch{} }
      }
      logger(label); // Never log tokens, client addresses, messages or close-reason text.
    }
    function forward(target,data,binary) {
      if (!target || target.readyState!==WebSocket.OPEN || target.bufferedAmount+data.length>MAX_BUFFERED) return finish('relay-backpressure',1013);
      try {target.send(data,{binary},err=>{if(err)finish('relay-send-error');});}
      catch {finish('relay-send-error');}
    }
    logger('minecraft-handshake-accepted');
    mc.on('error',()=>finish('minecraft-websocket-error'));
    mc.on('close',(code)=>finish('minecraft-closed',code===1000?1000:1011));
    mc.on('message',(data,binary)=>{
      if(session.closed)return;
      if(relayReady)return forward(session.cf,data,binary);
      if(queuedBytes+data.length>MAX_PENDING_BYTES||queue.length>=64)return finish('minecraft-preauth-buffer-limit',1009);
      queue.push([data,binary]);queuedBytes+=data.length;
    });
    timer=setTimeout(()=>finish('cloudflare-timeout'),connectTimeout);timer.unref();
    let cf;
    try {
      cf = new WebSocket(upstreamBase+req.url,{perMessageDeflate:false,handshakeTimeout:connectTimeout,maxPayload:MAX_MESSAGE,followRedirects:false});
      session.cf=cf;
    } catch {return finish('cloudflare-connect-error');}
    cf.on('unexpected-response',(_request,response)=>{
      response.resume();
      finish('cloudflare-rejected-'+response.statusCode,1008);
    });
    cf.on('error',()=>finish('cloudflare-websocket-error'));
    cf.on('close',(code)=>finish('cloudflare-closed',code===1000?1000:1011));
    cf.on('open',()=>{
      if(session.closed)return;
      clearTimeout(timer);relayReady=true;logger('cloudflare-handshake-accepted');
      for(const [data,binary] of queue){if(session.closed)break;forward(cf,data,binary);}
      queue=[];queuedBytes=0;
    });
    cf.on('message',(data,binary)=>{if(!session.closed)forward(mc,data,binary);});
  });
  return {server, close:async()=>{
    for(const s of active){for(const ws of [s.mc,s.cf])try{ws?.terminate();}catch{}}
    await new Promise(r=>wss.close(()=>r()));
    await new Promise(r=>server.close(()=>r()));
  }};
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const port=Number(process.env.PORT || process.env.SERVER_PORT || 3000);
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid SERVER_PORT');
  const relay=createRelay();
  relay.server.listen(port,'0.0.0.0',()=>console.log('WorldSamVoice remote ready on assigned port '+port));
  for (const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>relay.close().finally(()=>process.exit(0)));
}

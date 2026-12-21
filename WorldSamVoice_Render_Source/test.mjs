import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import crypto from 'node:crypto';
import http from 'node:http';
import WebSocket, {WebSocketServer} from 'ws';
import {createRelay} from './server.mjs';

const token = (expiry=Date.now()+90000) => crypto.randomBytes(12).toString('hex')+Math.floor(expiry/1000).toString(16).padStart(8,'0')+crypto.randomBytes(12).toString('hex');
const listen = async server => {server.listen(0,'127.0.0.1');await once(server,'listening'); return server.address().port;};
const close = async ws => {if(ws.readyState!==WebSocket.CLOSED){const p=once(ws,'close');ws.close();await p;}};
test('direct socket forwards text and binary both directions; declines compression; does not log token',async()=>{
  let entered, inbound;
  const webServer=http.createServer();
  const upstream=new WebSocketServer({server:webServer,perMessageDeflate:false});
  upstream.on('connection',(w,req)=>{
    entered=req.url;
    w.send('initial-query');
    w.on('message',(bytes,binary)=>{inbound=[bytes.toString(),binary];w.send(bytes,{binary});});
  });
  const upstreamPort=await listen(webServer), logs=[];
  const relay=createRelay({upstreamBase:'ws://127.0.0.1:'+upstreamPort,logger:x=>logs.push(x)});
  const port=await listen(relay.server);
  const t=token(), ws=new WebSocket('ws://127.0.0.1:'+port+'/m/'+t,{perMessageDeflate:true});
  try {
    const first=once(ws,'message');
    await once(ws,'open'); assert.equal(ws.extensions,'');
    assert.equal((await first)[0].toString(),'initial-query');
    const text=once(ws,'message');ws.send('hello');const value=await text;
    assert.equal(value[0].toString(),'hello');assert.equal(value[1],false);assert.deepEqual(inbound,['hello',false]);
    const bin=once(ws,'message');ws.send(Buffer.from([0,1,2]));const bytes=await bin;assert.deepEqual(bytes[0],Buffer.from([0,1,2]));assert.equal(bytes[1],true);
    assert.equal(entered,'/m/'+t);assert.ok(logs.includes('cloudflare-handshake-accepted'));assert.ok(!logs.join().includes(t));
  } finally {await close(ws);await relay.close();for(const w of upstream.clients)w.terminate();await new Promise(r=>upstream.close(r));await new Promise(r=>webServer.close(r));}
});
test('rejects invalid and expired tickets before upstream; health exposes no secrets',async()=>{
  const logs=[];const relay=createRelay({upstreamBase:'ws://127.0.0.1:1',logger:x=>logs.push(x)});
  const port=await listen(relay.server);
  try {
    assert.deepEqual(await(await fetch('http://127.0.0.1:'+port+'/health')).json(),{service:'WorldSamVoice Remote',ready:true});
    assert.equal((await fetch('http://127.0.0.1:'+port+'/')).status,200);
    assert.equal((await fetch('http://127.0.0.1:'+port+'/health',{method:'HEAD'})).status,200);
    for(const path of ['/','/m/'+token(Date.now()-10000),'/m/'+token(Date.now()+300000),'/m/not-a-token','/m/'+token()+'?x=1']){
      const w=new WebSocket('ws://127.0.0.1:'+port+path);
      w.on('error',()=>{});
      const [req,res]=await once(w,'unexpected-response');assert.equal(res.statusCode,403);res.resume();req.destroy();w.terminate();
    }
    assert.equal(logs.length,5);assert.ok(logs.every(x=>x==='minecraft-ticket-format-or-expiry-rejected'));
  } finally {await relay.close();}
});
test('upstream rejection closes Minecraft without authenticating or logging payload',async()=>{
  const server=http.createServer();
  server.on('upgrade',(_r,s)=>s.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
  const upstreamPort=await listen(server), logs=[];
  const relay=createRelay({upstreamBase:'ws://127.0.0.1:'+upstreamPort,logger:s=>logs.push(s)});
  const port=await listen(relay.server);const ws=new WebSocket('ws://127.0.0.1:'+port+'/m/'+token());
  try {
    const done=once(ws,'close');await once(ws,'open');ws.send('do-not-log');
    const [code]=await done;
    assert.equal(code,1008);assert.ok(logs.includes('cloudflare-rejected-403'));assert.ok(!logs.join().includes('do-not-log'));
  } finally {await relay.close();await new Promise(r=>server.close(r));}
});

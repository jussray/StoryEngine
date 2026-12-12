import {createHash} from 'node:crypto';
import {normalizePublicAccountLoginEmail} from './publicAccountIdentity.js';

// Bounded process-local defense in depth; Cloudflare's IP limiter remains the
// authoritative outer edge throttle. Never retain a raw creator email here.
export function createPublicAccountThrottle({clock=Date.now}={}){
  let windowStartedAt=null;
  const attempts=new Map();
  return email=>{
    const now=clock();
    if(windowStartedAt===null || now<windowStartedAt || now-windowStartedAt>=60_000){
      attempts.clear();
      windowStartedAt=now;
    }
    const normalized=(normalizePublicAccountLoginEmail(email)??'').toLowerCase();
    const key=createHash('sha256').update(normalized).digest('hex');
    const count=attempts.get(key)??0;
    if(count>=12)return false;
    // Evict the oldest key when full; credential spraying must not globally
    // deny unrelated creators. The Cloudflare edge limiter remains required.
    if(count===0 && attempts.size>=4096)attempts.delete(attempts.keys().next().value);
    attempts.set(key,count+1);
    return true;
  };
}

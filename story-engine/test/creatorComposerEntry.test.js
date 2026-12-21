import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('../public/front_door.html',import.meta.url),'utf8');
const source=html.match(/const creatorRoles = new Set\([\s\S]*?function allowCreator\(session\) \{[\s\S]*?\n    \}/)?.[0];
assert.ok(source);
function fixture() {
  const calls=[];
  const classes=(surface)=>({classList:{add:()=>calls.push(surface+':hide'),remove:()=>calls.push(surface+':show')}});
  const ctx={guestPortal:classes('portal'),guestLogin:classes('login'),creatorShell:classes('writer'),showLogin:()=>calls.push('signin'),syncStoryMotion:()=>calls.push('existing-ambience'),renderIntentControls:()=>calls.push('real-intent-controls'),document:{getElementById:(id)=>({focus:({preventScroll})=>calls.push([id,preventScroll])})}};
  vm.createContext(ctx);vm.runInContext(source,ctx);
  return {calls, show:ctx.showCreator};
}
test('fresh creator sign-in focuses the actual writer panel without opening a keyboard',()=>{
  const x=fixture();assert.equal(x.show({authenticated:true,session:{role:'creator'}},true),true);
  assert.deepEqual(x.calls,['portal:hide','existing-ambience','login:hide','writer:show','real-intent-controls',['frontTitle',true]]);
  assert.match(html, /id="frontTitle" tabindex="-1"/);
  assert.match(html, /<textarea id="vision"/);
});
test('verified session resume keeps the existing writer and leaves focus alone',()=>{
  const x=fixture(); assert.equal(x.show({authenticated:true,session:{role:'creator'}}),true);
  assert.deepEqual(x.calls,['portal:hide','existing-ambience','login:hide','writer:show','real-intent-controls']);
});
test('visitor and unmatched role cannot expose creator composer',()=>{
  for(const v of [{authenticated:false,session:{role:'creator'}},{authenticated:true,session:{role:'guest'}}]){
    const x=fixture(); assert.equal(x.show(v,true),false);assert.deepEqual(x.calls,['signin']);
  }
});

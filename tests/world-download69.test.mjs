import assert from 'node:assert/strict';
import test from 'node:test';
import {exportWorld} from '../web/src/world-download.ts';
const bytes = Uint8Array.from([0x4d,0x44,0x52,0x45,5,6,7,8,9]);
test('export snapshots active world rather than the stale local slot',async()=>{
 let calls=0,downloaded;
 assert.equal(await exportWorld(true,async()=>bytes,async()=>{calls++;return null},data=>{downloaded=data}),true);
 assert.equal(calls,0);assert.deepEqual(downloaded,bytes);
});
test('without active world export reads the existing local slot without changing it',async()=>{
 let calls=0,downloaded;
 assert.equal(await exportWorld(false,async()=>{calls++;return null},async()=>bytes,data=>{downloaded=data}),true);
 assert.equal(calls,0);assert.deepEqual(downloaded,bytes);
});
test('missing or invalid save does not trigger download',async()=>{
 let calls=0;const download=()=>calls++;
 assert.equal(await exportWorld(false,async()=>null,async()=>undefined,download),false);
 await assert.rejects(exportWorld(true,async()=>new Uint8Array(2),async()=>bytes,download),/пустое/);
 await assert.rejects(exportWorld(false,async()=>bytes,async()=>new Uint8Array(1),download),/повреждено/);
 assert.equal(calls,0);
});

test('export rejects an unrelated binary file even when it is long enough',async()=>{
 let calls=0;const download=()=>calls++;
 const invalid=Uint8Array.from([0x50,0x4b,3,4,5,6,7,8,9]);
 await assert.rejects(exportWorld(true,async()=>invalid,async()=>bytes,download),/повреждено/);
 await assert.rejects(exportWorld(false,async()=>bytes,async()=>invalid,download),/повреждено/);
 assert.equal(calls,0);
});

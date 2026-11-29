import test from 'node:test';
import assert from 'node:assert/strict';
import {backupObjectEtag} from '../scripts/issue296-historical-batch-rehearsal.mjs';

test('the rehearsal accepts only the private backup object written during the verified run',()=>{
 const key='d1/ops-rehearsal/123-1.sql.gz',etag='a'.repeat(32);
 const run={created_at:'2026-11-29T03:03:19Z',updated_at:'2026-11-29T03:04:45Z'};
 const object={key,etag,last_modified:'2026-11-29T03:04:12.034Z'};
 assert.equal(backupObjectEtag([object],key,run),etag);
 assert.equal(backupObjectEtag([object,object],key,run),null);
 for(const amendment of [
  {key:'d1/ops-rehearsal/123-2.sql.gz'},
  {etag:etag+'-2'},
  {last_modified:'2026-11-29T03:10:00Z'},
  {last_modified:'2026-11-29T03:00:00Z'},
  {last_modified:'invalid'},
 ])assert.equal(backupObjectEtag([{...object,...amendment}],key,run),null);
 assert.equal(backupObjectEtag([object],key,{...run,updated_at:undefined}),null);
});

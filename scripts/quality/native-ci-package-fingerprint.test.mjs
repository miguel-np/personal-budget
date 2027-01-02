import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync,truncateSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {observePackageFingerprint} from './native-ci-package-fingerprint.mjs';

const linux=process.platform==='linux';
function fixture(t,reverse=false){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'pb-package-fingerprint-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const name of ['usr','usr/bin','var','var/lib','var/lib/dpkg','var/lib/dpkg/info','var/lib/dpkg/updates','var/lib/dpkg/triggers'])mkdirSync(join(root,name),{mode:0o700});
  const entries=[['status','Package: synthetic\n'],['info/synthetic.list','/usr/bin/synthetic\n'],['info/other:amd64.list','/usr/share/other\n'],['triggers/File',''],['triggers/Unincorp','']];
  for(const [name,value] of reverse?entries.reverse():entries)writeFileSync(join(root,'var/lib/dpkg',name),value,{mode:0o600});
  return {root,db:join(root,'var/lib/dpkg'),digest:()=>observePackageFingerprint(root,process.getuid())};
}
test('exact ordered package content, not host-specific inode or creation order, binds digest',{skip:!linux},t=>{
  const a=fixture(t),b=fixture(t,true);
  assert.match(a.digest(),/^[a-f0-9]{64}$/u);assert.equal(a.digest(),b.digest());
  for(const [name,value] of [['status','Package: changed\n'],['info/synthetic.list','/different\n'],['triggers/File','changed\n'],['arch',''],['diversions',''],['info/format',''],['info/new.list','']]){
    const before=a.digest();writeFileSync(join(a.db,name),value,{mode:0o600});assert.notEqual(a.digest(),before,name);
  }
  const before=a.digest();rmSync(join(a.db,'triggers'),{recursive:true});assert.notEqual(a.digest(),before);
  const absent=a.digest();mkdirSync(join(a.db,'triggers'),{mode:0o700});assert.notEqual(a.digest(),absent);
});
test('unsafe and unsupported package graph never emits an observation',{skip:!linux},t=>{
  for(const change of [
    f=>rmSync(join(f.db,'status')),
    f=>{rmSync(join(f.db,'info/synthetic.list'));rmSync(join(f.db,'info/other:amd64.list'));},
    f=>writeFileSync(join(f.db,'updates/0000'),'pending'),
    f=>writeFileSync(join(f.db,'info/format.new'),'pending'),
    f=>{rmSync(join(f.db,'info/synthetic.list'));symlinkSync(join(f.db,'status'),join(f.db,'info/synthetic.list'));},
    f=>chmodSync(join(f.db,'status'),0o666),
    f=>writeFileSync(join(f.db,'info/bad\n.list'),''),
    f=>truncateSync(join(f.db,'status'),33*1024*1024),
    f=>{rmSync(join(f.db,'triggers'),{recursive:true});symlinkSync(join(f.db,'info'),join(f.db,'triggers'));},
  ]){
    const f=fixture(t);change(f);
    assert.throws(f.digest,/Package fingerprint unavailable\./u);
  }
  const f=fixture(t);assert.throws(()=>observePackageFingerprint(f.root,process.getuid()+1),/Package fingerprint unavailable\./u);
});

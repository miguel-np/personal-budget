import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectExt4Mount,projectCompilerPath} from './native-ci-host-observation.mjs';

test('held mount ID must bind unique writable ext4 record, not shared ext filesystem magic',()=>{
  const fd='pos:\t0\nmnt_id:\t42\n',mount='42 1 8:1 / /tmp rw,relatime - ext4 /dev/sda1 rw\n';
  assert.equal(projectExt4Mount(fd,mount,0xef53n),'ext4-rw');
  for(const [a,b,c] of [[fd,mount.replace('ext4','ext3'),0xef53n],[fd,mount.replace('rw,relatime','ro'),0xef53n],[fd,mount,0x1234n],[fd,mount+mount,0xef53n],['mnt_id:\t43\n',mount,0xef53n],[fd,mount.replace('/dev/sda1 rw','/dev/sda1 ro'),0xef53n]])assert.throws(()=>projectExt4Mount(a,b,c));
});
test('compiler query result is interpreted only as a fixed allowed path, not executable instruction',()=>{
  assert.equal(projectCompilerPath('cc1','/usr/lib/gcc/x86_64-linux-gnu/13/cc1','x86_64-linux-gnu'),'/usr/lib/gcc/x86_64-linux-gnu/13/cc1');
  assert.equal(projectCompilerPath('as','/usr/bin/x86_64-linux-gnu-as','x86_64-linux-gnu'),'/usr/bin/x86_64-linux-gnu-as');
  assert.equal(projectCompilerPath('ld','/usr/bin/x86_64-linux-gnu-ld.bfd','x86_64-linux-gnu'),'/usr/bin/x86_64-linux-gnu-ld.bfd');
  for(const [kind,path] of [['cc1','/tmp/cc1'],['cc1','/usr/lib/gcc/aarch64-linux-gnu/13/cc1'],['as','/usr/bin/sh'],['ld','/usr/bin/ld;touch'],['as','as'],['libc.so.6','/home/runner/libc.so.6']])assert.throws(()=>projectCompilerPath(kind,path,'x86_64-linux-gnu'));
});

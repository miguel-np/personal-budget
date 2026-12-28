import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dockerCommandEnvironment,projectComposePlugin,projectScannerImage} from './native-ci-docker-observation.mjs';
import {scannerReference} from './native-ci-environment.mjs';
const path='/usr/libexec/docker/cli-plugins/docker-compose',digest='a'.repeat(64);
const verified=[{name:'compose',path,digest}];
test('Compose metadata must identify the already positively verified unique system plugin',()=>{
  assert.deepEqual(projectComposePlugin([{Name:'compose',Path:path,Version:'v2.39.1'}],verified),{digest,version:'v2.39.1'});
  for(const rows of [[],[{Name:'compose',Path:'/home/runner/.docker/cli-plugins/docker-compose',Version:'v2.39.1'}],[{Name:'compose',Path:path,Version:'v2.39.1'},{Name:'compose',Path:path,Version:'v2.39.1'}],[{Name:'compose',Path:path,Version:'secret\n'}]]){
    assert.throws(()=>projectComposePlugin(rows,verified));
  }
  assert.throws(()=>projectComposePlugin([{Name:'compose',Path:path,Version:'v2.39.1'}],[]));
});
test('post-scan image must match exact local scanner digest and native platform',()=>{
  const data={id:'sha256:'+digest,architecture:'amd64',os:'linux',digests:['aquasec/trivy@'+scannerReference.split('@')[1]]};
  assert.deepEqual(projectScannerImage(data,'amd64'),{reference:scannerReference,imageId:data.id,architecture:'amd64'});
  for(const bad of [{...data,architecture:'arm64'},{...data,os:'windows'},{...data,digests:['aquasec/trivy@sha256:'+'1'.repeat(64)]},{...data,id:'latest'}])assert.throws(()=>projectScannerImage(bad,'amd64'));
});

test('Docker observation cannot invoke auxiliary programs from the ambient executable search path',()=>{
  const supplied={HOME:'/home/runner',PATH:'/home/runner/ambient-tools:/usr/bin',TOKEN:'not for Docker metadata'};
  assert.deepEqual(dockerCommandEnvironment(supplied),{HOME:'/home/runner',PATH:'/usr/bin:/bin',LC_ALL:'C'});
});

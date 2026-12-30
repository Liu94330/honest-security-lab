// Isolated Web Crypto self-check, shared by the file page and the Node CLI.
// No fallback implementations. No inputs from logs, asset forms or key files.
(function () {
  'use strict';
  const algorithms=Object.freeze(['ML-KEM-768','ML-DSA-65']);
  const ops=[['encapsulateBits','decapsulateBits'],['sign','verify']];

  function available(host, algorithm) {
    const i=algorithms.indexOf(algorithm);
    return i!==-1 && ['generateKey',...ops[i]].every(method=>typeof host?.[method]==='function');
  }
  async function exchange(host, algorithm, pair) {
    const packet=await host.encapsulateBits(algorithm,pair.publicKey);
    const original=new Uint8Array(packet.sharedKey);
    let copy;
    try {
      copy=new Uint8Array(await host.decapsulateBits(algorithm,pair.privateKey,packet.ciphertext));
      // Check this disposable result for equality only. No key is returned.
      if(copy.length!==32 || original.length!==32) return false;
      return copy.every((octet,pos)=>octet===original[pos]);
    } finally {
      original.fill(0);
      if(copy) copy.fill(0);
    }
  }
  async function signature(host,algorithm,pair) {
    const bytes=new TextEncoder();
    const sample=bytes.encode('local example A');
    const signed=await host.sign(algorithm,pair.privateKey,sample);
    const accepted=await host.verify(algorithm,pair.publicKey,signed,sample);
    const other=await host.verify(algorithm,pair.publicKey,signed,bytes.encode('local example B'));
    return accepted===true && other===false;
  }
  async function testHost(host, algorithm) {
    if(!available(host,algorithm)) return 'unavailable';
    try {
      const index=algorithms.indexOf(algorithm);
      const pair=await host.generateKey(algorithm,false,ops[index]);
      if(pair.privateKey.extractable!==false || pair.privateKey.algorithm.name!==algorithm ||
         pair.publicKey.algorithm.name!==algorithm) return 'failed';
      const valid=await [exchange,signature][index](host,algorithm,pair);
      return valid?'passed':'failed';
    } catch(error) {
      return error?.name==='NotSupportedError'?'unavailable':'failed';
    }
  }

  const api={algorithms,available,testHost};
  if(typeof module==='object') {
    module.exports=api;
    if(require.main===module) {
      console.log('Node',process.version,'/ OpenSSL',process.versions.openssl,'/ Web Crypto');
      (async()=>{
        for(const name of algorithms) {
          const state=await testHost(require('node:crypto').webcrypto.subtle,name);
          console.log(name,state);
          if(state!=='passed') process.exitCode=1;
        }
      })();
    }
  } else globalThis.Probe=api;
})();

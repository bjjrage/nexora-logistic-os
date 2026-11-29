import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import type {FiscalProvider} from '../../server/facturasend.ts';

export const cdc = '1'.repeat(44);
export const result = {cdc,lotId:'15',providerStatus:-1};
export const issuer = {ruc:'80012346-2',name:'Desarrollo QA',timbrado:'12345678',timbradoDate:'2025-01-01'};

export function fiscalTestConfig(t:TestContext,orgId:string) {
  const values:Record<string,string> = {
    FACTURASEND_DEV_ORG_ID:orgId,
    FACTURASEND_DEV_BEARER:'fake-local-fiscal-fixture',
    FACTURASEND_DEV_TENANT:'local-test',
    FACTURASEND_DEV_OFFLINE_VERIFIED_UNTIL:new Date(Date.now()+60000).toISOString(),
    FACTURASEND_DEV_ISSUER_RUC:issuer.ruc,
    FACTURASEND_DEV_ESTABLISHMENT:'001',
    FACTURASEND_DEV_POINT:'002',
    FACTURASEND_DEV_FIRST_NUMBER:'8',
  };
  const prior = Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
  Object.assign(process.env,values);
  t.after(()=>{for(const [key,value] of Object.entries(prior)) {
    if(value===undefined) delete process.env[key]; else process.env[key]=value;
  }});
}

export function mockFiscalProvider(overrides:Partial<FiscalProvider>={}):FiscalProvider {
  return {
    issuer:async()=>issuer,
    create:async()=>result,
    find:async()=>result,
    file:async(cdcValue,kind)=>{
      assert.equal(cdcValue,cdc);
      return Buffer.from(kind==='pdf'?'%PDF-1.4':'<rDE></rDE>');
    },
    ...overrides,
  };
}

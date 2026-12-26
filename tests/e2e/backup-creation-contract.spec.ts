import { expect,test,type Browser,type BrowserContext,type Page } from '@playwright/test';
import { access,readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startBackupCreationFixture } from './fixtures/backup-creation-contract.js';

type Fixture=Awaited<ReturnType<typeof startBackupCreationFixture>>;
type Review={operationId:string;reviewToken:string;key:'existing'|'will_create'};
async function open(browser:Browser,fixture:Fixture){
  let context:BrowserContext|undefined;
  try{
    context=await browser.newContext({httpCredentials:{origin:fixture.origin,username:'budget',password:fixture.token}});
    const page=await context.newPage();
    const foreign:string[]=[];
    await page.route('**/*',route=>{
      if(new URL(route.request().url()).origin===fixture.origin)return route.continue();
      foreign.push(route.request().url());return route.abort();
    });
    await page.goto(fixture.origin+'/settings');
    const card=page.getByRole('article',{name:'Copias de seguridad y restauración'});
    await card.getByRole('button',{name:'Comprobar copias locales'}).click();
    return {context,page,card,foreign};
  }catch(error){await context?.close();await fixture.close();throw error;}
}
async function preview(page:Page){
  const response=page.waitForResponse(item=>new URL(item.url()).pathname==='/api/v1/backups/create/preview');
  await page.getByRole('button',{name:'Crear copia cifrada'}).click();
  const received=await response;
  expect(received.status()).toBe(200);
  expect(received.headers()['cache-control']).toBe('no-store');
  const body=await received.json() as {data:Review};
  return {body:body.data,request:received.request().postDataJSON() as unknown};
}
test.describe('creation-only UI and actual trusted backup HTTP contract',()=>{
  test.skip(process.platform!=='linux','Synthetic filesystem preflight requires Linux.');
  test('first-key review and single 202 use only synthetic parent status while API is paused, then fresh context',async({browser})=>{
    const f=await startBackupCreationFixture({withArchive:false,enabled:true});
    const b=await open(browser,f);
    try{
      const first=await preview(b.page);
      expect(first.request).toEqual({expectedMovementContext:f.context});
      expect(first.body.key).toBe('will_create');
      const dialog=b.page.getByRole('alertdialog');
      await expect(dialog.getByRole('button',{name:'Cancelar'})).toBeFocused();
      await expect(dialog.getByText(/Se creará una clave local/u)).toBeVisible();
      await expect(dialog.getByText(/No incluye el archivo .env ni la clave de cifrado/u)).toBeVisible();
      await expect(dialog.getByText(/datos internos de Actual, también los de autenticación/u)).toBeVisible();
      await b.page.keyboard.press('Escape');
      expect(f.reservations).toHaveLength(0);
      await expect(b.card.getByRole('button',{name:'Crear copia cifrada'})).toBeFocused();
      const review=await preview(b.page);
      expect(review.body.reviewToken).not.toBe(first.body.reviewToken);
      await expect(access(join(f.dirs.hardened,'backup-key.bin'))).rejects.toThrow();
      const committed=b.page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v1/backups/create/commit');
      await b.page.getByRole('button',{name:'Confirmar y crear copia'}).click();
      const receipt=await committed;
      expect(receipt.status()).toBe(202);
      expect(await receipt.json()).toEqual({data:{operationId:review.body.operationId,request:'submitted'}});
      expect(receipt.request().postDataJSON()).toEqual({expectedMovementContext:f.context,reviewToken:review.body.reviewToken,confirmed:true});
      await expect.poll(()=>f.reservations.length).toBe(1);
      expect(f.reservations[0]?.operationId).toBe(review.body.operationId);
      await expect(b.card.getByText('Creando la copia cifrada…',{exact:true})).toBeVisible();
      f.setPaused(true);
      const before=f.responses.length;
      await b.page.reload();
      await expect(b.page.getByRole('heading',{name:'Copia de seguridad en curso'})).toBeVisible();
      await expect(b.page.getByText('Creando la copia cifrada…',{exact:true})).toBeVisible();
      expect(f.responses.length).toBe(before);
      await f.choose(f.choices[1]!.key);
      const nextContext=await f.choose(f.choices[0]!.key);
      expect(nextContext).not.toBe(f.context);
      f.setStatus({operationId:review.body.operationId,phase:'complete',archive:'verified',runtime:'available'});
      await expect(b.page.getByText('Copia cifrada creada. La aplicación vuelve a estar disponible.',{exact:true})).toBeVisible({timeout:10_000});
      f.setPaused(false);
      // The fixture only observes reservations. No backup or API process
      // restart is claimed; the real budget context is independently changed.
      const barrier=f.holdBudgetReadAfter(1);
      const inventoryReads=()=>f.responses.filter(item=>item.path==='/api/v1/backups/status');
      const failures=()=>f.responses.filter(item=>item.path==='/api/v1/budgets'&&item.status===503).length;
      const beforeInventory=inventoryReads().length,beforeFailures=failures();
      try{
        await b.page.getByRole('button',{name:'Volver a la aplicación'}).click();
        await Promise.race([barrier.entered,new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error('Synthetic budget barrier not entered')),6_000))]);
        await expect(b.page.getByText('Consultando presupuestos locales…',{exact:true})).toBeVisible();
        // The real selector's exclusive read is held, so the inventory
        // marker must remain pending rather than starting a competing read.
        expect(await b.page.evaluate(()=>sessionStorage.getItem('pb-backup-refresh-inventory'))).toBe('true');
        expect(inventoryReads()).toHaveLength(beforeInventory);
        expect(failures()).toBe(beforeFailures);
      }finally{barrier.release();}
      await expect.poll(()=>inventoryReads().length).toBe(beforeInventory+1);
      expect(inventoryReads().at(-1)?.status).toBe(200);
      expect(failures()).toBe(beforeFailures);
      await expect(b.page.getByText('No se encontraron copias reconocidas.',{exact:true})).toBeVisible();
      await expect(b.page.getByRole('button',{name:'Crear copia cifrada'})).toHaveCount(0);
      expect(await b.page.evaluate(()=>sessionStorage.getItem('pb-backup-operation'))).toBeNull();
      expect(f.responses.filter(item=>item.path==='/api/v1/backups/create/commit')).toHaveLength(1);
      await expect(access(join(f.dirs.hardened,'backup-key.bin'))).rejects.toThrow();
      expect(b.foreign).toEqual([]);
    }finally{await b.context.close();await f.close();}
  });
  test('existing synthetic key and archive remain untouched; competing reviewed tabs share one reservation',async({browser})=>{
    const f=await startBackupCreationFixture({withArchive:true,enabled:true});
    const a=await open(browser,f);
    let b:Awaited<ReturnType<typeof open>>|undefined;
    try{
      const first=await preview(a.page);
      expect(first.body.key).toBe('existing');
      await expect(a.page.getByRole('alertdialog').getByText(/Se creará una clave local/u)).toHaveCount(0);
      await expect(a.page.getByRole('alertdialog')).toBeVisible();
      b=await open(browser,f);
      const second=await preview(b.page);
      expect(second.body.operationId).not.toBe(first.body.operationId);
      const keyBefore=await readFile(join(f.dirs.hardened,'backup-key.bin'));
      const archiveBefore=await readFile(join(f.dirs.backups,f.dirs.label));
      const firstReply=a.page.waitForResponse(item=>new URL(item.url()).pathname==='/api/v1/backups/create/commit');
      const secondReply=b.page.waitForResponse(item=>new URL(item.url()).pathname==='/api/v1/backups/create/commit');
      await Promise.all([
        a.page.getByRole('button',{name:'Confirmar y crear copia'}).click(),
        b.page.getByRole('button',{name:'Confirmar y crear copia'}).click(),
      ]);
      const [firstReceipt,secondReceipt]=await Promise.all([firstReply,secondReply]);
      expect([firstReceipt.status(),secondReceipt.status()].sort()).toEqual([202,409]);
      const winner=firstReceipt.status()===202?first:second;
      await expect.poll(()=>f.reservations.length).toBe(1);
      expect(f.reservations[0]?.operationId).toBe(winner.body.operationId);
      const loser=firstReceipt.status()===202?b:a;
      await expect(loser.page.getByText(/No se ha podido confirmar si se inició/u)).toBeVisible({timeout:15_000});
      expect(f.responses.filter(item=>item.path==='/api/v1/backups/create/commit')).toHaveLength(2);
      expect(await readFile(join(f.dirs.hardened,'backup-key.bin'))).toEqual(keyBefore);
      expect(await readFile(join(f.dirs.backups,f.dirs.label))).toEqual(archiveBefore);
      expect(a.foreign).toEqual([]);expect(b.foreign).toEqual([]);
    }finally{await b?.context.close();await a.context.close();await f.close();}
  });
  test('actual changed budget context blocks commit and ordinary backend exposes no creation action',async({browser})=>{
    const f=await startBackupCreationFixture({withArchive:false,enabled:true});
    const b=await open(browser,f);
    try{
      await preview(b.page);
      await expect(b.page.getByRole('alertdialog')).toBeVisible();
      await f.choose(f.choices[1]!.key);
      await f.choose(f.choices[0]!.key);
      await b.page.getByRole('button',{name:'Confirmar y crear copia'}).click();
      await expect(b.card.getByText(/El presupuesto activo ha cambiado/u)).toBeVisible();
      expect(f.responses.filter(item=>item.path==='/api/v1/backups/create/commit')).toHaveLength(0);
      expect(f.reservations).toHaveLength(0);expect(b.foreign).toEqual([]);
    }finally{await b.context.close();await f.close();}
    const old=await startBackupCreationFixture({withArchive:true,enabled:false});
    const legacy=await open(browser,old);
    try{
      await expect(legacy.card.getByText(old.dirs.label,{exact:true})).toBeVisible();
      await expect(legacy.card.getByRole('button',{name:'Crear copia cifrada'})).toHaveCount(0);
      expect((await old.api('/api/v1/backups/create/preview',{expectedMovementContext:old.context})).status).toBe(404);
      expect(old.reservations).toHaveLength(0);expect(legacy.foreign).toEqual([]);
    }finally{await legacy.context.close();await old.close();}
  });
});

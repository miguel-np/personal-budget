import { expect,test,type Page } from '@playwright/test';
const fixture=process.env.PB_BACKUP_TEST_API??'http://127.0.0.1:3000';
const context='c'.repeat(64),label='personal-budget-20261226T120000Z-12345678-1234-4234-8234-123456789abc.tar.gz.enc';
const id='12345678-1234-4234-8234-123456789abc',fresh='22345678-1234-4234-8234-123456789abc';
const op='32345678-1234-4234-8234-123456789abc',token='42345678-1234-4234-8234-123456789abc';
const nextOp='52345678-1234-4234-8234-123456789abc',nextToken='62345678-1234-4234-8234-123456789abc';
const entry={label,sizeBytes:1234567,modifiedAt:'2026-12-26T12:15:00.000Z',checksum:'present',verification:'not_verified'};
async function open(page:Page){
  let selection=id,otherCandidateCount=0,hold:Promise<void>|undefined;
  let current:unknown=null;
  const writes:{path:string;body:unknown}[]=[];
  await page.route('**/api/v1/budgets',route=>route.fulfill({json:{data:[{key:'a'.repeat(64),name:'Presupuesto ficticio',active:true}],movementContext:context}}));
  await page.route('**/api/v1/backups/status',route=>route.fulfill({json:{data:{availability:'available',complete:true,totalRecognized:1,otherCandidateCount,
    entries:[entry],key:'present_structurally',operation:'not_available_from_web',
    restoration:{available:true,reason:'ready',selections:[{label,archiveSelectionId:selection}]}}}}));
  await page.route('**/api/v1/backups/restore/*',async route=>{
    const path=new URL(route.request().url()).pathname;writes.push({path,body:route.request().postDataJSON()});
    const operationId=selection===id?op:nextOp,reviewToken=selection===id?token:nextToken;
    if(path.endsWith('/preview')){
      const data={operationId,reviewToken,expiresInSeconds:120,archiveSelectionId:selection,scope:'replace_all_actual_and_personal_budget',
        source:{createdAt:'2026-12-26T12:00:00.000Z',sizeBytes:entry.sizeBytes,schemaVersion:4,verification:'authenticated_same_approved_runtime'},
        safetyBackup:'required_verified_before_restore',downtime:'local_api_and_actual'};
      await hold;await route.fulfill({json:{data}}).catch(()=>undefined);
    }else await route.fulfill({status:202,json:{data:{operationId,request:'submitted'}}});
  });
  await page.route('**/api/v1/backups/maintenance-status',route=>route.fulfill({json:{data:current}}));
  await page.goto('/settings');
  const card=page.getByRole('article',{name:'Copias de seguridad y restauración'});
  const check=card.getByRole('button',{name:'Comprobar copias locales'});
  await check.click();
  const review=card.getByRole('button',{name:/Revisar restauración de/u});
  await expect(review).toBeVisible();
  return {card,check,review,writes,fresh:()=>{selection=fresh;},other:()=>{otherCandidateCount=1;},
    status:(value:unknown)=>{current=value;},hold:()=>{let release!:()=>void;hold=new Promise<void>(resolve=>{release=resolve;});return release;}};
}
test.beforeEach(async({request})=>{await request.post(fixture+'/__test__/reset');});
for(const [width,theme] of [[320,'light'],[768,'dark'],[1280,'light']] as const){
  test('restore consent and one-use review remain usable at '+width+' '+theme,async({page})=>{
    await page.setViewportSize({width,height:900});await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});
    const f=await open(page);await f.review.press('Enter');
    const dialog=page.getByRole('alertdialog');
    await expect(dialog.getByText(/datos internos de Actual, también los de autenticación/u)).toBeVisible();
    await expect(dialog.getByText(/No se sustituirán el archivo .env ni la clave de cifrado/u)).toBeVisible();
    await expect(dialog.getByText(/antes se creará y verificará una copia cifrada/iu)).toBeVisible();
    await expect(dialog.getByRole('button',{name:'Cancelar'})).toBeFocused();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.keyboard.press('Escape');
    await expect(f.review).toBeFocused();await expect(f.review).toHaveAttribute('aria-disabled','true');
    await expect(f.card.getByText(/La revisión se cerró sin confirmar/u)).toBeVisible();
    await f.review.press('Enter');expect(f.writes).toHaveLength(1);
    await f.check.click();await expect(f.review).toHaveAttribute('aria-disabled','true');
    f.fresh();await f.check.click();await expect(f.review).toHaveAttribute('aria-disabled','false');
    await f.review.press('Enter');await expect(dialog).toBeVisible();
    f.status({kind:'restore-full',operationId:nextOp,phase:'installing',safetyArchive:'verified',restoredData:'unknown',runtime:'unknown'});
    await dialog.getByRole('button',{name:'Confirmar y restaurar'}).click();
    await expect(f.card.getByText('Sustituyendo los datos locales…')).toBeVisible();
    expect(f.writes.filter(row=>row.path.endsWith('/commit'))).toEqual([{path:'/api/v1/backups/restore/commit',body:{expectedMovementContext:context,reviewToken:nextToken,confirmed:true}}]);
    f.status({kind:'restore-full',operationId:nextOp,phase:'complete',safetyArchive:'verified',restoredData:'installed_verified',runtime:'selection_required'});
    await expect(page.getByRole('button',{name:'Seleccionar presupuesto'})).toBeVisible({timeout:10_000});
  });
}
test('candidate files block restore but preserve recognized inventory',async({page})=>{
  const f=await open(page);f.other();await f.check.click();
  await expect(f.card.getByText(label,{exact:true})).toBeVisible();await expect(f.review).toHaveCount(0);expect(f.writes).toEqual([]);
});
test('moving focus while review is pending never opens consent or submits again',async({page})=>{
  const f=await open(page);const release=f.hold();await f.review.press('Enter');
  await expect.poll(()=>f.writes.length).toBe(1);await f.check.focus();release();
  await expect(f.card.getByText(/La revisión se cerró sin confirmar/u)).toBeVisible();
  await expect(f.check).toBeFocused();await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(f.review).toHaveAttribute('aria-disabled','true');expect(f.writes).toHaveLength(1);
});

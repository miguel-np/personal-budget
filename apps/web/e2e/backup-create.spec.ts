import { expect, test, type Page } from '@playwright/test';

const fixture = process.env.PB_BACKUP_TEST_API ?? 'http://127.0.0.1:3000';
const context = 'c'.repeat(64);
const operationId = '12345678-1234-4234-8234-123456789abc';
const reviewToken = '22345678-1234-4234-8234-123456789abc';
const inventory = { availability:'available', complete:true, totalRecognized:0, otherCandidateCount:0, entries:[], key:'missing', operation:'create_available',creation:{available:true,reason:'ready'} };
const review = {operationId,reviewToken,expiresInSeconds:120,scope:'all_actual_and_personal_budget',key:'will_create',downtime:'local_api_and_actual'};
async function open(page: Page, initial: unknown = inventory) {
  const writes: {path:string;body:unknown}[]=[];
  let current:unknown = null;
  let response=initial;
  let movementContext=context;
  let preview:unknown=review;
  let holdPreview:Promise<void>|undefined;
  let scans=0;
  let lost=false;
  await page.route('**/api/v1/budgets',route=>route.fulfill({json:{data:[{key:'a'.repeat(64),name:'Presupuesto ficticio',active:true}],movementContext}}));
  await page.route('**/api/v1/backups/status',route=>{scans++;return route.fulfill({json:{data:response}});});
  await page.route('**/api/v1/backups/create/*',async route=>{
    const path=new URL(route.request().url()).pathname;
    writes.push({path,body:route.request().postDataJSON()});
    if(path.endsWith('/preview')){await holdPreview;await route.fulfill({json:{data:preview}}).catch(()=>undefined);}
    else if(lost)await route.abort();
    else await route.fulfill({status:202,json:{data:{operationId,request:'submitted'}}});
  });
  await page.route('**/api/v1/backups/maintenance-status',route=>route.fulfill({json:{data:current}}));
  await page.goto('/settings');
  const card=page.getByRole('article',{name:'Copias de seguridad y restauración'});
  await card.getByRole('button',{name:'Comprobar copias locales'}).click();
  return {card,writes,setStatus:(value:unknown)=>{current=value;},lose:()=>{lost=true;},reply:(value:unknown)=>{response=value;},changeContext:()=>{movementContext='d'.repeat(64);},preview:(value:unknown)=>{preview=value;},scans:()=>scans, hold:()=>{let release!:()=>void;holdPreview=new Promise<void>(resolve=>{release=resolve;});return release;}};
}
test.beforeEach(async({request})=>{await request.post(fixture+'/__test__/reset');});
test('explicit review, local cancel and single confirmation follow authentic progress and refresh',async({page})=>{
  const f=await open(page);
  const create=f.card.getByRole('button',{name:'Crear copia cifrada'});
  await create.click();
  const dialog=page.getByRole('alertdialog');
  await expect(dialog.getByText(/todos los presupuestos de Actual/u)).toBeVisible();
  await expect(dialog.getByText(/se creará una clave local/iu)).toBeVisible();
  await expect(dialog.getByText(/No incluye el archivo .env ni la clave de cifrado/u)).toBeVisible();
  await expect(dialog.getByText(/datos internos de Actual, también los de autenticación/u)).toBeVisible();
  await expect(dialog.getByRole('button',{name:'Cancelar'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(create).toBeFocused();
  expect(f.writes).toEqual([{path:'/api/v1/backups/create/preview',body:{expectedMovementContext:context}}]);
  await create.click();
  f.setStatus({operationId,phase:'archiving',archive:'unknown',runtime:'unknown'});
  await dialog.getByRole('button',{name:'Confirmar y crear copia'}).click();
  await expect(page.getByText('Creando la copia cifrada…',{exact:true})).toBeVisible();
  expect(f.writes.filter(item=>item.path.endsWith('/commit'))).toEqual([{path:'/api/v1/backups/create/commit',body:{expectedMovementContext:context,reviewToken,confirmed:true}}]);
  let readinessReads=0;
  await page.route('**/ready',route=>{readinessReads++;return route.fulfill({status:503,json:{status:'maintenance'}});});
  await page.reload();
  await expect(page.getByRole('heading',{name:'Copia de seguridad en curso'})).toBeVisible();
  await expect(page.getByText('Creando la copia cifrada…',{exact:true})).toBeVisible();
  f.setStatus({operationId,phase:'complete',archive:'verified',runtime:'available'});
  await expect(page.getByText('Copia cifrada creada. La aplicación vuelve a estar disponible.',{exact:true})).toBeVisible({timeout:10_000});
  expect(readinessReads).toBe(0);
  await page.unroute('**/ready');
  f.changeContext();
  f.reply({...inventory,key:'present_structurally'});
  await page.getByRole('button',{name:'Volver a la aplicación'}).click();
  await expect(page.getByRole('article',{name:'Copias de seguridad y restauración'})).toBeVisible();
  await expect.poll(f.scans).toBe(2);
  expect(f.writes.filter(item=>item.path.endsWith('/commit'))).toHaveLength(1);
  expect(await page.evaluate(()=>sessionStorage.getItem('pb-backup-operation'))).toBeNull();
});

for (const [width,theme] of [[320,'light'],[320,'dark'],[768,'light'],[768,'dark'],[1280,'light'],[1280,'dark']] as const) {
  test(`review and recovery remain usable at ${width} ${theme}`,async({page})=>{
    await page.setViewportSize({width,height:900});await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});
    const f=await open(page);
    const create=f.card.getByRole('button',{name:'Crear copia cifrada'});
    await expect(create).toBeVisible();
    expect((await create.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await create.press('Enter');
    const dialog=page.getByRole('alertdialog');
    await expect(dialog.getByRole('button',{name:'Cancelar'})).toBeFocused();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const confirm=dialog.getByRole('button',{name:'Confirmar y crear copia'});
    expect((await confirm.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    f.setStatus({operationId,phase:'failed',archive:'verified',runtime:'unknown'});
    await confirm.press('Enter');
    await expect(page.getByText('La copia está creada y verificada. No se ha podido confirmar la recuperación de la aplicación.',{exact:true})).toBeVisible();
    await page.reload();
    await expect(page.getByText('La copia está creada y verificada. No se ha podido confirmar la recuperación de la aplicación.',{exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(f.writes.filter(item=>item.path.endsWith('/commit'))).toHaveLength(1);
  });
}
test('legacy, contradictory and incomplete capability never offers creation',async({page})=>{
  const legacy={...inventory,operation:'not_available_from_web'};
  delete (legacy as Partial<typeof inventory>).creation;
  const f=await open(page,legacy);
  const create=f.card.getByRole('button',{name:'Crear copia cifrada'});
  await expect(create).toHaveCount(0);
  for(const value of [
    {...inventory,creation:{available:false,reason:'ready'}},
    {...inventory,creation:{available:true,reason:'unsupported'}},
    {...inventory,operation:'not_available_from_web'},
    {...inventory,complete:false,totalRecognized:null,otherCandidateCount:null},
    {...inventory,key:'unsafe'},
  ]) {
    f.reply(value);await f.card.getByRole('button',{name:'Comprobar copias locales'}).click();
    await expect(f.card.getByRole('button',{name:'Comprobar copias locales'})).toHaveAttribute('aria-disabled','false');
    await expect(create).toHaveCount(0);
  }
  expect(f.writes).toEqual([]);
});
test('stale budget never submits confirmation',async({page})=>{
  const f=await open(page);
  const create=f.card.getByRole('button',{name:'Crear copia cifrada'});
  await create.click();
  const dialog=page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  f.changeContext();
  await dialog.getByRole('button',{name:'Confirmar y crear copia'}).click();
  await expect(f.card.getByText(/El presupuesto activo ha cambiado/u)).toBeVisible();
  expect(f.writes.filter(item=>item.path.endsWith('/commit'))).toHaveLength(0);
});
test('lost response and mismatched or malformed status cannot authorize a repeated submission',async({page})=>{
  const f=await open(page);
  f.lose();
  f.setStatus({operationId:'32345678-1234-4234-8234-123456789abc',phase:'complete',archive:'verified',runtime:'available'});
  await f.card.getByRole('button',{name:'Crear copia cifrada'}).click();
  await page.getByRole('button',{name:'Confirmar y crear copia'}).click();
  await expect(f.card.getByText(/No se ha podido confirmar si se inició/u)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/No se ha podido confirmar si se inició/u)).toBeVisible();
  await expect(page.getByRole('button',{name:'Crear copia cifrada'})).toHaveCount(0);
  await page.getByRole('button',{name:'Comprobar si se puede iniciar una nueva copia'}).click();
  await expect(page.getByText(/No se ha confirmado que sea seguro/u)).toBeVisible();
  f.setStatus({operationId,phase:['complete'],archive:'verified',runtime:'available'});
  await page.getByRole('button',{name:'Comprobar estado'}).click();
  await expect(page.getByText(/No se ha podido confirmar si se inició/u)).toBeVisible();
  expect(f.writes.filter(item=>item.path.endsWith('/commit'))).toHaveLength(1);
  const stored=await page.evaluate(()=>Object.fromEntries(Object.entries(sessionStorage)));
  expect(stored['pb-backup-operation']).toBe(operationId);
  expect(JSON.stringify(stored)).not.toContain(reviewToken);
  f.setStatus(null);
  await page.getByRole('button',{name:'Comprobar si se puede iniciar una nueva copia'}).click();
  await expect(page.getByRole('article',{name:'Copias de seguridad y restauración'})).toBeVisible();
  expect(f.writes.filter(item=>item.path.endsWith('/commit'))).toHaveLength(1);
  expect(await page.evaluate(()=>sessionStorage.getItem('pb-backup-operation'))).toBeNull();
});
test('malformed preview never opens dialog and requires a new inventory check',async({page})=>{
  const f=await open(page);
  f.preview({...review,reviewToken:operationId});
  await f.card.getByRole('button',{name:'Crear copia cifrada'}).click();
  await expect(f.card.getByText(/No se pudo confirmar la revisión/u)).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(f.card.getByRole('button',{name:'Crear copia cifrada'})).toHaveCount(0);
  expect(f.writes).toHaveLength(1);
});
test('delayed preview does not open a dialog after deliberate focus movement',async({page})=>{
  const f=await open(page);
  const release=f.hold();
  const create=f.card.getByRole('button',{name:'Crear copia cifrada'});
  await create.click();
  await expect.poll(()=>f.writes.length).toBe(1);
  const check=f.card.getByRole('button',{name:'Comprobar copias locales'});
  await check.focus();
  release();
  await expect(create).toHaveAttribute('aria-disabled','false');
  await expect(check).toBeFocused();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(f.writes).toHaveLength(1);
});


test('navigation preserves current operation and never replays confirmation',async({page})=>{
  const f=await open(page);
  f.setStatus({operationId,phase:'draining',archive:'not-started',runtime:'unknown'});
  await f.card.getByRole('button',{name:'Crear copia cifrada'}).click();
  await page.getByRole('button',{name:'Confirmar y crear copia'}).click();
  await expect(f.card.getByText('Terminando las operaciones en curso…',{exact:true})).toBeVisible();
  await page.getByRole('navigation',{name:'Secciones de la aplicación'}).getByRole('link',{name:'Movimientos',exact:true}).click();
  await expect(page).toHaveURL(/\/movements$/u);
  f.setStatus({operationId,phase:'archiving',archive:'unknown',runtime:'unknown'});
  await page.getByRole('navigation',{name:'Secciones de la aplicación'}).getByRole('link',{name:'Configuración',exact:true}).click();
  await expect(page.getByRole('article',{name:'Copias de seguridad y restauración'}).getByText('Creando la copia cifrada…',{exact:true})).toBeVisible();
  expect(f.writes.filter(item=>item.path.endsWith('/commit'))).toHaveLength(1);
});
test('new tab during exact parent maintenance can observe current operation without a saved marker',async({page})=>{
  const writes:string[]=[];
  let current:unknown={operationId,phase:'archiving',archive:'unknown',runtime:'unknown'};
  await page.route('**/api/**',route=>{
    if(route.request().method()!=='GET')writes.push(route.request().url());
    return route.fulfill({status:503,json:{error:{code:'MAINTENANCE_PENDING',message:'Mantenimiento'}}});
  });
  await page.route('**/ready',route=>route.fulfill({status:503,json:{error:{code:'MAINTENANCE_PENDING',message:'Mantenimiento'}}}));
  await page.route('**/api/v1/backups/maintenance-status',route=>route.fulfill({json:{data:current}}));
  await page.goto('/settings');
  await expect(page.getByRole('heading',{name:'Copia de seguridad en curso'})).toBeVisible();
  await expect(page.getByText('Creando la copia cifrada…',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>sessionStorage.getItem('pb-backup-operation'))).toBe(operationId);
  current={operationId,phase:'complete',archive:'verified',runtime:'available'};
  await expect(page.getByText('Copia cifrada creada. La aplicación vuelve a estar disponible.',{exact:true})).toBeVisible();
  expect(writes).toEqual([]);
});
test('exact maintenance with unavailable status blocks setup and allows explicit read-only check',async({page})=>{
  let status:unknown=null;
  let reads=0;
  await page.route('**/ready',route=>route.fulfill({status:503,json:{error:{code:'MAINTENANCE_PENDING',message:'Mantenimiento'}}}));
  await page.route('**/api/v1/backups/maintenance-status',route=>{reads++;return route.fulfill({json:{data:status}});});
  await page.goto('/settings');
  await expect(page.getByRole('heading',{name:'Estado de la copia de seguridad'})).toBeVisible();
  expect(await page.evaluate(()=>sessionStorage.getItem('pb-backup-operation'))).toBeNull();
  expect(reads).toBe(1);
  status={operationId,phase:'archiving',archive:'unknown',runtime:'unknown'};
  await page.getByRole('button',{name:'Comprobar estado'}).click();
  await expect(page.getByText('Creando la copia cifrada…',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>sessionStorage.getItem('pb-backup-operation'))).toBe(operationId);
});
test('unrelated readiness failure never reads parent maintenance status',async({page})=>{
  let reads=0;
  await page.route('**/ready',route=>route.fulfill({status:503,json:{error:{code:'UNAVAILABLE',message:'No disponible'}}}));
  await page.route('**/api/v1/backups/maintenance-status',route=>{reads++;return route.fulfill({json:{data:null}});});
  await page.goto('/setup');
  await expect(page.getByRole('heading',{name:'Configuración inicial'})).toBeVisible();
  expect(reads).toBe(0);
});
test('expired review requires a new inventory check and sends no commit',async({page})=>{
  const f=await open(page);
  await page.clock.install();
  await f.card.getByRole('button',{name:'Crear copia cifrada'}).click();
  const dialog=page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await page.clock.fastForward(121_000);
  await dialog.getByRole('button',{name:'Confirmar y crear copia'}).click();
  await expect(f.card.getByText(/No se pudo confirmar la revisión/u)).toBeVisible();
  await expect(f.card.getByRole('button',{name:'Crear copia cifrada'})).toHaveCount(0);
  expect(f.writes.filter(item=>item.path.endsWith('/commit'))).toHaveLength(0);
});

test('automatic return waits for selector settlement and malformed current context cannot enable creation',async({page})=>{
  await page.addInitScript(()=>sessionStorage.setItem('pb-backup-refresh-inventory','true'));
  let reads=0,scans=0,release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  const valid={data:[{key:'a'.repeat(64),name:'Presupuesto ficticio',active:true}],movementContext:context};
  await page.route('**/api/v1/budgets',async route=>{
    reads++;
    if(reads===1)return route.fulfill({json:valid});
    if(reads===2){await held;return route.fulfill({json:{data:[{key:'invalid',name:'Presupuesto ficticio',active:true}]}});}
    return route.fulfill({json:{data:valid.data,movementContext:'invalid'}});
  });
  await page.route('**/api/v1/backups/status',route=>{scans++;return route.fulfill({json:{data:inventory}});});
  await page.goto('/settings');
  const card=page.getByRole('article',{name:'Copias de seguridad y restauración'});
  await expect(page.getByText('Consultando presupuestos locales…',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>sessionStorage.getItem('pb-backup-refresh-inventory'))).toBe('true');
  expect(scans).toBe(0);
  release();
  await expect(card.getByText(/El presupuesto activo ha cambiado o no se puede comprobar/u)).toBeVisible();
  expect(scans).toBe(0);
  await expect(card.getByRole('button',{name:'Crear copia cifrada'})).toHaveCount(0);
});
test('explicit inventory check supersedes pending automatic refresh without a second check',async({page})=>{
  await page.addInitScript(()=>sessionStorage.setItem('pb-backup-refresh-inventory','true'));
  let reads=0,scans=0,release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  const valid={data:[{key:'a'.repeat(64),name:'Presupuesto ficticio',active:true}],movementContext:context};
  await page.route('**/api/v1/budgets',async route=>{
    if(++reads===2)await held;
    return route.fulfill({json:valid});
  });
  await page.route('**/api/v1/backups/status',route=>{scans++;return route.fulfill({json:{data:inventory}});});
  await page.goto('/settings');
  const card=page.getByRole('article',{name:'Copias de seguridad y restauración'});
  await expect(page.getByText('Consultando presupuestos locales…',{exact:true})).toBeVisible();
  await card.getByRole('button',{name:'Comprobar copias locales'}).click();
  await expect(card.getByRole('button',{name:'Crear copia cifrada'})).toBeVisible();
  expect(await page.evaluate(()=>sessionStorage.getItem('pb-backup-refresh-inventory'))).toBeNull();
  release();
  await expect(page.getByText('Presupuesto ficticio',{exact:true}).first()).toBeVisible();
  expect(scans).toBe(1);
});

test('shows local expiry and confirms only the selected deletion', async ({page})=>{
  const label='personal-budget-'+new Date().toISOString().replaceAll(/[-:]/gu,'').replace(/\.\d{3}Z$/u,'Z')+'-'+operationId+'.tar.gz.enc';
  const entry={label,sizeBytes:123,modifiedAt:new Date().toISOString(),checksum:'present',verification:'not_verified'};
  const managed={...inventory,key:'present_structurally',management:true,restoration:true,totalRecognized:1,entries:[entry]};
  const f=await open(page,managed);
  const deletions:unknown[]=[];
  await page.route('**/api/v1/backups/delete',route=>{
    deletions.push(route.request().postDataJSON());
    f.reply({...managed,totalRecognized:0,entries:[]});
    return route.fulfill({status:204});
  });
  const button=f.card.getByRole('button',{name:'Borrar copia '+label});
  const dialog=page.getByRole('alertdialog');
  await expect(f.card.getByText(/se borra al cumplir 15 días/u)).toBeVisible();
  await expect(f.card.getByText('Borrado automático',{exact:true})).toBeVisible();
  await button.click();
  await expect(dialog.getByText(label,{exact:false})).toBeVisible();
  await dialog.getByRole('button',{name:'Cancelar'}).click();
  expect(deletions).toHaveLength(0);
  await button.click();
  await dialog.getByRole('button',{name:'Borrar copia',exact:true}).click();
  await expect(f.card.getByText('Copia cifrada borrada.')).toBeVisible();
  await expect(button).toHaveCount(0);
  expect(deletions).toEqual([{label,sizeBytes:123,modifiedAt:entry.modifiedAt,confirmed:true,expectedMovementContext:context}]);
});

test('restore confirmation uses its own review and reports verified completion', async ({page})=>{
  const label='personal-budget-'+new Date().toISOString().replaceAll(/[-:]/gu,'').replace(/\.\d{3}Z$/u,'Z')+'-'+operationId+'.tar.gz.enc';
  const entry={label,sizeBytes:123,modifiedAt:new Date().toISOString(),checksum:'present',verification:'not_verified'};
  const f=await open(page,{...inventory,key:'present_structurally',management:true,restoration:true,totalRecognized:1,entries:[entry]});
  const restoreWrites:unknown[]=[];
  await page.route('**/api/v1/backups/restore/*',async route=>{
    const action=new URL(route.request().url()).pathname.split('/').at(-1);
    restoreWrites.push([action,route.request().postDataJSON()]);
    if(action==='preview')await route.fulfill({json:{data:{...review,key:'existing'}}});
    else {
      f.setStatus({operationId,phase:'complete',archive:'verified',runtime:'available',restore:'verified'});
      await route.fulfill({status:202,json:{data:{operationId,request:'submitted'}}});
    }
  });
  await f.card.getByRole('button',{name:'Restaurar copia '+label}).click();
  const dialog=page.getByRole('alertdialog');
  await expect(dialog.getByText(/copia cifrada de los datos actuales/u)).toBeVisible();
  await dialog.getByRole('button',{name:'Confirmar y restaurar'}).click();
  await expect(page.getByText('Copia restaurada. La copia cifrada previa está disponible en Ajustes.',{exact:true})).toBeVisible({timeout:15_000});
  expect(f.writes).toEqual([]);
  expect(restoreWrites).toEqual([
    ['preview',{expectedMovementContext:context,archive:{label,sizeBytes:123,modifiedAt:entry.modifiedAt}}],
    ['commit',{expectedMovementContext:context,reviewToken,confirmed:true}],
  ]);
});

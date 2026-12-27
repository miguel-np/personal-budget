import { expect, test } from '@playwright/test';
const key='a'.repeat(64), pendingKey='b'.repeat(64), movement='c'.repeat(64);
const name='Mi presupuesto existente', token='11111111-1111-4111-8111-111111111111';
for(const width of [320,1280]) {
  for(const colorScheme of ['light','dark'] as const) {
    test('opens a verified existing budget from setup only after explicit review '+width+'/'+colorScheme,async({page})=>{
      await page.setViewportSize({width,height:800});
      await page.emulateMedia({colorScheme});
      let connected=false,previews=0,commits=0;
      await page.route('**/api/v1/budgets',route=>route.fulfill({json:connected?{data:[{key,name,active:true}],movementContext:movement}:{data:[]}}));
      await page.route('**/api/v1/budgets/existing',route=>{
        if(route.request().method()==='GET') return route.fulfill({json:{data:[{key,name,encrypted:false},{key:pendingKey,name:'Protegido',encrypted:true}]}});
        commits++;expect(route.request().postDataJSON()).toEqual({key,reviewToken:token,confirmed:true});
        connected=true;return route.fulfill({status:201,json:{data:{key,name,active:true},movementContext:movement}});
      });
      await page.route('**/api/v1/budgets/existing/preview',route=>{
        previews++;expect(route.request().postDataJSON()).toEqual({key});
        return route.fulfill({json:{data:{key,name,reviewToken:token}}});
      });
      await page.route('**/api/v1/preferences/app',route=>route.fulfill({json:{data:{theme:'system',locale:'es-ES',setupCompleted:false,analysisHistoryMonths:12}}}));
      await page.goto('/setup');
      await expect(page.getByRole('heading',{name:'Usa un presupuesto existente'})).toBeVisible();
      const select=page.getByLabel('Presupuesto disponible');
      await expect(select).toHaveValue('');
      await expect(select.locator('option',{hasText:'Protegido'})).toBeDisabled();
      await expect(page.getByRole('button',{name:'Revisar conexión'})).toBeDisabled();
      await expect(page.getByRole('button',{name:'Revisar creación'})).toHaveCount(0);
      expect(previews).toBe(0);expect(commits).toBe(0);
      await select.selectOption(key);
      await page.getByRole('button',{name:'Revisar conexión'}).press('Enter');
      await expect(page.getByRole('heading',{name:'Revisa el presupuesto que vas a abrir'})).toBeFocused();
      await expect(page.getByText(name,{exact:true})).toBeVisible();
      expect(previews).toBe(1);expect(commits).toBe(0);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole('button',{name:'Abrir este presupuesto'}).press('Enter');
      await expect(page.getByRole('heading',{name:'Tu primer resumen'})).toBeVisible();
      expect(commits).toBe(1);
    });
  }
}
test('uncertain connection never retries and pending status blocks opening',async({page})=>{
  let writes=0;
  await page.route('**/api/v1/budgets',route=>route.fulfill({json:writes?{data:[{key,name,active:true}],movementContext:movement,creationPending:true}:{data:[]}}));
  await page.route('**/api/v1/budgets/existing',route=>{
    if(route.request().method()==='GET') return route.fulfill({json:{data:[{key,name,encrypted:false}]}});
    writes++;return route.fulfill({status:502,json:{error:{code:'BUDGET_CONNECTION_UNCERTAIN'}}});
  });
  await page.route('**/api/v1/budgets/existing/preview',route=>route.fulfill({json:{data:{key,name,reviewToken:token}}}));
  await page.goto('/setup');
  await page.getByLabel('Presupuesto disponible').selectOption(key);
  await page.getByRole('button',{name:'Revisar conexión'}).click();
  await page.getByRole('button',{name:'Abrir este presupuesto'}).click();
  await expect(page.getByRole('button',{name:'Consultar estado'})).toBeFocused();
  await page.getByRole('button',{name:'Consultar estado'}).press('Enter');
  await expect(page.getByRole('button',{name:'Consultar estado'})).toBeVisible();
  expect(writes).toBe(1);
  await expect(page.getByRole('button',{name:'Abrir este presupuesto'})).toHaveCount(0);
});
test('stale preview is recoverable without a second automatic request',async({page})=>{
  let writes=0,previews=0;
  await page.route('**/api/v1/budgets',route=>route.fulfill({json:{data:[]}}));
  await page.route('**/api/v1/budgets/existing',route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{data:[{key,name,encrypted:false}]}});
    writes++;return route.fulfill({status:409,json:{error:{code:'BUDGET_CONNECTION_REVIEW_REQUIRED'}}});
  });
  await page.route('**/api/v1/budgets/existing/preview',route=>{previews++;return route.fulfill({json:{data:{key,name,reviewToken:token}}})});
  await page.goto('/setup');
  await page.getByLabel('Presupuesto disponible').selectOption(key);
  await page.getByRole('button',{name:'Revisar conexión'}).click();
  await page.getByRole('button',{name:'Abrir este presupuesto'}).click();
  await expect(page.getByRole('alert')).toContainText('La revisión ha cambiado');
  await expect(page.getByRole('button',{name:'Abrir este presupuesto'})).toHaveCount(0);
  expect(writes).toBe(1);expect(previews).toBe(1);
  await expect(page.getByLabel('Presupuesto disponible')).toBeFocused();
});

test('cancelling review restores selection focus and repeated confirmation sends once',async({page})=>{
  let writes=0,previews=0,connected=false;
  await page.route('**/api/v1/budgets',route=>route.fulfill({json:connected?{data:[{key,name,active:true}],movementContext:movement}:{data:[]}}));
  await page.route('**/api/v1/budgets/existing',async route=>{
    if(route.request().method()==='GET')return route.fulfill({json:{data:[{key,name,encrypted:false}]}});
    writes++;
    await new Promise(resolve=>setTimeout(resolve,300));
    connected=true;
    return route.fulfill({status:201,json:{data:{key,name,active:true},movementContext:movement}});
  });
  await page.route('**/api/v1/budgets/existing/preview',route=>{
    previews++;return route.fulfill({json:{data:{key,name,reviewToken:token}}});
  });
  await page.route('**/api/v1/preferences/app',route=>route.fulfill({json:{data:{theme:'system',locale:'es-ES',setupCompleted:false,analysisHistoryMonths:12}}}));
  await page.goto('/setup');
  const select=page.getByLabel('Presupuesto disponible');
  await select.selectOption(key);
  await page.getByRole('button',{name:'Revisar conexión'}).click();
  await page.getByRole('button',{name:'Cambiar presupuesto'}).press('Enter');
  await expect(select).toBeFocused();
  expect(writes).toBe(0);
  await page.getByRole('button',{name:'Revisar conexión'}).press('Enter');
  const button=page.getByRole('button',{name:'Abrir este presupuesto'});
  await button.evaluate((element: HTMLButtonElement)=>{element.click();element.click()});
  await expect(page.getByRole('heading',{name:'Tu primer resumen'})).toBeVisible();
  expect(writes).toBe(1);expect(previews).toBe(2);
});
test('a fresh browser reload requires explicit local activation after successful attachment',async({page})=>{
  let writes=0;
  await page.route('**/api/v1/budgets',route=>route.fulfill({json:{data:[{key,name,active:writes===1}],...(writes?{movementContext:movement}:{})}}));
  await page.route('**/api/v1/budgets/active',route=>{writes++;return route.fulfill({json:{data:{key,name,active:true}}})});
  await page.route('**/api/v1/preferences/app',route=>route.fulfill({json:{data:{theme:'system',locale:'es-ES',setupCompleted:false,analysisHistoryMonths:12}}}));
  await page.goto('/setup');
  await expect(page.getByLabel('Presupuesto local')).toHaveValue(key);
  expect(writes).toBe(0);
  await page.getByRole('button',{name:'Activar presupuesto'}).press('Enter');
  await expect(page.getByRole('heading',{name:'Tu primer resumen'})).toBeVisible();
  expect(writes).toBe(1);
});

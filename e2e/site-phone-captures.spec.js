import {test,expect} from '@playwright/test';
import {randomUUID} from 'node:crypto';

async function register(context,name,birth_date='1990-01-01'){
  const response=await context.request.post('/api/auth/register',{data:{birth_date,name,username:`demo_${randomUUID().slice(0,8)}`,password:'Fixture account for the site preview.'}});
  expect(response.status()).toBe(201);
  return (await response.json()).user;
}
async function post(context,path,data={}){
  const response=await context.request.post('/api'+path,{data});
  expect(response.ok(),await response.text()).toBe(true);
  return response.json();
}
async function screenshot(page,name){
  await page.evaluate(()=>document.fonts.ready);
  const bytes=await page.screenshot({type:'jpeg',quality:80,scale:'css',animations:'disabled'});
  const base64=bytes.toString('base64');
  const chunks=base64.match(/.{1,4800}/g);
  for(const [index,chunk] of chunks.entries())console.log(`CHURP_CAPTURE ${name} ${index} ${chunks.length} ${chunk}`);
}
test('captures Churp with sample conversations in a phone viewport',async({page,browser},info)=>{
  test.setTimeout(80000);
  const parent=page.context();
  const adult=await register(parent,'Morgan');
  const tree=(await post(parent,'/communities',{name:'Maplewood School'})).community;
  const branch=(await post(parent,`/communities/${tree.id}/subcommunities`,{name:'After-school clubs'})).subcommunity;
  const announcements=(await post(parent,`/communities/${tree.id}/circles`,{name:'School announcements'})).group;
  expect((await parent.request.patch(`/api/groups/${announcements.id}/membership`,{data:{pinned:true}})).ok()).toBe(true);
  const nest=(await post(parent,`/communities/${tree.id}/circles`,{name:'Garden Club',subcommunity_id:branch.id})).group;
  await post(parent,`/communities/${tree.id}/circles`,{name:'Art Club',subcommunity_id:branch.id});
  await page.goto(`/?community=${tree.id}`);
  const branchToggle=page.getByRole('button',{name:'Open Branch After-school clubs',exact:true});
  if(await branchToggle.getAttribute('aria-expanded')!=='true')await branchToggle.click();
  await expect(page.getByRole('button',{name:'Open Nest Garden Club',exact:true})).toBeVisible();
  await screenshot(page,'tree');

  await page.goto(`/?community=${tree.id}&group=${nest.id}`);
  await page.getByRole('textbox',{name:'Write a message',exact:true}).fill('The garden beds are ready. Pick a day for our first planting session!');
  await page.getByRole('button',{name:'Send message',exact:true}).click();
  await expect(page.getByText('The garden beds are ready.',{exact:false})).toBeVisible();
  await page.getByRole('button',{name:'Add to chat',exact:true}).click();
  await page.getByRole('button',{name:'Poll',exact:true}).click();
  const modal=page.getByRole('dialog');
  await modal.getByRole('textbox',{name:'Poll title',exact:true}).fill('Planting day');
  await modal.getByRole('textbox',{name:'Question 1',exact:true}).fill('What day works for you?');
  await modal.getByRole('textbox',{name:'Question 1, option 1',exact:true}).fill('Saturday morning');
  await modal.getByRole('textbox',{name:'Question 1, option 2',exact:true}).fill('Sunday afternoon');
  await modal.getByRole('button',{name:'Send poll',exact:true}).click();
  await expect(modal).toHaveCount(0);
  await page.getByRole('button',{name:/Open poll: Planting day/}).click();
  await expect(modal.getByRole('heading',{name:'What day works for you?',exact:true})).toBeVisible();
  await screenshot(page,'poll');
  await modal.getByRole('button',{name:'Close dialog',exact:true}).click();

  await page.getByRole('button',{name:'Add to chat',exact:true}).click();
  await page.getByRole('button',{name:'Document',exact:true}).click();
  await modal.getByLabel('Title',{exact:true}).fill('Garden Club checklist');
  await modal.getByRole('textbox',{name:'Document',exact:true}).fill('Bring gloves, a water bottle, and seeds for the raised beds.');
  await modal.getByRole('button',{name:'Share document',exact:true}).click();
  await expect(modal).toHaveCount(0);
  await page.getByRole('button',{name:'Open shared items',exact:true}).click();
  await expect(modal.getByRole('button',{name:/^Documents/})).toBeVisible();
  await screenshot(page,'shared');

  const child=await browser.newContext({...info.project.use,baseURL:'http://127.0.0.1:3101'});
  const organizer=await browser.newContext({...info.project.use,baseURL:'http://127.0.0.1:3101'});
  try {
    const youth=await register(child,'Riley','2012-04-15');
    await register(organizer,'Casey');
    const {code}=await post(parent,'/family/codes');
    await post(child,'/family/claim',{code});
    const family=await(await parent.request.get('/api/family')).json();
    const link=family.links.find(record=>record.child_id===youth.id);
    await post(parent,`/family/links/${link.id}/confirm`,{confirm_parent:true});
    for(const context of [child,organizer]){
      const invite=await post(parent,'/invitations',{community_id:tree.id});
      await post(context,'/invitations/accept',{token:invite.code});
    }
    const conversation=(await post(organizer,'/private/conversations',{user_id:youth.id})).conversation;
    const organizerPage=await organizer.newPage();
    await organizerPage.goto(`/?conversation=${conversation.id}`);
    await organizerPage.getByRole('textbox',{name:'Write a private message',exact:true}).fill('Hi Riley! Would you like to help plant sunflowers at Garden Club this weekend?');
    await organizerPage.getByRole('button',{name:'Send private message',exact:true}).click();
    await expect(organizerPage.getByText('Awaiting parent approval',{exact:true})).toBeVisible();
    await page.goto(`/?community=${tree.id}`);
    await page.getByRole('button',{name:'Edit your profile',exact:true}).click();
    await page.getByRole('button',{name:'Family & youth protection',exact:true}).click();
    await page.getByRole('button',{name:'Review conversation',exact:true}).click();
    await expect(page.getByRole('button',{name:'Approve conversation',exact:true})).toBeEnabled();
    await expect(page.getByText(/Hi Riley!/)).toBeVisible();
    await screenshot(page,'review');
  } finally { await child.close();await organizer.close(); }
});

import {test,expect} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import pngjs from 'pngjs';
const sampleImage=pngjs.PNG.sync.write(new pngjs.PNG({width:2,height:2}));

test('documents, sheets, shared links, today and pet preferences',async({page},info)=>{
  test.setTimeout(70000);
  if (info.project.name === 'iphone-webkit') {
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add('churp-native', 'churp-ios'));
    });
  }
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const registered=await page.request.post('/api/auth/register',{data:{birth_date:'1990-01-01',username:`docs_${randomUUID().slice(0,8)}`,first_name:'Document',last_name:'Tester',display_name:'Document tester',email:'document-tester@example.test',password:'Browser document testing!'}});expect(registered.status()).toBe(201);
  const tree=(await(await page.request.post('/api/communities',{data:{name:'Shared Tree'}})).json()).community;
  const nest=(await(await page.request.post(`/api/communities/${tree.id}/circles`,{data:{name:'Planning Nest'}})).json()).group;
  await page.goto(`/?community=${tree.id}&group=${nest.id}`);
  await expect(page.getByRole('navigation',{name:'Main navigation'})).toBeHidden();
  await expect(page.getByRole('button',{name:'Edit your profile'})).toBeHidden();
  await expect(page.getByRole('button',{name:'Send message',exact:true})).toBeHidden();
  await expect(page.getByRole('button',{name:'Open Nest calendar',exact:true})).toBeHidden();
  await page.getByRole('button',{name:'Add to chat',exact:true}).click();
  await expect(page.getByRole('button',{name:'Members',exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Add to chat',exact:true}).click();await page.getByRole('button',{name:'Document',exact:true}).click();
  let d=page.getByRole('dialog');await d.getByLabel('Title',{exact:true}).fill('Weekend plan');await d.getByRole('textbox',{name:'Document',exact:true}).fill('Bring lunch and a blanket.');await d.getByRole('button',{name:'Share document',exact:true}).click();await expect(d).toHaveCount(0);
  await page.getByRole('button',{name:/Weekend plan Shared document/}).click();d=page.getByRole('dialog');await expect(d.getByRole('textbox',{name:'Document',exact:true})).toHaveValue('Bring lunch and a blanket.');await d.getByRole('textbox',{name:'Document',exact:true}).fill('Bring lunch, a blanket, and water.');await d.getByRole('button',{name:'Save changes',exact:true}).click();await expect(d.getByRole('status')).toHaveText('Saved.');await d.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Add to chat',exact:true}).click();await page.getByRole('button',{name:'Sheet',exact:true}).click();d=page.getByRole('dialog');await d.getByLabel('Title',{exact:true}).fill('Packing list');await d.getByLabel('Row 1, column 1',{exact:true}).fill('Item');await d.getByLabel('Row 2, column 1',{exact:true}).fill('Water');
  await d.getByRole('button',{name:'Add column',exact:true}).click();await expect(d.getByLabel('Row 1, column 4',{exact:true})).toBeVisible();await d.getByRole('button',{name:'Add row',exact:true}).click();await expect(d.getByLabel('Row 4, column 1',{exact:true})).toBeVisible();
  page.once('dialog',dialog=>dialog.dismiss());await d.getByRole('button',{name:'Delete row 4',exact:true}).click();await expect(d.getByLabel('Row 4, column 1',{exact:true})).toBeVisible();
  page.once('dialog',dialog=>dialog.accept());await d.getByRole('button',{name:'Delete row 4',exact:true}).click();await expect(d.getByLabel('Row 4, column 1',{exact:true})).toHaveCount(0);
  page.once('dialog',dialog=>dialog.dismiss());await d.getByRole('button',{name:'Delete column 4',exact:true}).click();await expect(d.getByLabel('Row 1, column 4',{exact:true})).toBeVisible();
  page.once('dialog',dialog=>dialog.accept());await d.getByRole('button',{name:'Delete column 4',exact:true}).click();await expect(d.getByLabel('Row 1, column 4',{exact:true})).toHaveCount(0);
  await page.screenshot({path:info.outputPath('shared-sheet.png'),fullPage:true});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBeTruthy();
  await d.getByRole('button',{name:'Share sheet',exact:true}).click();await expect(d).toHaveCount(0);await page.reload();await page.getByRole('button',{name:/Packing list Shared sheet/}).click();d=page.getByRole('dialog');await expect(d.getByLabel('Row 2, column 1',{exact:true})).toHaveValue('Water');await d.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('textbox',{name:'Write a message',exact:true}).fill('Read https://example.org/plans.');await page.getByRole('button',{name:'Send message',exact:true}).click();await page.getByRole('button',{name:'Open shared items',exact:true}).click();d=page.getByRole('dialog');await d.getByRole('button',{name:/^Links/}).click();await expect(d.getByRole('link',{name:'https://example.org/plans',exact:true})).toBeVisible();await d.getByRole('button',{name:'All shared items',exact:true}).click();await d.getByRole('button',{name:/^Sheets/}).click();await d.getByRole('button',{name:/Packing list Shared sheet/}).click();await expect(page.getByRole('dialog')).toHaveCount(1);await expect(page.getByLabel('Row 2, column 1',{exact:true})).toHaveValue('Water');await page.getByRole('button',{name:'Close',exact:true}).click();await page.getByRole('button',{name:'Close dialog',exact:true}).click();
  await page.getByRole('button',{name:'Planning Nest',exact:true}).click();
  await page.getByRole('button',{name:'Open Nest calendar',exact:true}).click();await expect(page.locator('[aria-current="date"]')).toHaveCount(1);await expect(page.locator('[aria-current="date"]')).toHaveClass(/calendar-today/);await page.getByRole('button',{name:'Close dialog',exact:true}).click();
  await page.getByRole('button',{name:'Back to Tree',exact:true}).click();
  await expect(page.getByRole('navigation',{name:'Main navigation'})).toBeVisible();
  await page.getByRole('button',{name:'Edit your profile',exact:true}).click();await page.getByRole('button',{name:'My pet',exact:true}).click();await page.getByRole('checkbox',{name:'Animate My Pet',exact:true}).uncheck();await expect.poll(async()=>(await(await page.request.get('/api/me')).json()).user.pet_animations).toBe(false);
  const layout=await page.locator('.pet-animation-setting').evaluate(label=>{
    const [checkbox,text]=[...label.children].map(node=>node.getBoundingClientRect());
    return {gap:text.left-checkbox.right,within:text.right<=label.closest('.modal').getBoundingClientRect().right};
  });
  expect(layout.gap).toBeGreaterThanOrEqual(0);
  expect(layout.gap).toBeLessThan(20);
  expect(layout.within).toBe(true);
  await page.getByRole('button',{name:'Close dialog',exact:true}).click();
  await page.goto(`/?community=${tree.id}&group=${nest.id}`);
  await expect(page.locator('.chat-layout')).toHaveCSS('animation-name','none');
  await verifyImageViewer(page, '.chat-bottom .composer input[accept="image/*"]', 'Send message', 'nest-photo.png');
  await expect(page.locator('.chat-bottom .send-button')).toHaveAttribute('aria-busy','false');
  const tallHistory=Array.from({length:40},(_, index)=>`Earlier message line ${index+1}`).join('\n');
  const draft=page.getByRole('textbox',{name:'Write a message',exact:true});
  await draft.fill(tallHistory);
  await page.getByRole('button',{name:'Send message',exact:true}).click();
  await expect(page.getByText('Earlier message line 1',{exact:false})).toBeVisible();
  await expect(page.locator('.chat-bottom .send-button')).toHaveAttribute('aria-busy','false');
  await draft.fill('Hello 😊 world');
  await expect(page.getByRole('button',{name:'Add emoji',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Send message',exact:true}).click();
  await expect(page.locator('.message-bubble').filter({hasText:'Hello 😊 world'})).toBeInViewport();
  await page.reload();
  const latestNestMessage=page.locator('.message-bubble').filter({hasText:'Hello 😊 world'});
  await expectAtLatest(page.locator('.conversation'), latestNestMessage);
  await page.locator('.conversation').evaluate(el=>{el.scrollTop-=200;});
  await expectAtLatest(page.locator('.conversation'), latestNestMessage);
  await expectChatGeometry(page, '.chat-panel', '.conversation', '.chat-bottom');
  const nestItem=page.locator('.conversation .message').filter({hasText:'Hello 😊 world'});
  for(const choice of ['Heart','Thumbs up']){
    await nestItem.press('Enter');
    const options=page.getByRole('dialog',{name:'Message options'});
    await options.getByRole('button',{name:`React with ${choice}`,exact:true}).click();
    await expect(options).toHaveCount(0);
    await expect(nestItem.getByRole('button',{name:choice==='Heart'?/^❤️:/:/^👍:/})).toBeVisible();
  }
  const positions=await nestItem.evaluate(el=>{
    const bubble=el.querySelector('.message-bubble').getBoundingClientRect();
    const [first,latest]=[...el.querySelectorAll('.reaction-chip')].map(chip=>chip.getBoundingClientRect());
    return {order:first.left<latest.left,overlap:(bubble.bottom-latest.top)/latest.height};
  });
  expect(positions.order).toBe(true);
  expect(positions.overlap).toBeCloseTo(0.1,1);
  await page.getByRole('button',{name:'Back to Tree',exact:true}).click();
  await page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name:'Messages',exact:true}).click();
  let releaseHistory;
  const historyGate=new Promise(resolve=>{releaseHistory=resolve;});
  const delayHistory=async route=>{await historyGate;await route.continue();};
  await page.route(/\/api\/private\/conversations\/[^/]+\/messages$/,delayHistory);
  await page.getByRole('button',{name:/Notes to self/}).click();
  try {
    await expect(page.getByText('Loading conversation…',{exact:true})).toBeVisible();
  } finally {
    releaseHistory();
  }
  await expect(page.getByText('Loading conversation…',{exact:true})).toHaveCount(0);
  await page.unroute(/\/api\/private\/conversations\/[^/]+\/messages$/,delayHistory);
  await expect(page.getByRole('navigation',{name:'Main navigation'})).toBeHidden();
  await expect(page.getByRole('button',{name:'Send private message',exact:true})).toBeHidden();
  await page.getByRole('button',{name:'Add to private chat',exact:true}).click();
  await expect(page.getByRole('button',{name:'Attach private files',exact:true})).toBeVisible();
  const privateDraft=page.getByRole('textbox',{name:'Write a private message',exact:true});
  await privateDraft.fill(tallHistory);
  await page.getByRole('button',{name:'Send private message',exact:true}).click();
  await expect(page.getByText('Earlier message line 1',{exact:false})).toBeVisible();
  await expect(page.locator('.private-chat-bottom .send-button')).toHaveAttribute('aria-busy','false');
  await privateDraft.fill('Remember the picnic blanket.');
  await expect(page.getByRole('button',{name:'Add emoji',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Send private message',exact:true}).click();
  await expect(page.getByText('Remember the picnic blanket.',{exact:true})).toBeInViewport();
  await page.getByRole('button',{name:'Back to private conversations',exact:true}).click();
  await page.getByRole('button',{name:'Open Notes to self',exact:true}).click();
  await expect(page.getByText('Remember the picnic blanket.',{exact:true})).toBeInViewport();
  await expectChatGeometry(page, '.private-chat', '.private-messages', '.private-chat-bottom');

  const latestPrivateItem=page.locator('.private-message-item').filter({hasText:'Remember the picnic blanket.'});
  await latestPrivateItem.press('Enter');
  const messageOptions=page.getByRole('dialog',{name:'Message options'});
  await messageOptions.getByRole('button',{name:'React with Heart',exact:true}).click();
  await expect(messageOptions).toHaveCount(0);
  await expect(latestPrivateItem.locator('.reaction-chip')).toHaveText('❤️1');

  const privateHistory=page.locator('.private-messages');
  const oldMessage=privateHistory.locator('.private-bubble').filter({hasText:'Earlier message line 1'});
  const latestPrivateMessage=privateHistory.locator('.private-bubble').filter({hasText:'Remember the picnic blanket.'});
  await expectAtLatest(privateHistory, latestPrivateMessage);
  await oldMessage.evaluate(message=>{message.style.minHeight=`${message.offsetHeight+700}px`;});
  await expectAtLatest(privateHistory, latestPrivateMessage);
  await privateHistory.dispatchEvent('wheel',{deltaY:-1000});
  await privateHistory.evaluate(el=>{el.scrollTop=0;});
  await expect.poll(()=>privateHistory.evaluate(el=>el.scrollTop)).toBe(0);
  await expect(page.getByText('Remember the picnic blanket.',{exact:true})).not.toBeInViewport();
  await oldMessage.evaluate(message=>{message.style.minHeight=`${message.offsetHeight+300}px`;});
  await expect.poll(()=>privateHistory.evaluate(el=>el.scrollTop)).toBe(0);
  await verifyImageViewer(page, '.private-composer input[type=file]', 'Send private message', 'private-photo.png');
  await page.getByRole('button',{name:'Back to private conversations',exact:true}).click();
  await expect(page.getByRole('navigation',{name:'Main navigation'})).toBeVisible();
  expect(errors).toEqual([]);
});

async function expectChatGeometry(page, panel, history, composer) {
  await expect.poll(() => page.locator(panel).evaluate((chat, selectors) => {
    const header = chat.querySelector('.compact-chat-header').getBoundingClientRect();
    const messages = chat.querySelector(selectors.history).getBoundingClientRect();
    const footer = chat.querySelector(selectors.composer).getBoundingClientRect();
    return header.top >= 0 && header.top < 90 &&
      messages.height > window.innerHeight / 2 &&
      messages.top <= header.bottom &&
      Math.abs(footer.bottom - window.innerHeight) <= 2 &&
      messages.bottom <= footer.top + 1;
  }, { history, composer })).toBe(true);
}

async function expectAtLatest(history, latestMessage) {
  await expect(latestMessage).toBeInViewport({ratio:1});
  await expect.poll(() => history.evaluate(el=>el.scrollHeight-el.clientHeight-el.scrollTop)).toBeLessThanOrEqual(2);
}

async function verifyImageViewer(page, input, sendLabel, name) {
  await page.locator(input).setInputFiles({name, mimeType:'image/png', buffer:sampleImage});
  const draft=page.getByRole('textbox',{name:sendLabel==='Send message'?'Write a message':'Write a private message',exact:true});
  await draft.focus();
  await page.getByRole('button',{name:sendLabel,exact:true}).click();
  const trigger=page.getByRole('button',{name:`Open image: ${name}`,exact:true});
  await trigger.click();
  const viewer=page.getByRole('dialog',{name,exact:true});
  await expect(viewer.getByRole('img',{name,exact:true})).toBeVisible();
  await expect.poll(()=>viewer.evaluate(el=>Math.abs(el.clientHeight-innerHeight))).toBeLessThanOrEqual(2);
  await expect.poll(()=>viewer.getByRole('img').evaluate(img=>img.naturalWidth)).toBeGreaterThan(0);
  await viewer.getByRole('button',{name:'Close dialog',exact:true}).click();
  await expect(viewer).toHaveCount(0);
}

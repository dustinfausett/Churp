import {test,expect} from '@playwright/test';
import {randomUUID} from 'node:crypto';

test('the private composer stays at the bottom as the keyboard opens and closes', async ({page}, info) => {
  const mobile = info.project.name !== 'desktop';
  await page.addInitScript(nativeShell => {
    if (nativeShell) {
      document.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add('churp-native', 'churp-ios'));
    }
    const viewport = new EventTarget();
    let heightOverride = null;
    Object.defineProperty(viewport, 'height', {get: () => heightOverride ?? window.innerHeight});
    Object.assign(viewport, {width: window.innerWidth, offsetTop: 0, offsetLeft: 0, scale: 1});
    Object.defineProperty(window, 'visualViewport', {configurable: true, value: viewport});
    window.keyboardViewport = (height, top = 0) => {
      heightOverride = height;
      viewport.offsetTop = top;
      viewport.dispatchEvent(new Event('resize'));
    };
  }, info.project.name === 'iphone-webkit');

  const username = `keyboard_${randomUUID().slice(0,8)}`;
  const registered = await page.request.post('/api/auth/register', {data: {
    birth_date: '1990-01-01', username, first_name:'Keyboard', last_name:'Keeper', display_name:'Keyboard note keeper',email:'keyboard-tester@example.test', password: 'Keyboard viewport browser fixture!'
  }});
  expect(registered.status()).toBe(201);
  const tree=(await(await page.request.post('/api/communities',{data:{name:'Reading Tree'}})).json()).community;
  const nest=(await(await page.request.post(`/api/communities/${tree.id}/circles`,{data:{name:'Reading Nest'}})).json()).group;
  await page.goto('/');
  await page.getByRole('button',{name:'Edit your profile',exact:true}).click();
  const corner=page.getByRole('dialog',{name:'Your corner'});
  const root=page.locator('html');
  const size=(label)=>corner.getByRole('button',{name:`${label} text size`,exact:true});
  await expect(size('Standard')).toHaveAttribute('aria-pressed','true');
  const baseline=await corner.locator('.settings-person strong').evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
  await size('Large').click();
  await expect(root).toHaveAttribute('data-text-size','large');
  await expect.poll(()=>corner.locator('.settings-person strong').evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(baseline*1.25,1);
  await size('Extra Large').click();
  await expect.poll(()=>corner.locator('.settings-person strong').evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(baseline*1.5,1);
  await page.reload();
  await expect(root).toHaveAttribute('data-text-size','extra-large');
  const nav = page.getByRole('navigation', {name: 'Main navigation', exact: true});
  await nav.getByRole('button', {name: 'Messages', exact: true}).click();
  await page.getByRole('button', {name: 'Open Notes to self', exact: true}).click();
  const input = page.getByRole('textbox', {name: 'Write a private message', exact: true});
  const footer = page.locator('.private-chat-bottom');
  const bottom = () => footer.evaluate(el => Math.round(el.getBoundingClientRect().bottom));
  const full = await page.evaluate(() => innerHeight);
  await expect(nav).toBeHidden();
  await expect.poll(bottom).toBe(full);

  await expect.poll(()=>input.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(24,1);
  await input.fill('Keep this draft while typing');
  await expect(page.getByRole('button',{name:'Send private message',exact:true})).toBeVisible();
  await page.evaluate(height => window.keyboardViewport(height - 280, 20), full);
  await expect.poll(bottom).toBe(mobile ? full - 260 : full);
  await expect(page.locator('.private-messages')).toBeInViewport();
  await expect(page.getByRole('button', {name: 'Back to private conversations'})).toBeInViewport();

  await page.evaluate(height => window.keyboardViewport(height), full);
  await expect.poll(bottom).toBe(full);
  await expect(nav).toBeHidden();
  await expect(input).toHaveValue('Keep this draft while typing');
  await page.getByRole('button', {name: 'Back to private conversations'}).click();
  await expect(nav).toBeVisible();

  await page.goto(`/?community=${tree.id}&group=${nest.id}`);
  const draft=page.getByRole('textbox',{name:'Write a message',exact:true});
  await expect.poll(()=>draft.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(24,1);
  await draft.fill('A message in Extra Large.');
  await page.getByRole('button',{name:'Send message',exact:true}).click();
  await expect(page.getByText('A message in Extra Large.',{exact:true})).toBeInViewport();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

  if (!mobile) {
    const message=page.locator('.message-focus-target').filter({hasText:'A message in Extra Large.'});
    await message.locator('.message-bubble').hover();
    await page.mouse.down();
    const options=page.getByRole('dialog',{name:'Message options'});
    try{await expect(options).toBeVisible();}
    finally{await page.mouse.up();}
    const remove=options.getByRole('button',{name:'Delete message',exact:true});
    await expect(remove).toHaveCSS('opacity','1');
    await expect(options.locator('button[aria-label="Edit message"] + button')).toHaveAccessibleName('Delete message');
  }
});

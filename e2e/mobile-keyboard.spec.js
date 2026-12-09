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
    birth_date: '1990-01-01', username, name: 'Keyboard note keeper', password: 'Keyboard viewport browser fixture!'
  }});
  expect(registered.status()).toBe(201);
  await page.goto('/');
  const nav = page.getByRole('navigation', {name: 'Main navigation', exact: true});
  await nav.getByRole('button', {name: 'Messages', exact: true}).click();
  await page.getByRole('button', {name: 'Open Notes to self', exact: true}).click();
  const input = page.getByRole('textbox', {name: 'Write a private message', exact: true});
  const footer = page.locator('.private-chat-bottom');
  const bottom = () => footer.evaluate(el => Math.round(el.getBoundingClientRect().bottom));
  const full = await page.evaluate(() => innerHeight);
  await expect(nav).toBeHidden();
  await expect.poll(bottom).toBe(full);

  await input.fill('Keep this draft while typing');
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
});

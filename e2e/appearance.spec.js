import {expect, test} from '@playwright/test';
import {randomUUID} from 'node:crypto';

test.use({colorScheme: 'dark', timezoneId: 'UTC'});

test('appearance follows the device by default and remembers the chosen mode', async ({page}) => {
  const registration = await page.request.post('/api/auth/register', {data: {
    birth_date: '1990-01-01',
    username: `theme_${randomUUID().slice(0, 8)}`,
    name: 'Appearance tester',
    password: 'Appearance browser fixture!',
  }});
  expect(registration.status()).toBe(201);
  await page.clock.setFixedTime(new Date('2026-12-05T12:00:00Z'));
  await page.goto('/');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  const profile = page.getByRole('button', {name: 'Edit your profile'});
  await profile.click();
  const corner = page.getByRole('dialog', {name: 'Your corner'});
  const menu = corner.getByRole('navigation', {name: 'Your settings'}).getByRole('button');
  await expect(menu.nth(4)).toHaveAccessibleName('Notifications');
  await expect(menu.nth(5)).toHaveAccessibleName('Security');
  await expect(menu.nth(6)).toHaveAccessibleName('Safety & reports');

  await corner.getByRole('button', {name: 'Light mode'}).click();
  await expect(root).toHaveAttribute('data-theme', 'light');
  const light = await root.evaluate(element => getComputedStyle(element).backgroundColor);
  await corner.getByRole('button', {name: 'Dark mode'}).click();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => root.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(light);
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await profile.click();
  await corner.getByRole('button', {name: 'Auto mode'}).click();
  await expect(root).toHaveAttribute('data-theme', 'light');
  await page.clock.setFixedTime(new Date('2026-12-05T20:00:00Z'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(root).toHaveAttribute('data-theme', 'dark');

  await corner.getByRole('button', {name: 'My pet'}).click();
  const pet = page.getByRole('dialog', {name: 'My pet'});
  await expect(pet.locator('.bird-grid [data-bird-id="blue"] image')).toHaveAttribute('href', /\.webp$/);
});

test('opening Invitations keeps mobile navigation visible and leaves the keyboard closed', async ({page}, info) => {
  test.skip(info.project.name === 'desktop', 'Uses the mobile navigation drawer');
  const registration = await page.request.post('/api/auth/register', {data: {
    birth_date: '1990-01-01',
    username: `invite_${randomUUID().slice(0, 8)}`,
    name: 'Invitation tester',
    password: 'Invitation browser fixture!',
  }});
  expect(registration.status()).toBe(201);
  await page.goto('/');
  await page.getByRole('button', {name: 'Open navigation', exact: true}).click();
  await page.locator('.sidebar').getByRole('button', {name: 'Invitations', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Invitations'});
  await expect(dialog.getByRole('textbox', {name: 'Invitation link or code'})).not.toBeFocused();
  await expect(page.getByRole('navigation', {name: 'Main navigation'})).toBeInViewport({ratio: 1});
});

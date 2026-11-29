// Browser steps for chat search and filters, the tab title count, Copy on an answer, Export as
// Markdown and the keyboard shortcuts (web/src/lib/find). Run by test/ui.e2e.mjs near its end, on the
// fake backend only (it starts chats of its own): at desktop size, then on a 390 px touch phone.
import { readFileSync } from 'node:fs';

const ANSWER = 'Fake reply: Zebra notes with **bold** text';

export async function findChecks({ browser, page, url, base, shots, check, log, errors, axeCheck, noSideways }) {
  log('find: search, tab title, copy, export, shortcuts');
  const origin = new URL(base).origin;
  const spawn = (title, task) => `Call the tool spawn_agent with input ${JSON.stringify({ title, task }).replace(/\[/g, '\\u005b')}`;
  await page.goto(base);
  await page.waitForSelector('text=What are we working on?');
  if (!(await page.locator('aside.left').count())) await page.getByRole('button', { name: 'Show chats' }).first().click();
  const box = page.locator('.composer textarea');
  const sidebarRow = (title) => page.locator('aside.left nav .row', { hasText: title });
  // A committed reply sits in a transcript item. Its streaming draft may still be visible until draft_end.
  const zebraReply = (view) => view.locator('.item[data-item]', {
    has: view.locator('.md.assistant', { hasText: 'Fake reply: Zebra' }),
  });

  /** Starts a chat with a message and waits until the server made it. */
  async function newChat(text) {
    await page.locator('button', { hasText: 'New chat' }).first().click();
    await page.waitForFunction(() => !location.hash.startsWith('#/c/'));
    await box.fill(text);
    await box.press('Enter');
    await page.waitForFunction(() => location.hash.startsWith('#/c/'), null, { timeout: 15_000 });
  }
  // An answer with Markdown in it (and a thinking block that must not be exported).
  await newChat('Zebra notes with **bold** text\n[[think]]');
  await zebraReply(page).waitFor({ timeout: 15_000 });
  await page.locator('.md.assistant.streaming').waitFor({ state: 'hidden', timeout: 5000 });
  // A question for the person: this chat "needs you".
  await newChat('Quokka question\n[[question]]');
  await page.locator('.card[role="alertdialog"]', { hasText: 'Which colour?' }).waitFor({ timeout: 15_000 });
  // A helper with a long background task: this chat is "working" until the end of the run.
  await newChat(`Wombat working\n${spawn('wombat helper', '[[background 900s]] Reply with exactly the word busy')}`);
  await sidebarRow('Wombat working').locator('.dot.running').waitFor({ timeout: 20_000 });

  // ---- 1. Search and filters ----
  const search = page.getByRole('searchbox', { name: 'Search chats' });
  const names = () => page.locator('aside.left nav .row .name').allTextContents();
  const total = (await names()).length;
  await search.fill('zebra');
  let shown = await names();
  check('find: the search box filters chats by title as you type', shown.length === 1 && shown[0].startsWith('Zebra notes'));
  await search.fill('BOLD zebra');
  check('find: every word counts, in any order and any case', (await names()).length === 1);
  // Every chat here works in the test's own folder (…/masthead-e2e-…/work): the folder matches all of them.
  await search.fill('masthead-e2e');
  check('find: the search also matches the folder', (await names()).length === total);
  await search.fill('nothing-matches-this-xyz');
  // The messages are searched too; "No chats match." comes once that search has answered.
  await page.locator('aside.left nav .empty', { hasText: 'No chats match.' }).waitFor({ timeout: 5000 }).catch(() => {});
  check('find: no match says so, with a way back', (await page.locator('aside.left nav .empty', { hasText: 'No chats match.' }).isVisible()) && (await page.getByRole('button', { name: 'Show all chats' }).isVisible()));
  await page.screenshot({ path: `${shots}/10-find-no-match.png` });
  await page.getByRole('button', { name: 'Clear search' }).click();
  check('find: Clear search shows every chat again and keeps the cursor in the box', (await names()).length === total && (await page.evaluate(() => document.activeElement?.id)) === 'chat-search');
  const needs = page.getByRole('button', { name: /^Needs you( \d+)?$/ });
  const working = page.getByRole('button', { name: /^Working( \d+)?$/ });
  await needs.click();
  shown = await names();
  const allNeed = await page.evaluate(() => [...document.querySelectorAll('aside.left nav .row')].every((r) => r.querySelector('.needs')));
  check('find: "Needs you" shows only chats waiting for an answer', (await needs.getAttribute('aria-pressed')) === 'true' && shown.includes('Quokka question') && !shown.some((n) => n.startsWith('Zebra')) && allNeed);
  await working.click();
  shown = await names();
  const allBusy = await page.evaluate(() => [...document.querySelectorAll('aside.left nav .row')].every((r) => r.querySelector('.dot.running')));
  // (An agent waiting on its question to the person counts as working too, so Quokka may be listed.)
  check('find: "Working" shows only chats with an agent working, and turns "Needs you" off', (await needs.getAttribute('aria-pressed')) === 'false' && shown.includes('Wombat working') && !shown.some((n) => n.startsWith('Zebra')) && allBusy);
  if (!allBusy || !shown.includes('Wombat working')) log(`find: Working showed ${JSON.stringify(shown)}`);
  await page.screenshot({ path: `${shots}/10b-find-working.png` });
  await axeCheck(page, 'chat search with a filter on');
  await working.click();
  check('find: pressing a filter again shows every chat', (await names()).length === total);
  // Words that are in a message but in no title: the server searches the saved chats' text.
  await search.fill('wombat helper');
  const hit = page.locator('aside.left .hits .hit', { hasText: 'Wombat working' });
  await hit.waitFor({ timeout: 5000 }).catch(() => {});
  const hitText = (await hit.textContent().catch(() => '')) ?? '';
  check('find: words found only in a message list the chat under "In messages", with a snippet', (await names()).length === 0 && (await page.locator('aside.left .label', { hasText: 'In messages' }).count()) === 1 && /wombat helper/i.test(hitText) && (await page.locator('aside.left nav .empty').count()) === 0);
  await hit.click();
  await page.waitForFunction(() => document.querySelector('header .title-btn')?.textContent?.startsWith('Wombat working'), null, { timeout: 5000 }).catch(() => {});
  const highlighted = await page.locator('.item.highlight', { hasText: 'wombat helper' }).waitFor({ timeout: 3000 }).then(() => true, () => false);
  check('find: opening a message result opens its chat and shows the message', ((await page.locator('header .title-btn').textContent()) ?? '').startsWith('Wombat working') && highlighted);
  await search.fill('');

  // ---- 2. The tab title counts the answers waiting ----
  const badgeSum = async () => (await page.locator('aside.left nav .row .needs').allTextContents()).reduce((n, t) => n + Number(t), 0);
  const titleCount = async () => Number(/^\((\d+)\) /.exec(await page.title())?.[1] ?? 0);
  const waitingBefore = await badgeSum();
  check('find: the tab title starts with the number of answers waiting', waitingBefore >= 1 && (await titleCount()) === waitingBefore && /· Masthead$/.test(await page.title()));
  log(`find: tab title "${await page.title()}"`);
  await sidebarRow('Quokka question').locator('.open').click();
  const card = page.locator('.card[role="alertdialog"]', { hasText: 'Which colour?' });
  // One question with one choice: a click on the option is the answer; otherwise Answer sends it.
  await card.getByRole('button', { name: /^teal/ }).first().click();
  await page.waitForTimeout(300);
  const answerBtn = card.getByRole('button', { name: 'Answer', exact: true });
  if ((await card.count()) && (await answerBtn.count())) await answerBtn.click();
  await page.waitForFunction((n) => {
    const m = /^\((\d+)\) /.exec(document.title);
    return Number(m?.[1] ?? 0) === n - 1;
  }, waitingBefore, { timeout: 10_000 }).catch(() => {});
  check('find: answering takes one off the tab title count', (await titleCount()) === waitingBefore - 1 && (waitingBefore > 1 || !/^\(/.test(await page.title())));

  // ---- 3. Copy a whole answer ----
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await sidebarRow('Zebra notes').locator('.open').click();
  const answer = zebraReply(page).last();
  await answer.waitFor();
  await answer.hover();
  const copyBtn = answer.locator('button.copy-answer');
  check('find: an answer has a labelled Copy button that shows on hover', (await copyBtn.getAttribute('aria-label')) === 'Copy this answer' && (await copyBtn.isVisible()) && (await copyBtn.evaluate((el) => getComputedStyle(el.parentElement).opacity)) === '1');
  const live = () => page.locator('div.sr-only[aria-live="polite"]').allTextContents();
  await copyBtn.click();
  await page.waitForFunction(() => document.querySelector('.copy-answer')?.textContent?.trim() === 'Copied', null, { timeout: 3000 }).catch(() => {});
  const copied = await page.evaluate(() => navigator.clipboard.readText()).catch((e) => `read failed: ${e}`);
  check("find: Copy puts the answer's Markdown source on the clipboard and says Copied", copied === ANSWER && (await copyBtn.textContent()).trim() === 'Copied');
  if (copied !== ANSWER) log(`find: clipboard held ${JSON.stringify(copied)}`);
  await page.waitForTimeout(150);
  check('find: "Copied" is said to screen readers too', (await live()).some((t) => t.trim() === 'Copied'));
  // The clipboard API refused and the old way failing too: it says so plainly.
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: () => Promise.reject(new DOMException('refused', 'NotAllowedError')) });
    window.__execCommand = document.execCommand;
    document.execCommand = () => false;
  });
  await copyBtn.click();
  await page.waitForFunction(() => document.querySelector('.copy-answer')?.textContent?.trim() === "Couldn't copy", null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
  check("find: when the browser will not copy, it says it couldn't (on the button and to screen readers)", (await copyBtn.textContent()).trim() === "Couldn't copy" && (await live()).some((t) => t.includes("Couldn't copy. Select the text")));
  // The clipboard API refused, the old way works: still copied.
  await page.evaluate(async () => {
    document.execCommand = window.__execCommand;
    await Clipboard.prototype.writeText.call(navigator.clipboard, 'something else');
  });
  await copyBtn.click();
  await page.waitForFunction(() => document.querySelector('.copy-answer')?.textContent?.trim() === 'Copied', null, { timeout: 3000 }).catch(() => {});
  const fallback = await page.evaluate(() => navigator.clipboard.readText()).catch((e) => `read failed: ${e}`);
  check('find: with the clipboard API refused, Copy falls back and still copies', fallback === ANSWER && (await copyBtn.textContent()).trim() === 'Copied');
  await page.evaluate(() => delete navigator.clipboard.writeText);

  // ---- 4. Export as Markdown, from the chat's menu ----
  const more = page.getByRole('button', { name: 'Chat options' });
  await more.click();
  check('find: the chat menu offers Rename and Export as Markdown', (await page.getByRole('menuitem', { name: 'Rename' }).count()) === 1 && (await page.getByRole('menuitem', { name: 'Export as Markdown' }).count()) === 1);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }), page.getByRole('menuitem', { name: 'Export as Markdown' }).click()]);
  const file = download.suggestedFilename();
  const md = readFileSync(await download.path(), 'utf8');
  check('find: Export downloads a .md file named from the title, made safe', file === 'Zebra notes with bold text.md');
  check(
    'find: the file has the title, folder and dates, then the messages in order',
    md.startsWith('# Zebra notes with \\*\\*bold\\*\\* text\n') && /\n- Folder: `[^`\n]*work`\n/.test(md) && /\n- Started: .+\n- Exported: .+\n/.test(md) && md.indexOf('\n## You\n') > 0 && md.indexOf('\n## You\n') < md.indexOf('\n## Alpha\n') && md.includes(`\n${ANSWER}\n`),
  );
  check('find: thinking is left out of the file', !md.includes('Thinking about it.'));
  await page.waitForTimeout(200);
  check('find: the menu closes after exporting and focus returns to its button', (await page.getByRole('menu').count()) === 0 && (await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))) === 'Chat options');
  // Rename from the menu opens the title field; Esc leaves it unchanged.
  await more.click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const rename = page.locator('header input.rename');
  await rename.waitFor();
  check('find: Rename in the menu opens the title for editing', await rename.evaluate((el) => el === document.activeElement));
  await page.keyboard.press('Escape');
  check('find: Esc leaves the title as it was', (await rename.count()) === 0 && ((await page.locator('header .title-btn').textContent()) ?? '').startsWith('Zebra notes'));
  // A helper's chat on screen: the helper's chat is exported, named after it.
  await sidebarRow('Wombat working').locator('.open').click();
  if (!(await page.locator('aside.right').count())) await page.locator('.team-btn').click();
  await page.locator('aside.right div.row', { hasText: 'wombat helper' }).first().click();
  await page.waitForSelector('.crumbs');
  await page.waitForSelector('.inbound.task');
  await more.click();
  const [helperDownload] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }), page.getByRole('menuitem', { name: 'Export as Markdown' }).click()]);
  const helperMd = readFileSync(await helperDownload.path(), 'utf8');
  check("find: on a helper's chat, Export saves that helper's chat", /^Wombat working - \w+\.md$/.test(helperDownload.suggestedFilename()) && /\n- Helper's chat: \w+ · wombat helper\n/.test(helperMd) && /\n## Asked by Alpha\n/.test(helperMd));
  await page.locator('nav.crumbs button.back').click();
  if (await page.locator('aside.right').count()) await page.locator('.team-btn').click();

  // ---- 5. Keyboard shortcuts ----
  await page.locator('aside.left nav .row .open').first().click();
  await box.waitFor();
  const activeName = () => page.evaluate(() => document.querySelector('aside.left nav .row.active .name')?.textContent ?? '');
  const firstName = await activeName();
  await box.click();
  await page.keyboard.type('j');
  check('find: typing j in the message box types it and opens nothing', (await box.inputValue()) === 'j' && (await page.locator('aside.left nav .row.active').count()) === 1 && (await activeName()) === firstName);
  await box.fill('');
  await page.keyboard.press('Escape');
  check('find: Esc leaves the message box', !(await box.evaluate((el) => el === document.activeElement)));
  // The list is newest first and re-sorts when a chat gets activity, so each step is judged against the
  // order just before the key press, by title.
  async function stepTo(keyName, dir) {
    const order = await names();
    const from = order.indexOf(await activeName());
    const want = order[from + dir];
    await page.keyboard.press(keyName);
    await page.waitForFunction((w) => document.querySelector('aside.left nav .row.active .name')?.textContent === w, want, { timeout: 5000 }).catch(() => {});
    const got = await activeName();
    // Focus must already be off the message box, so the next key is a shortcut, not a typed letter.
    if (await box.evaluate((el) => el === document.activeElement)) log(`find: ${keyName} left focus in the message box`);
    if (got !== want) log(`find: ${keyName} from ${JSON.stringify(order[from])} gave ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
    return !!want && got === want && !(await box.evaluate((el) => el === document.activeElement));
  }
  const nextOk = await stepTo('j', 1);
  const keptFocus = await page.evaluate(() => !!document.activeElement?.closest('aside.left .row.active'));
  check('find: j opens the next chat and keeps focus on its row', nextOk && keptFocus);
  check('find: j again goes on to the one after', await stepTo('j', 1));
  check('find: k goes back', await stepTo('k', -1));
  await page.keyboard.press('?');
  const list = page.locator('dialog.keys');
  await list.waitFor({ timeout: 3000 }).catch(() => {});
  check('find: ? opens the keyboard shortcut list', (await list.isVisible()) && (await list.getByRole('heading', { name: 'Keyboard shortcuts' }).isVisible()));
  await page.screenshot({ path: `${shots}/10c-shortcuts.png` });
  await axeCheck(page, 'keyboard shortcut list');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  check('find: Esc closes the list and focus returns', (await list.count()) === 0 && (await page.evaluate(() => !!document.activeElement?.closest('aside.left .row.active'))));
  await page.keyboard.press('/');
  check('find: / puts the cursor in the chat search', (await page.evaluate(() => document.activeElement?.id)) === 'chat-search');
  await page.keyboard.type('quokka');
  check('find: typing in the search box searches (j, k and m are letters there)', (await search.inputValue()) === 'quokka' && (await names()).length === 1);
  await page.keyboard.press('Escape');
  check('find: Esc in the search box clears it', (await search.inputValue()) === '' && (await names()).length === total);
  // ↑ on a chat whose last message is plain text (a question card's answer reads differently on screen).
  await sidebarRow('Zebra notes').locator('.open').click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('m');
  await page.waitForTimeout(100);
  check('find: m goes to the message box', await box.evaluate((el) => el === document.activeElement));
  const lastSent = ((await page.locator('.user .bubble').last().textContent()) ?? '').trim();
  await page.keyboard.press('ArrowUp');
  check('find: ↑ in the empty message box brings back the last message sent', lastSent.length > 0 && (await box.inputValue()).trim() === lastSent);
  await page.keyboard.press('ArrowUp');
  check('find: ↑ with text in the box is left to the box', (await box.inputValue()).trim() === lastSent);
  await box.fill('');
  // Esc never stops work: everywhere it can be pressed in a working chat, the helper keeps working.
  await sidebarRow('Wombat working').locator('.open').click();
  await box.waitFor();
  await box.click();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
  await more.click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('?');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1500);
  check('find: Esc never stops work (the helper is still working)', (await sidebarRow('Wombat working').locator('.dot.running').count()) === 1);
  // Settings has a visible way to the list (phones have no ? key).
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.waitFor();
  const showKeys = settings.getByRole('button', { name: 'Show keyboard shortcuts' });
  await showKeys.click();
  await list.waitFor({ timeout: 3000 }).catch(() => {});
  check('find: Settings › Show keyboard shortcuts opens the list', await list.isVisible());
  await list.getByRole('button', { name: 'Close keyboard shortcuts' }).click();
  check('find: closing the list returns focus to that button', (await list.count()) === 0 && (await showKeys.evaluate((el) => el === document.activeElement)));
  await settings.getByRole('button', { name: 'Close settings' }).click();

  // ---- On a phone: 390 × 844, touch, light ----
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'light', deviceScaleFactor: 2 });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(`phone find: ${e}`));
    await p.goto(url);
    await p.waitForSelector('text=What are we working on?');
    const tall = (loc) => loc.evaluate((el) => el.getBoundingClientRect().height >= 44 && el.getBoundingClientRect().width >= 44);
    await p.getByRole('button', { name: 'Show chats' }).first().click();
    const psearch = p.getByRole('searchbox', { name: 'Search chats' });
    await psearch.waitFor();
    check('phone: the chat search is 44 px tall with 16 px text (no zoom)', (await tall(psearch)) && (await psearch.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))) >= 16);
    check('phone: the two filters are at least 44 px', (await tall(p.getByRole('button', { name: /^Needs you( \d+)?$/ }))) && (await tall(p.getByRole('button', { name: /^Working( \d+)?$/ }))));
    await psearch.fill('zebra');
    check('phone: Clear search is at least 44 px', await tall(p.getByRole('button', { name: 'Clear search' })));
    check('phone: nothing scrolls sideways with the search in use', await noSideways(p));
    await p.screenshot({ path: `${shots}/11-phone-search-light.png` });
    await axeCheck(p, 'phone, chat search');
    await p.locator('aside.left nav .row .open', { hasText: 'Zebra notes' }).tap();
    const pcopy = zebraReply(p).last().locator('button.copy-answer');
    await pcopy.waitFor();
    check('phone: Copy shows without hover and is at least 44 px', (await pcopy.evaluate((el) => getComputedStyle(el.parentElement).opacity)) === '1' && (await tall(pcopy)));
    await pcopy.tap();
    await p.waitForFunction(() => document.querySelector('.copy-answer')?.textContent?.trim() === 'Copied', null, { timeout: 3000 }).catch(() => {});
    const pclip = await p.evaluate(() => navigator.clipboard.readText()).catch(() => null);
    check('phone: tapping Copy copies the answer', pclip === ANSWER);
    const pmore = p.getByRole('button', { name: 'Chat options' });
    check('phone: the chat menu button is at least 44 px', await tall(pmore));
    await pmore.tap();
    const pexport = p.getByRole('menuitem', { name: 'Export as Markdown' });
    check('phone: menu items are at least 44 px tall and on screen', (await pexport.evaluate((el) => el.getBoundingClientRect().height >= 44)) && (await pexport.evaluate((el) => el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().left >= 0)));
    await p.screenshot({ path: `${shots}/11b-phone-chat-menu-light.png` });
    const [pdl] = await Promise.all([p.waitForEvent('download', { timeout: 15_000 }), pexport.tap()]);
    check('phone: Export downloads the chat', pdl.suggestedFilename() === 'Zebra notes with bold text.md');
    check('phone: nothing scrolls sideways in a chat with the menu', await noSideways(p));
    await p.getByRole('button', { name: 'Show chats' }).first().tap();
    await p.getByRole('button', { name: 'Settings', exact: true }).tap();
    await p.getByRole('button', { name: 'Show keyboard shortcuts' }).tap();
    const plist = p.locator('dialog.keys');
    await plist.waitFor({ timeout: 3000 }).catch(() => {});
    const fits = await plist.evaluate((el) => el.getBoundingClientRect().width <= innerWidth && el.getBoundingClientRect().left >= 0).catch(() => false);
    check('phone: the shortcut list opens from Settings and fits the screen', (await plist.isVisible()) && fits);
    check('phone: its Close button is at least 44 px', await tall(plist.getByRole('button', { name: 'Close keyboard shortcuts' })));
    await p.screenshot({ path: `${shots}/11c-phone-shortcuts-light.png` });
    await axeCheck(p, 'phone, keyboard shortcut list');
    await plist.getByRole('button', { name: 'Close keyboard shortcuts' }).tap();
    await ctx.close();
  }
}

// node tests/direct_messages_1701_native.mjs OUT ENGINE FILTER --emoji [--control]
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function checkDirectEmoji({page, field, bubbles, fixture, report, phone, look, shot, press, hold, send, pasteImage}) {
  const control = process.argv.includes('--control');
  const byId = id => page.locator('.dm-bubble[data-id="' + id + '"]');
  await shot('emoji');
  report.rows = await bubbles.evaluateAll(cards => cards.map(card => {
    const own = card.classList.contains('own-message');
    const preview = card.querySelector('.message-preview'), box = card.getBoundingClientRect();
    const prior = card.previousElementSibling.getBoundingClientRect().bottom;
    const badges = [...card.querySelectorAll('.reaction-count:not(.emoji-add)')].map(el => {
      const bounds = el.getBoundingClientRect(), style = getComputedStyle(el);
      return {text:el.textContent, title:el.title, width:bounds.width, height:bounds.height,
        fill:style.backgroundColor, border:style.borderColor, top:bounds.top-box.top, above:bounds.top-prior,
        inset:own ? bounds.left-box.left : box.right-bounds.right,
        x:bounds.left, y:bounds.top, target:getComputedStyle(el,'::before').width};
    });
    const style = getComputedStyle(preview);
    return {id:card.dataset.id, text:preview.textContent, own, group:card.dataset.group, badges,
      big:card.hasAttribute('data-dm-emoji'), size:parseFloat(style.fontSize), fill:getComputedStyle(card).backgroundColor,
      x:box.left, width:box.width, height:box.height};
  }));
  const row = text => report.rows.find(record => record.text === text);
  const laugh = byId(row('😂').id), ok = byId(row('👍').id);
  if (!control) {
    for (const record of report.rows) {
      const big = ['🌷🌼🌷','😂','👍','👍🏽','👨‍👩‍👧','🇺🇸','1️⃣','🌱'].includes(record.text);
      assert.equal(record.big,big,JSON.stringify(record));
      assert.equal(record.size > 40,big,JSON.stringify(record));
      if (big) {
        assert.equal(record.fill,'rgba(0, 0, 0, 0)');
        assert.ok(record.height < 48, JSON.stringify(record));
      }
      for (const badge of record.badges) {
        assert.ok(Math.abs(badge.width-30.4)<1 && Math.abs(badge.height-30.4)<1, JSON.stringify(record));
        assert.ok(Math.abs(badge.top+16.8)<1 && badge.above>=0,JSON.stringify(record));
        assert.ok(badge.title.includes(record.own ? 'Maya Chen' : 'You') || badge.title.includes('you'),badge.title);
        assert.ok(['👍','🌻','❤','❤️','🙌'].includes(badge.text),badge.text);
        assert.equal(badge.fill, look === 'black' ? 'rgb(46, 46, 49)' : 'rgb(217, 212, 201)');
        if (phone) assert.equal(badge.target,'44px');
        if (record.badges.length === 1) assert.ok(Math.abs(badge.inset + (big ? 27.2 : 9.6))<1,JSON.stringify(record));
      }
    }
    assert.equal(row('🌱').badges.length,2);
    assert.equal(row('😂').badges.length,1);
    assert.equal(row('👍').badges.length,1);
    assert.equal(await page.locator('.dm-parent + [data-dm-emoji]').count(),0, 'adjacent replies stay quiet');
  }
  // A DM author cannot react to their own message. Exercise the display
  // contract for both actors without writing any self-reactions to Core.
  if (!control) {
    const sample = page.locator('[data-test-badges]');
    report.synthetic = await ok.evaluate(async el => {
      const url = document.querySelector('script[type=module][src$="/app.mjs"]').src;
      const {paintMessageEmoji} = await import(new URL('emoji-reactions.mjs',url));
      const {paintReactions} = await import(new URL('reactions.mjs',url));
      const copy = el.cloneNode(true);
      copy.removeAttribute('data-id');
      copy.dataset.testBadges = '';
      el.before(copy);
      const emoji = [{actor_id:'me',emoji:'🙌'}, {actor_id:'peer',actor_name:'Maya Chen',emoji:'❤️'}];
      const item = {author_id:'peer',id:'test',reactions:{emoji}};
      const paint = () => paintMessageEmoji(copy,item,'me',{nameOf:id=>id});
      paint();
      const chips = [...copy.querySelectorAll('.emoji-chip')].map(chip => {
        const box = chip.getBoundingClientRect();
        return {words:chip.textContent, title:chip.title, x:box.x, y:box.y, fill:getComputedStyle(chip).backgroundColor};
      });
      emoji[1].emoji = '🙌';
      paint();
      Object.assign(item.reactions,{version:1, thumbs:emoji, thumb_revision:1, answers:[], answer_revision:0});
      paintReactions(copy,item,'me','human');
      const counted = copy.querySelector('.emoji-chip');
      const pills = [...copy.querySelectorAll('.reaction-count:not(.emoji-add)')].map(chip => ({
        text:chip.textContent, width:chip.offsetWidth, height:chip.offsetHeight, scroll:chip.scrollWidth,
        client:chip.clientWidth, size:getComputedStyle(chip.querySelector('.dm-reaction-number') ?? chip).fontSize,
      }));
      return {chips,count:counted.textContent, title:counted.title,pills};
    });
    try {
      const {chips,count,title,pills} = report.synthetic;
      assert.equal(chips.length,2);
      assert.equal(chips[0].y,chips[1].y);
      assert.ok(chips[1].x-chips[0].x >= (phone ? 43.9 : 30));
      assert.equal(chips[0].fill,chips[1].fill);
      assert.equal(count,'🙌 2');
      assert.equal(title,'🙌 You, Maya Chen');
      await shot('counts');
      assert.deepEqual(pills.map(p=>p.text),['👍 2','🙌 2']);
      for (const pill of pills) {
        assert.ok(pill.scroll <= pill.client && pill.width > pill.height, JSON.stringify(pill));
        assert.ok(Math.abs(pill.height-30.4)<1 && Math.abs(parseFloat(pill.size)-12.8)<.1, JSON.stringify(pill));
      }
    } finally { await sample.evaluate(el=>el.remove()); }
  }
  const more = async card => {
    if (phone) await hold(card);
    else {
      await card.hover();
      await shot('hover');
      await card.locator('.dm-more').click();
    }
    return page.locator('.message-menu-list:visible').first();
  };
  const menu = await more(laugh);
  if (!control) assert.match(await menu.innerText(),/Maya Chen/);
  await shot('sheet');
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  const hands = ok.locator('.emoji-chip[data-emoji="🙌"]');
  const badgePaint = chip => {
    const style = getComputedStyle(chip);
    return [style.backgroundColor,style.borderColor,style.boxShadow];
  };
  if (!control) {
    for (const chip of [laugh.locator('.emoji-chip'), hands]) {
      const paint = await chip.evaluate(badgePaint);
      assert.notEqual(paint[2],'none');
      await chip.hover();
      if (!phone) assert.ok(await chip.evaluate(el=>el.matches(':hover')));
      assert.deepEqual(await chip.evaluate(badgePaint),paint);
    }
    if (!phone) {
      const paint = await hands.evaluate(badgePaint);
      await page.keyboard.press('Tab');
      await hands.focus();
      assert.ok(await hands.evaluate(el=>el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'));
      assert.deepEqual(await hands.evaluate(badgePaint),paint);
      await hands.evaluate(el=>el.blur());
    }
  }
  if (!control && !phone) {
    await ok.hover();
    const badge = await hands.boundingBox(), add = await ok.locator('.emoji-add').boundingBox();
    assert.ok(badge.y + badge.height <= add.y, JSON.stringify({badge,add}));
  }
  for (let attempt=0; attempt<2; ++attempt) {
    await press(hands);
    await hands.waitFor({state:'detached'});
    if (phone) await press((await more(ok)).getByText('React',{exact:true}));
    else {
      await ok.hover();
      await press(ok.locator('.emoji-add'));
    }
    await press(page.locator('.emoji-picker-browse [data-emoji="🙌"]').first());
    await ok.locator('.emoji-chip[data-emoji="🙌"][aria-disabled=false]').waitFor();
  }
  if (phone) await press((await more(ok)).getByText('Reply',{exact:true}));
  else { await ok.hover(); await press(ok.locator('.dm-reply')); }
  const reply = ok.locator('.card-reply-composer textarea[id$="-writing-body"]');
  const answer = byId(await send(reply,'🌼','reply'));
  if (control) assert.equal(await answer.evaluate(el=>el.previousElementSibling.textContent),'↩ 👍');
  else assert.equal(await answer.evaluate(el=>el.previousElementSibling.dataset.id),row('👍').id,
    'a newly sent adjacent reply sits directly after the original emoji');
  assert.equal(await answer.evaluate(el=>el.hasAttribute('data-dm-emoji')),!control);
  await shot('reply');
  for (const words of ['I can bring a shovel','😂']) {
    if (phone) { await laugh.tap(); await laugh.tap(); }
    else await laugh.dblclick();
    const editor = laugh.locator('.message-edit-in-card');
    await editor.locator('.message-edit-field').fill(words);
    await press(editor.locator('[data-act=save]'));
    await editor.waitFor({state:'hidden'});
    await laugh.locator('.message-preview').filter({hasText:words}).waitFor();
    assert.equal(await laugh.evaluate(el=>el.hasAttribute('data-dm-emoji')), !control && words === '😂');
    await shot(words === '😂' ? 'restored' : 'edited');
  }
  await fixture.control({method:'retract_laugh'});
  await laugh.and(page.locator('[data-dm-unavailable]')).waitFor({timeout:12000});
  assert.equal(await laugh.getAttribute('data-dm-emoji'),null);
  const status = page.locator('.dm-status').filter({hasText:'Retracted'});
  await status.waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  report.status = await status.evaluate(el=>({height:el.offsetHeight, width:el.offsetWidth,
    bubble:el.previousElementSibling.offsetWidth}));
  if (!control) assert.ok(report.status.height < 22 && report.status.width <= report.status.bubble,JSON.stringify(report.status));
  await shot('retracted');

  // Exercise the real upload, composer, media authorization and open paths.
  const png = await testImage(page);
  const pdf = Buffer.from(await readFile(new URL('./fixtures/rail-preview.pdf.b64',import.meta.url),'utf8'),'base64');
  const attach = async files => {
    await press(page.locator('#inline-plus-button'));
    const pick = page.waitForEvent('filechooser');
    await press(page.locator('#inline-choose-image'));
    await (await pick).setFiles(files);
    for (const {name} of files) {
      if (name.endsWith('.png')) await page.locator('#inline-attachments .image-open').filter({hasText:name+' · Ready'}).waitFor();
      else await page.locator('#inline-attachments .image-open[aria-label*="'+name+' · Ready"]').waitFor();
    }
  };
  await attach([{name:'picked.png',mimeType:'image/png',buffer:png}]);
  const only = byId(await send(field,'',true));
  await only.locator('.card-image img').waitFor();
  assert.equal(await only.getAttribute('data-dm-emoji'),null);
  await pasteImage();
  await page.locator('#inline-attachments .image-open').filter({hasText:'pasted.png · Ready'}).waitFor();
  await attach([{name:'plan.pdf',mimeType:'application/pdf',buffer:pdf},
    {name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('Private notes')}]);
  const files = byId(await send(field,'😂',true));
  const picture = files.locator('.card-image img');
  await picture.waitFor();
  assert.equal(await files.getAttribute('data-dm-emoji'),null);
  assert.equal(await files.locator('.card-document').count(),2);
  report.picked = await only.locator('img').boundingBox();
  await shot('files');
  const context = page.context();
  const fileButton = name => files.locator('.card-document button').filter({hasText:name});
  const [tab] = await Promise.all([context.waitForEvent('page',{timeout:8000}), press(fileButton('notes.txt'))]);
  const download = tab.locator('.attachment-file-page a[download]');
  await download.waitFor({timeout:8000});
  assert.equal(await download.getAttribute('download'),'notes.txt');
  await tab.close();
  await page.bringToFront();
  const [pdfTab,response] = await Promise.all([context.waitForEvent('page',{timeout:8000}),
    context.waitForEvent('response',{predicate:r=>r.url().endsWith('/api/media/pdf-preview'),timeout:8000}),
    press(fileButton('plan.pdf'))]);
  assert.equal(response.status(),200);
  assert.match(response.headers()['content-disposition'],/^inline;/);
  await pdfTab.close();
  await page.bringToFront();
  if (!control) assert.ok(report.picked.width >= 150 && report.picked.height >= 75,JSON.stringify(report.picked));
  const url = page.url();
  for (const [image,width,label] of [[picture,360,'mixed'],[only.locator('.card-image img'),150,'picked']]) {
    await press(image);
    const preview = page.locator(phone ? '#image-page img' : '.image-window .floating-window-body img');
    await preview.waitFor();
    await preview.evaluate(img => img.decode());
    assert.equal(await preview.evaluate(img => img.naturalWidth),width);
    await shot(label+'-image');
    if (label === 'mixed') {
      if (phone) await page.goto(url);
      else await press(page.locator('.image-window').getByRole('button',{name:'Close window'}));
      await only.locator('.card-image img').waitFor();
    }
  }
  report.attachments = {selectedImage:true, pasteEvent:true, pdf:response.status(), file:'notes.txt',
    image:phone ? 'full-screen' : 'window'};
}

async function testImage(page) {
  const bytes = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 150;
    canvas.height = 75;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f3c561';
    ctx.fillRect(0,0,150,75);
    ctx.fillStyle = '#19412d';
    ctx.font = 'bold 19px sans-serif';
    ctx.fillText('Garden plan',16,44);
    return canvas.toDataURL().split(',')[1];
  });
  return Buffer.from(bytes,'base64');
}

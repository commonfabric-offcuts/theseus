// A scratch page with the real renderer, Editor, WritingInput and MentionPick.
// AIM_PLAYWRIGHT_CORE and AIM_CHROME (Chrome for Testing) as in the other native checks.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {compositionChecks} from './rendered_composition_native.mjs';

const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const engine = process.env.AIM_BROWSER ?? 'chromium';
assert.ok(['chromium', 'webkit'].includes(engine));
if (engine === 'chromium') assert.ok(process.env.AIM_CHROME);
const browser = await playwright[engine].launch({
  headless: true, executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT,
});
try {
  const page = await browser.newPage({viewport:{width: 780, height: 660}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.route('**/*', async route => {
    const {origin, pathname} = new URL(route.request().url());
    if (origin !== 'https://editor.test') return route.abort();
    if (pathname === '/') return route.fulfill({contentType: 'text/html', body:
      '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/aim.css"><link rel="stylesheet" href="/look.css">' +
      '<main style="padding:24px"><div id="field" aria-label="Message"></div><button>Other</button></main>'});
    if (!/^\/[\w-]+\.(mjs|css)$/.test(pathname)) return route.abort();
    const body = await readFile(new URL('../web' + pathname, import.meta.url));
    return route.fulfill({contentType: pathname.endsWith('css') ? 'text/css' : 'text/javascript', body});
  });
  await page.goto('https://editor.test/');
  await page.evaluate(async () => {
    const {renderedInput} = await import('/rendered-input.mjs');
    const {Editor} = await import('/editor.mjs');
    const {WritingInput} = await import('/writing-input.mjs');
    const editor = new Editor({instanceId:'scratch', actor:'writer', sourceRef:{kind:'message',id:'m1'}});
    const field = renderedInput(document.getElementById('field'), editor.draft);
    const input = new WritingInput({field, editor: () => editor,
      members: () => [{id:'river', name:'River', kind:'person'}]});
    field.addEventListener('keydown', event => input.writingKey(event) || input.indentKey(event));
    const events = [], before = [];
    field.addEventListener('input', event => events.push(event.inputType));
    field.addEventListener('beforeinput', event => before.push([event.inputType, event.defaultPrevented]));
    window.fixture = {field, editor, input, events, before};
    field.focus();
  });
  const reset = (body, start = body.length, end = start) => page.evaluate(({body, start, end}) => {
    const {field, editor, events, before} = fixture;
    field.focus();
    field.value = body;
    field.setSelectionRange(start, end);
    editor.edit({body, caret:{start:field.selectionStart, end:field.selectionEnd}});
    events.length = before.length = 0;
  }, {body, start, end});
  const check = async (body, start = body.length, end = start) => {
    assert.deepEqual(errors, []);
    const result = await page.evaluate(() => {
      const {field, editor, before} = fixture, {body, caret} = editor.draft;
      return [field.value, field.selectionStart, field.selectionEnd, body, caret,
        before.filter(([,canceled]) => !canceled), document.activeElement === field];
    });
    assert.deepEqual(result, [body, start, end, body, {start, end}, [], true]);
  };
  const press = key => page.keyboard.press(key);
  const type = text => page.keyboard.type(text);
  const select = (selector, start, end) => page.evaluate(({selector, start, end}) => {
    const node = fixture.field.querySelector(selector).firstChild;
    document.getSelection().setBaseAndExtent(node, start, node, end);
  }, {selector, start, end});

  for (let repeat = 0; repeat < 2; repeat++) {
    await reset('');
    await type('**bold**');
    await check('**bold**');
    assert.equal(await page.locator('#field strong').textContent(), 'bold');
    await type(' text');
    await check('**bold** text');
    await select('strong', 3, 1);
    await type('XY');
    await check('**bXYd** text', 5);
    await press('Backspace');
    await press('Delete');
    await check('**bX** text', 4);

    // The rendered editor, not the browser's DOM undo stack, owns the source.
    await reset('');
    await type('one two');
    await press('Meta+z');
    await check('one ');
    await press('Meta+z');
    await check('');
    await press('Meta+Shift+z');
    await check('one ');
    await press('Meta+Shift+z');
    await check('one two');
    await press('Control+z');
    await check('one ');
    await press('Control+y');
    await check('one two');
    await press('Control+z');
    await type('new');
    await press('Control+y');
    await check('one new');
    await press('ArrowLeft');
    await press('ArrowRight');
    await type('er');
    await press('Meta+z');
    await check('one new');
    await press('Control+Shift+z');
    await check('one newer');

    const history = inputType => page.evaluate(inputType => {
      const event = new InputEvent('beforeinput', {inputType, cancelable:true, bubbles:true});
      if (fixture.field.dispatchEvent(event)) throw Error('uncanceled ' + inputType);
    }, inputType);
    await reset('**first** and second', 2, 7);
    await type('third');
    await check('**third** and second', 7);
    await history('historyUndo');
    await check('**first** and second', 2, 7);
    await history('historyRedo');
    await check('**third** and second', 7);
    assert.deepEqual(await page.evaluate(() => fixture.events.slice(-2)), ['historyUndo', 'historyRedo']);

    // Later toolbar and table commands commit one complete Markdown edit.
    const command = (body, start, end, type) => page.evaluate(({body, start, end, type}) => {
      fixture.field.applySourceEdit({body, caret:{start, end}}, type);
    }, {body, start, end, type});
    await reset('name', 0, 4);
    await command('**name**', 2, 6, 'formatBold');
    await check('**name**', 2, 6);
    const table = '| **name** | age |\n| --- | --- |\n| Ada | 36 |';
    const cell = table.indexOf('Ada');
    await command(table, cell, cell + 3, 'insertReplacementText');
    await check(table, cell, cell + 3);
    await press('Meta+z');
    await check('**name**', 2, 6);
    await press('Meta+z');
    await check('name', 0, 4);
    await press('Meta+Shift+z');
    await check('**name**', 2, 6);
    await press('Meta+Shift+z');
    await check(table, cell, cell + 3);
    assert.deepEqual(await page.evaluate(() => fixture.events.slice(2)),
      ['historyUndo', 'historyUndo', 'historyRedo', 'historyRedo']);

    await reset('one\r\ntwo\r\nthree', 6, 8);
    await press('Alt+ArrowUp');
    await check('two\r\none\r\nthree', 1, 3);
    await press('Meta+z');
    await check('one\r\ntwo\r\nthree', 6, 8);
    await press('Meta+Shift+z');
    await check('two\r\none\r\nthree', 1, 3);
    await type('op');
    await press('Meta+z');
    await check('two\r\none\r\nthree', 1, 3);
    await press('Meta+z');
    await check('one\r\ntwo\r\nthree', 6, 8);
    await press('Meta+Shift+z');
    await check('two\r\none\r\nthree', 1, 3);
    await press('Meta+Shift+z');
    await check('top\r\none\r\nthree', 3);
    await reset('first\r\nsecond', 1, 9);
    await press('Tab');
    await check('  first\r\n  second', 3, 13);
    await press('Meta+z');
    await check('first\r\nsecond', 1, 9);
    await press('Meta+Shift+z');
    await check('  first\r\n  second', 3, 13);
    await reset('**bold** rest', 4);
    await press('Control+k');
    await check('**bo**', 4);
    await press('Meta+z');
    await check('**bold** rest', 4);

    // A writing surface can be locked while the host itself stays enabled.
    await reset('draft ');
    await type('one two');
    await press('Meta+z');
    await check('draft one ');
    await page.evaluate(() => { fixture.editor.adopting = true; });
    await history('historyUndo');
    await press('Meta+Shift+z');
    await type('x');
    await check('draft one ');
    assert.deepEqual(await page.evaluate(() => fixture.events.slice(-2)), ['insertText', 'historyUndo']);
    await page.evaluate(() => { fixture.editor.adopting = false; });
    await press('Meta+Shift+z');
    await check('draft one two');
    await press('Meta+z');
    await press('Meta+z');
    await check('draft ');

    await reset('saved ');
    await type('x');
    await page.evaluate(() => { fixture.field.readOnly = true; });
    await press('Meta+z');
    await history('historyUndo');
    await check('saved x');
    await page.evaluate(() => {
      fixture.field.readOnly = false;
      fixture.field.dispatchEvent(new CompositionEvent('compositionstart'));
    });
    await press('Meta+z');
    await history('historyUndo');
    await check('saved x');
    await page.evaluate(() => fixture.field.dispatchEvent(new CompositionEvent('compositionend')));
    await press('Meta+z');
    await check('saved ');
    await reset('another draft');
    await press('Meta+z');
    await history('historyRedo');
    await check('another draft');
    assert.deepEqual(await page.evaluate(() => fixture.events), []);

    await reset('**strong**', 2);
    await press('Backspace');
    await check('**strong**', 2);
    await reset('**strong**', 8);
    await press('Delete');
    await check('**strong**', 8);
    await reset('**x**');
    await press('Backspace');
    await check('');
    for (const [nested, from, to] of [['***both***', 3, 7], ['**one *two***', 2, 10]]) {
      await reset(nested, from, to);
      await press('Backspace');
      await check('');
      assert.equal(await page.locator('#field .md-rule').count(), 0);
    }
    // Mixed delimiters make a reversed closing or reopening order visible.
    await reset('**a ~~bc~~ d** tail', 7, 14);
    await type('X');
    await check('**a ~~bX~~** tail', 8);
    await reset('head **a ~~bc~~ d**', 5, 12);
    await press('Delete');
    await check('head **~~c~~ d**', 5);
    await reset('**two** cat', 3, 9);
    await type('X');
    await check('**tX**at', 4);
    await reset('a **two** cat', 1, 5);
    await type('X');
    await check('aX**wo** cat', 2);
    await reset('> first\n> second', 10);
    await press('Delete');
    await check('> first\n> econd', 10);
    await press('Backspace');
    await check('> firstecond', 7);

    // A source selection can arrive between CR and LF. It must snap
    // before the entire break, as the visible blank line does.
    for (const [source, at] of [['one\r\n\r\ntwo', 5], ['\r\n', 0], ['x\r\n  \r\ny', 5]]) {
      await reset(source, at + 1);
      await check(source, at);
      assert.ok(!(await page.locator('#field').textContent()).includes('\r'));
      await type('a');
      await check(source.slice(0, at) + 'a' + source.slice(at), at + 1);
    }
    await reset('one\r\n\r\ntwo', 5, 6);
    await press('Delete');
    await check('one\r\ntwo', 5);

    await reset('# Header');
    await press('Enter');
    await press('Shift+Enter');
    await type('two');
    await check('# Header\n\ntwo');
    await press('ArrowLeft');
    await type('!');
    await check('# Header\n\ntw!o', 13);

    await reset('a😀\u0301b', 4);
    await press('Backspace');
    await check('ab', 1);
    await reset('a😀e\u0301b', 3);
    await press('Backspace');
    await check('ae\u0301b', 1);
    await press('Delete');
    await check('ab', 1);
    await reset('zero one two\nlast', 8);
    await press('Alt+Backspace');
    await check('zero  two\nlast', 5);
    await press('Alt+Delete');
    await check('zero \nlast', 5);
    await reset('zero one two\nlast', 5);
    await press('Meta+Backspace');
    await check('one two\nlast', 0);
    await press('Control+k');
    await check('\nlast', 0);

    const link = '[the **new** plan](https://example.test)';
    await reset('L' + link + 'R', 6);
    await check('L' + link + 'R', 1);
    await press('ArrowRight');
    await type('!');
    await check('L' + link + '!R', link.length + 2);
    await press('Backspace');
    await press('Backspace');
    await check('LR', 1);
    await reset('L' + link + 'R', 1);
    await press('Delete');
    await check('LR', 1);
    await reset('L' + link + 'R', 2, 4);
    await type('here');
    await check('LhereR', 5);

    await reset(link, 0);
    await page.locator('#field a').click();
    assert.equal(await page.evaluate(() => {
      const {field} = fixture, selected = getSelection();
      return [0, field.value.length].includes(field.selectionStart) &&
        !field.querySelector('a').contains(selected.focusNode);
    }), true);
    await reset('a ' + link + ' b', 2);
    await press('Shift+ArrowRight');
    await type('new');
    await check('a new b', 5);

    const crlf = 'one\r\ntwo\r\nthree';
    await reset(crlf, 1);
    await press('Control+e');
    await check(crlf, 3);
    await reset(crlf, 1);
    await press('Control+k');
    await check('o\r\ntwo\r\nthree', 1);
    await reset(crlf, 1);
    await press('Tab');
    await check('  one\r\ntwo\r\nthree', 3);
    await press('Shift+Tab');
    await check(crlf, 1);
    await reset(crlf, 1, 10);
    await press('Tab');
    await check('  one\r\n  two\r\nthree', 3, 14);
    await press('Shift+Tab');
    await check(crlf, 1, 10);
    for (const [at, moved, there] of [
      [1, 'two\r\none\r\nthree', 6], [6, 'one\r\nthree\r\ntwo', 13],
    ]) {
      await reset(crlf, at);
      await press('Alt+ArrowDown');
      await check(moved, there);
      await press('Alt+ArrowUp');
      await check(crlf, at);
    }
    await reset('**bold** rest', 4);
    await press('Control+k');
    await check('**bo**', 4);
    await reset('**bold** rest', 4);
    await press('Control+u');
    await check('**ld** rest', 0);
    await reset('**bold** rest', 4);
    await press('Control+w');
    await check('**ld** rest', 0);

    // Some browsers send no target range. The command still applies to
    // the visible character or word, never to a hidden Markdown marker.
    for (const [source, at, kind, result, caret] of [
      ['**x**', 5, 'ContentBackward', '', 0],
      ['**x**', 0, 'ContentForward', '', 0],
      ['one **two**', 11, 'WordBackward', 'one ', 4],
      ['one **two**', 4, 'WordForward', 'one ', 4],
      ['one **two**', 3, 'WordForward', 'one', 3],
      ['**abc** def', 2, 'ContentBackward', '**abc** def', 2],
      ['**abc** def', 7, 'ContentBackward', '**ab** def', 4],
      ['**abc** def', 0, 'ContentForward', '**bc** def', 2],
      ['***both***', 10, 'WordBackward', '', 0],
      ['**bold** rest', 4, 'HardLineForward', '**bo**', 4],
      ['**bold** rest', 4, 'HardLineBackward', '**ld** rest', 2],
      ['**😀**', 6, 'ContentBackward', '', 0],
      ['a\\*b', 1, 'ContentForward', 'ab', 1],
      ['a' + link, 1, 'ContentForward', 'a', 1],
      ['a\r\n\r\nb', 3, 'ContentForward', 'a\r\nb', 3],
      ['a\r\n\r\nb', 3, 'ContentBackward', 'a\r\nb', 1],
    ]) {
      await reset(source, at);
      await page.evaluate(inputType => {
        const event = new InputEvent('beforeinput', {inputType, bubbles:true, cancelable:true});
        if (event.getTargetRanges().length || fixture.field.dispatchEvent(event)) throw Error(inputType);
      }, 'delete' + kind);
      await check(result, caret);
    }

    await reset('one\ntwo\nthree', 5);
    await press('Alt+ArrowUp');
    await check('two\none\nthree', 1);
    await press('Alt+ArrowDown');
    await check('one\ntwo\nthree', 5);
    await reset('- first\n- **second**', 13);
    await press('Alt+ArrowUp');
    await check('- **second**\n- first', 5);
    await press('Alt+ArrowDown');
    await check('- first\n- **second**', 13);
    await reset('**Hi** ');
    await type('@ri');
    await page.locator('.mention-pick [role=option]').waitFor();
    await press('Enter');
    await check('**Hi** @river ');
    assert.equal(await page.locator('.mention-pick [role=option]').count(), 0);

    await press('Meta+z');
    await check('**Hi** @ri');
    await press('Meta+Shift+z');
    await check('**Hi** @river ');

    await page.evaluate(() => { fixture.input.mentions.broadcast = () => ({count: 2}); });
    await reset('Good morning ');
    await type('@ev');
    await press('Enter');
    await check('@everyone\n\nGood morning ');
    await press('Meta+z');
    await check('Good morning @ev');
    await press('Meta+Shift+z');
    await check('@everyone\n\nGood morning ');
    await page.evaluate(() => { fixture.input.mentions.broadcast = null; });

    await reset('old tail', 0, 3);
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData('text/html', '<b>wrong</b>');
      data.setData('text/plain', '<em>typed</em>\nnew');
      const event = new ClipboardEvent('paste', {clipboardData:data, bubbles:true, cancelable:true});
      if (fixture.field.dispatchEvent(event)) throw Error('Paste was not canceled');
    });
    await check('<em>typed</em>\nnew tail', 18);
    assert.equal(await page.locator('#field em, #field b').count(), 0);
    assert.equal(await page.evaluate(() => fixture.events.length), 1);
    await press('Meta+z');
    await check('old tail', 0, 3);
    await press('Meta+Shift+z');
    await check('<em>typed</em>\nnew tail', 18);
    await press('Meta+a');
    await type('ok');
    await check('ok');
    await reset('saved');
    await page.evaluate(() => { fixture.field.readOnly = true; });
    await type('x');
    await press('Backspace');
    await check('saved');
    await page.evaluate(() => { fixture.field.readOnly = false; });
    await page.locator('button').click();
    await page.locator('#field').focus();
    await check('saved');
    await reset('abc def\nlast', 4);
    await page.evaluate(() => {
      for (const inputType of ['formatBold', 'deleteSoftLineForward']) {
        const event = new InputEvent('beforeinput', {inputType, bubbles:true, cancelable:true});
        if (fixture.field.dispatchEvent(event)) throw Error('Uncanceled ' + inputType);
      }
    });
    await check('abc \nlast', 4);
    assert.equal(await page.evaluate(() => fixture.events.length), 1);
    console.log(engine, browser.version(), 'completed editing pass', repeat + 1);
  }
  if (process.argv[2]) {
    await reset('# Meeting notes\n\n- **Ready** for review\n- Read [the plan](https://example.org)\n\nNext steps');
    for (const width of [390, 1440]) {
      await page.setViewportSize({width, height: 780});
      for (const look of ['paper', 'black']) {
        await page.emulateMedia({colorScheme: look === 'paper' ? 'light' : 'dark'});
        await page.evaluate(look => { document.documentElement.dataset.look = look; }, look);
        await page.screenshot({path:join(process.argv[2], [engine, look, width].join('-') + '.png')});
        const capture = step => page.screenshot({
          path:join(process.argv[2], [engine, look, width, step].join('-') + '.png'),
        });
        await type(' today');
        await capture('typed');
        await press('Meta+z');
        await capture('undo');
        await press('Meta+Shift+z');
        await capture('redo');
        await press('Meta+z');
        await press('Meta+z');
      }
    }
  }
  await compositionChecks({page, engine, reset, output:process.argv[2]});
  await page.evaluate(() => { fixture.input.mentions.dispose(); fixture.field.dispose(); });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  assert.equal(browser.isConnected(), false);
}

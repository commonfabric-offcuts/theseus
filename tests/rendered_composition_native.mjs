import assert from 'node:assert/strict';
import {join} from 'node:path';

// Run inside rendered_input_native's isolated Editor + WritingInput page.
// Only Chromium exposes a composition protocol. Replay the other orders
// explicitly, including edits the browser makes between beforeinput and input.
export async function compositionChecks({page, engine, reset, output}) {
  const state = () => page.evaluate(() => {
    const {field, editor, events} = fixture;
    return [field.value, field.selectionStart, field.selectionEnd,
      editor.draft.body, editor.draft.caret, events.length];
  });
  async function expect(body, start, edits = 1, end = start) {
    assert.deepEqual(await state(), [body, start, end, body, {start, end}, edits]);
  }
  const original = '**bold** rest';
  const cdp = engine === 'chromium' ? await page.context().newCDPSession(page) : null;
  if (cdp) {
    const compose = text => cdp.send('Input.imeSetComposition',
      {text, selectionStart:text.length, selectionEnd:text.length});
    for (const [start, end, phrase, expected] of [
      [4, 4, '東京', '**bo東京ld** rest'],
      [3, 5, '中文', '**b中文d** rest'],
      [8, 8, '語', '**bold**語 rest'],
      [3, 5, '', original],
      [3, 10, '中文', '**b中文**est'],
    ]) {
      await reset(original, start, end);
      for (const text of ['に', 'にち']) {
        await compose(text);
        await expect(original, start, 0, end);
        assert.ok((await page.locator('#field').textContent()).includes(text));
      }
      if (phrase) {
        await cdp.send('Input.insertText', {text:phrase});
        await expect(expected, start + phrase.length);
      } else {
        await compose('');
        await expect(original, start, 0, end);
      }
    }
    for (const confirm of [false, true]) {
      await reset('**teh** word', 8);
      await cdp.send('Input.imeSetComposition', {text:'t', selectionStart:1, selectionEnd:1,
        replacementStart:0, replacementEnd:3});
      await expect('**teh** word', 8, 0);
      if (confirm) {
        await cdp.send('Input.insertText', {text:'the'});
        await expect('**the** word', 5);
      } else {
        await compose('');
        await expect('**teh** word', 8, 0);
      }
    }
    const link = '[the **new** plan](https://example.test)';
    for (const confirm of [false, true]) {
      await reset('L' + link + 'R', 1, 1 + link.length);
      await compose('ka');
      await expect('L' + link + 'R', 1, 0, 1 + link.length);
      if (confirm) {
        await cdp.send('Input.insertText', {text:'香'});
        await expect('L香R', 2);
        await page.keyboard.type('!');
        await expect('L香!R', 3, 2);
      } else {
        await compose('');
        await expect('L' + link + 'R', 1, 0, 1 + link.length);
        assert.equal(await page.locator('#field .words-link').getAttribute('contenteditable'), 'false');
      }
    }
    await cdp.detach();
    console.log(engine, 'native composition insert, replace, after marks and cancel passed');
  }

  // Exercise a keyboard that temporarily removes the original source nodes.
  const preview = () => page.evaluate(() => {
    const {field} = fixture;
    field.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}));
    for (const data of ['zh', '中文']) {
      const init = {inputType:'insertCompositionText', data, isComposing:true, bubbles:true};
      field.dispatchEvent(new CompositionEvent('compositionupdate', {data, bubbles:true}));
      if (!field.dispatchEvent(new InputEvent('beforeinput', {...init, cancelable:true}))) {
        throw Error('Canceled a live composition');
      }
      field.textContent = data;
      getSelection().collapse(field.firstChild, data.length);
      field.dispatchEvent(new InputEvent('input', init));
      const undo = new InputEvent('beforeinput', {inputType:'historyUndo', bubbles:true, cancelable:true});
      if (field.dispatchEvent(undo)) throw Error('Allowed menu Undo during composition');
      if (field.textContent !== data) throw Error('Redrew a live composition');
    }
  });
  const finish = (data, order) => page.evaluate(({data, order}) => {
    const {field} = fixture;
    const final = () => {
      const event = new InputEvent('beforeinput', {data, bubbles:true, cancelable:true});
      Object.defineProperty(event, 'inputType', {value:'insertFromComposition'});
      return field.dispatchEvent(event);
    };
    if (order === 'before') final();
    field.dispatchEvent(new CompositionEvent('compositionend', {data, bubbles:true}));
    if (order === 'after' && final()) throw Error('Allowed duplicate final insertion');
  }, {data, order});
  for (const order of ['before', 'after']) {
    await reset(original, 3, 5);
    await preview();
    await expect(original, 3, 0, 5);
    await finish('中文', order);
    await expect('**b中文d** rest', 5);
    await preview();
    await finish('中文', order);
    await expect('**b中文中文d** rest', 7, 2);
    await page.keyboard.insertText('中文');
    await expect('**b中文中文中文d** rest', 9, 3);
  }
  await reset(original, 3, 5);
  await preview();
  await finish('');
  await expect(original, 3, 0, 5);
  assert.equal(await page.locator('#field strong').textContent(), 'bold');
  await preview();
  await page.evaluate(() => { fixture.field.readOnly = true; });
  await finish('locked');
  await expect(original, 3, 0, 5);
  await page.evaluate(() => { fixture.field.readOnly = false; });
  await preview();
  await reset('another draft', 3);
  await finish('late');
  await expect('another draft', 3, 0);

  // iOS replacement can target the word behind the caret. Other keyboards
  // supply the text only at input time, after changing the DOM themselves.
  const replace = (inputType, text, cancelable, transfer = false) =>
    page.evaluate(({inputType, text, cancelable, transfer}) => {
      const {field} = fixture, node = field.querySelector('strong').firstChild;
      const range = new StaticRange({startContainer:node, startOffset:0, endContainer:node, endOffset:3});
      const dataTransfer = new DataTransfer();
      dataTransfer.setData('text/html', '<i>wrong</i>');
      dataTransfer.setData('text/plain', text);
      const send = (name, data) => {
        const event = new InputEvent(name, {data, bubbles:true, cancelable:cancelable && name === 'beforeinput'});
        // Constructors can discard platform-specific types and target ranges.
        Object.defineProperties(event, {
          inputType:{value:inputType}, getTargetRanges:{value:() => [range]},
          dataTransfer:{value:transfer ? dataTransfer : null},
        });
        return field.dispatchEvent(event);
      };
      if (send('beforeinput', cancelable && !transfer ? text : null)) {
        if (cancelable) throw Error('Missed a cancelable replacement');
        field.textContent = text;
        send('input', text);
      }
    }, {inputType, text, cancelable, transfer});
  for (const cancelable of [true, false]) {
    await reset('**teh** word', 8);
    await replace('insertReplacementText', 'the', cancelable, cancelable);
    await expect('**the** word', 5);
    await reset('**say** word', 8);
    await replace('insertFromDictation', 'Good morning 👋', cancelable);
    await expect('**Good morning 👋** word', 2 + 'Good morning 👋'.length);
  }
  // A keyboard may reopen an existing word for composition while the
  // caret is after it. Later updates must not retarget the original edit.
  await reset('**say** word', 8);
  await page.evaluate(() => fixture.field.dispatchEvent(new CompositionEvent('compositionstart')));
  await replace('insertCompositionText', 'ni', false);
  await expect('**say** word', 8, 0);
  await finish('你');
  await expect('**你** word', 3);
  await reset(original, 8);
  await page.keyboard.insertText('東京');
  await expect('**bold**東京 rest', 10);
  console.log(engine, 'replayed composition, replacement, dictation and direct input passed');
  if (output) {
    const heading = '# Travel notes\n\n**Tokyo** · ';
    await reset(heading + '\n\nMeet at the station.', heading.length);
    await preview();
    await finish('東京駅');
    await expect(heading + '東京駅\n\nMeet at the station.', heading.length + 3);
    for (const width of [390, 1440]) {
      await page.setViewportSize({width, height:780});
      for (const look of ['paper', 'black']) {
        await page.emulateMedia({colorScheme:look === 'paper' ? 'light' : 'dark'});
        await page.evaluate(look => { document.documentElement.dataset.look = look; }, look);
        await page.screenshot({path:join(output, ['composition', engine, look, width].join('-') + '.png')});
      }
    }
  }
}

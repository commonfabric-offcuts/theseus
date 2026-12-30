import assert from 'node:assert/strict';

// Inviting an agent from an outcome's Team panel (item 324,
// docs/agents.md "Inviting an agent"), in the real browser against the real
// server: one name line and harness chips, Return invites, Core registers the
// agent and adds it to the team, the server writes its sign-in file (private,
// in the fixture's own sign-in folder) and the page shows the prompt to paste
// into the agent. Each state of the control has its own case, and every state
// it draws is measured at 320, 375 and 390 by touch and on a laptop, in light
// and dark: the opener alone, the line, Inviting…, a lost answer (Return tries
// once more), a refusal (a taken name; no longer organising, before and after
// the page reads it), a sign-in file not written with Try again, the prompt,
// the prompt copied, and a copy the browser refused. A member who does not
// organise is shown none of it. Runs in the forms step
// (tests/reader_persistence_native.mjs --forms).

const PHONES = [[320, 568], [375, 667], [390, 844]];
// Every visible control of the Team panel's invite, its words (what it says, the
// prompt and what became of a copy) and its blocks, measured where the page
// draws them: no control covers another, no words lie under a control or under
// other words, and nothing reaches past the screen. The screen is the width the
// case set (W), not innerWidth: a phone browser widens its layout to take in
// whatever overflows, so innerWidth and scrollWidth grow with the fault.
const MEASURE = W => `(W=>{
  const shown=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
  const name=e=>e.id?'#'+e.id:(e.className&&typeof e.className==='string'?'.'+e.className.trim().split(/\\s+/).join('.'):e.tagName.toLowerCase())+(e.textContent.trim()?' “'+e.textContent.trim().slice(0,20)+'”':'');
  const controls=[...document.querySelectorAll('#team-invite button,#team-invite input')].filter(shown);
  const box=e=>{const b=e.getBoundingClientRect();return {name:name(e),x:b.x,y:b.y,w:b.width,h:b.height,right:b.right,bottom:b.bottom}};
  const rects=controls.map(box);
  const overlaps=[];
  for(let i=0;i<rects.length;i++)for(let j=i+1;j<rects.length;j++){const a=rects[i],c=rects[j];
    if(a.x<c.right-.5&&c.x<a.right-.5&&a.y<c.bottom-.5&&c.y<a.bottom-.5)overlaps.push(a.name+' over '+c.name)}
  const pre=document.querySelector('#invite-prompt-text');
  const blocks=[...document.querySelectorAll('#team-invite .invite-line,#team-invite .invite-prompt,#team-invite .invite-state')].filter(shown).map(box);
  const words=[...document.querySelectorAll('#team-invite .invite-said,#team-invite .invite-prompt-text,#team-invite .invite-copied')].filter(shown).map(box);
  // What the line says, without its Try again: the words themselves, where they are drawn.
  const state=document.querySelector('#team-invite .invite-state'),said=state&&shown(state)&&[...state.childNodes].find(n=>n.nodeType===3&&n.textContent.trim());
  if(said){const r=document.createRange();r.selectNode(said);const b=r.getBoundingClientRect();
    words.push({name:'the words “'+said.textContent.trim().slice(0,20)+'”',x:b.x,y:b.y,w:b.width,h:b.height,right:b.right,bottom:b.bottom})}
  const meet=(a,c)=>a.x<c.right-.5&&c.x<a.right-.5&&a.y<c.bottom-.5&&c.y<a.bottom-.5;
  for(let i=0;i<words.length;i++){for(let j=i+1;j<words.length;j++)if(meet(words[i],words[j]))overlaps.push(words[i].name+' over '+words[j].name);
    for(const c of rects)if(meet(words[i],c))overlaps.push(c.name+' over '+words[i].name)}
  return {sideways:Math.max(document.documentElement.scrollWidth,innerWidth)-W,width:innerWidth,rects,overlaps,
    outside:[...rects,...blocks,...words].filter(r=>r.x<-.5||r.right>W+.5).map(r=>r.name),
    promptSideways:pre&&shown(pre)?pre.scrollWidth-pre.clientWidth:0}})(${W})`;

// Creation moves its footer from the draft to the confirmed agent's card.
// Only measure that invitation. Never use textarea contents to name a box.
function measureCreation(scope, width) {
  const root = document.querySelector(scope);
  // Contents of closed Advanced details can have layout boxes beneath
  // the footer. Measure only painted elements, including the summary.
  const shown = e => e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && e.getClientRects().length;
  const boxes = selector => [...root.querySelectorAll(selector)].filter(shown).map(e => {
    const { x, y, width: w, height: h, right, bottom } = e.getBoundingClientRect();
    return { name: e.id || e.className || e.tagName, x, y, w, h, right, bottom };
  });
  const rects = boxes('button,input,select,textarea,summary,a[href]');
  const words = boxes('.agent-creation-tag,.agent-creation-heading,.agent-creation-note,.agent-creation-state');
  const blocks = boxes('.agent-creation-fields,.agent-creation-actions,.agent-creation-sign-in,.agent-creation-head');
  const overlaps = [], items = [...rects, ...words];
  for (const [i, a] of items.entries()) for (const b of items.slice(i + 1)) {
    if (a.x < b.right - .5 && b.x < a.right - .5 && a.y < b.bottom - .5 && b.y < a.bottom - .5)
      overlaps.push(a.name + ' over ' + b.name);
  }
  const prompt = root.querySelector('textarea[aria-label="Sign-in prompt"]');
  return { rects, overlaps, hasPrivatePrompt: Boolean(prompt?.value),
    sideways: Math.max(innerWidth, document.documentElement.scrollWidth, root.getBoundingClientRect().right) - width,
    outside: [...items, ...blocks].filter(r => r.x < -.5 || r.right > width + .5).map(r => r.name),
    promptSideways: prompt && shown(prompt) ? prompt.scrollWidth - prompt.clientWidth : 0 };
}

export async function teamInviteChecks({ check, page, until, control, view, facts, shot }) {
  const quiet = async (p, expression) => { try { return await p.evaluate(expression); } catch { return false; } };
  const visible = (p, selector) => quiet(p, `(e=>Boolean(e)&&e.getClientRects().length>0)(document.querySelector(${JSON.stringify(selector)}))`);
  const text = (p, selector) => p.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
  const focused = p => p.evaluate('document.activeElement?.id || document.activeElement?.className || null');
  const invites = (p, before = 0) => p.calls.slice(before).filter(call => call.payload?.kind === 'workspace.agent_invite').map(call => call.payload);
  let serial = 0;
  const outcome = async (title, more = {}) => {
    const id = `w-invite-${++serial}`;
    await control({ method: 'team_outcome', operation_id: `invite-outcome-${serial}`, workspace_id: id, title, ...more });
    return id;
  };
  const open = async (name, workspace) => {
    const p = await page(name, null, true, { url: `${facts.origin}/?workspace=${workspace}` });
    await until(() => visible(p, '#outcome-team'), 'the Team panel shows');
    return p;
  };
  const press = async (p, selector) => {
    await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
    await p.point(selector);
  };
  // A finger's tap, where the control is drawn and not covered.
  const tap = async (p, selector) => {
    await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
    const b = await p.box(selector); assert.ok(b && b.width > 0 && b.height > 0, `visible ${selector}`);
    const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).contains(document.elementFromPoint(${at.x},${at.y}))`), true, `${selector} is not covered where it is tapped`);
    await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const openLine = async (p, by = press) => {
    await by(p, '#invite-agent');
    await until(async () => await visible(p, '#invite-agent-name') && await focused(p) === 'invite-agent-name', 'the name line opens, focused');
  };
  const type = async (p, words) => {
    await p.point('#invite-agent-name'); await p.key('a', 4);
    await p.send('Input.insertText', { text: words });
    assert.equal(await p.evaluate(`document.querySelector('#invite-agent-name').value`), words);
  };
  const said = p => text(p, '#team-invite .invite-state');
  const files = () => control({ method: 'sign_in_files' });
  // The team as the panel draws it: one chip per member, by name.
  const teamNames = p => p.evaluate(`[...document.querySelectorAll('#team-people .chips > :not(.add-chip)')].map(c=>c.firstChild.textContent)`);
  const phone = async (p, width, height) => {
    await p.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
    await p.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  };
  const laptop = async p => {
    await p.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await p.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  };
  const theme = (p, scheme) => p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
  const painted = p => p.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  // The state as it is drawn now, at every phone width by touch and on a laptop, in light and dark: nothing
  // scrolls sideways or reaches past the screen, no control covers another, the prompt wraps, and by touch
  // every control is at least 44px each way. Shots go to the evidence (the pull request's screenshots).
  const fits = async (p, state, creation = null) => {
    const found = [];
    for (const [width, height, touch] of [...PHONES.map(([w, h]) => [w, h, true]), [1440, 900, false]]) {
      if (touch) await phone(p, width, height); else await laptop(p);
      for (const scheme of ['light', 'dark']) {
        await theme(p, scheme);
        await p.evaluate(`document.querySelector(${JSON.stringify(creation?.scope ?? '#outcome-team')}).scrollIntoView({block:'start'})`);
        await painted(p);
        const m = await p.evaluate(creation ? `(${measureCreation})(${JSON.stringify(creation.scope)},${width})` : MEASURE(width));
        const where = `${state} at ${width} ${scheme}`;
        if (creation) await creation.check(where);
        if (m.sideways > 0) found.push(`${where}: the page scrolls sideways by ${m.sideways}px`);
        if (m.outside.length) found.push(`${where}: past the screen: ${m.outside.join(', ')}`);
        if (m.overlaps.length) found.push(`${where}: ${m.overlaps.join('; ')}`);
        if (m.promptSideways > 0) found.push(`${where}: the prompt scrolls sideways by ${m.promptSideways}px`);
        if (touch) for (const r of m.rects) if (r.w < 43.5 || r.h < 43.5) found.push(`${where}: ${r.name} is ${r.w.toFixed(0)}×${r.h.toFixed(0)}, under 44px to touch`);
        if (!m.rects.length) found.push(`${where}: nothing of the invite is drawn`);
        // Still measure wrapping and selection at every size. Keep the
        // sign-in prompt out of screenshots as well as assertion logs.
        if (!m.hasPrivatePrompt && [320, 390, 1440].includes(width)) await shot(p, `invite-${state.replace(/[^a-z0-9]+/gi, '-')}-${width}-${scheme}`);
      }
    }
    await theme(p, 'light'); await laptop(p); await painted(p);
    assert.deepEqual(found, [], `${state}: ${found.length} layout fault(s)\n${found.join('\n')}`);
  };

  // The outcome picker opens its Conversation's Agents view. Exercise
  // both that route and the Team opener with the same pointer or finger.
  const outcomeAdd = '#outcome-team #team-people > .chips > .add-chip';
  const newChoice = '#team-people .people-chips > button.choice-chip:not([data-id]):not(#add-headless-seat)';
  const creationControls = '.team-management-controls.topic-agents-controls';
  const newAgent = creationControls + ' > .team-add-agent:enabled';
  const agentDraft = '[data-agent-draft]';
  const agentName = agentDraft + ' input[aria-label="Agent name"]';
  const createButton = agentDraft + ' button[type=submit].agent-creation-submit:enabled';
  const hasFocus = (p, selector) => p.evaluate(`document.activeElement.matches(${JSON.stringify(selector)})`);
  // A hidden control may have a box but drop out of measureCreation.
  const drawn = (p, selector) => quiet(p, `(e => {
    if (!e?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    const { width, height } = e.getBoundingClientRect();
    return width > 0 && height > 0;
  })(document.querySelector(${JSON.stringify(selector)}))`);
  const checkOutcome = async (p, workspace) => {
    await until(() => drawn(p, `${agentDraft} [data-outcome="${workspace}"][aria-pressed=true]`), 'the outcome is selected');
    assert.deepEqual(await p.evaluate(`[...document.querySelectorAll('[data-agent-draft] [data-outcome][aria-pressed=true]')]
      .map(e => e.dataset.outcome)`), [workspace]);
    await until(() => hasFocus(p, agentName), 'the draft focuses the name');
  };
  const openFromOutcome = async (p, workspace, hit = press) => {
    const { conversation } = await view('conversation', { workspace_id: workspace });
    await until(() => drawn(p, outcomeAdd + '[aria-expanded=false]'), 'the owner can add to this team');
    assert.equal(await text(p, outcomeAdd), '+ Add');
    await hit(p, outcomeAdd);
    await until(() => drawn(p, newChoice), 'New agent is offered');
    assert.ok(await drawn(p, outcomeAdd + '[aria-expanded=true]'));
    assert.deepEqual(await p.evaluate(`[...document.querySelectorAll(${JSON.stringify(newChoice)})].map(e => e.textContent)`), ['+ New agent']);
    await hit(p, newChoice);
    await checkOutcome(p, workspace);
    assert.equal(await p.evaluate('location.search'), '?' + new URLSearchParams({ topic: conversation.topic_id, view: 'agents' }));
  };
  const checkOpener = async (p, where) => {
    assert.ok(await drawn(p, newAgent), where);
    assert.equal(await text(p, newAgent), '+ New agent', where);
    assert.equal(await drawn(p, agentDraft), false, where);
    assert.equal(invites(p).length, 0, where);
  };
  const createCodex = async (p, workspace, name, id, hit = press) => {
    const touch = hit === tap;
    const { title, version } = (await view('workspace', { workspace_id: workspace })).workspace;
    const before = (await files()).length;
    await openFromOutcome(p, workspace, hit);
    await p.key('Escape');
    await until(() => hasFocus(p, newAgent), 'Escape returns focus to New agent');
    await checkOpener(p, 'cancelled');
    if (touch) {
      await fits(p, 'the opener', { scope: creationControls, check: where => checkOpener(p, where) });
      await phone(p, 320, 568); await painted(p);
    }
    await hit(p, newAgent);
    await checkOutcome(p, workspace);
    const codex = agentDraft + ' button[data-program=codex]';
    await hit(p, codex);
    await until(() => drawn(p, codex + '[aria-pressed=true]'), 'the local Codex harness is selected');
    await hit(p, agentName);
    await p.send('Input.insertText', { text: name });
    await until(() => drawn(p, createButton), 'Create is enabled');
    const checkDraft = async where => {
      assert.ok(await drawn(p, `${agentDraft} [data-outcome="${workspace}"][aria-pressed=true]`), where);
      assert.equal(await text(p, createButton), 'Create', where);
      assert.ok(await drawn(p, createButton) && await drawn(p, agentName), where);
      for (const program of ['hosted', 'claude-code', 'codex', 'carbon']) {
        assert.ok(await drawn(p, `${agentDraft} button[data-program="${program}"]`), `${where}: ${program} is drawn`);
      }
      assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(agentName)}).value`), name, where);
      assert.deepEqual(await p.evaluate(`[...document.querySelectorAll('[data-agent-draft] button[data-program]')]
        .map(e => [e.textContent, e.getAttribute('aria-pressed')])`),
        [['Theseus', 'false'], ['Claude Code', 'false'], ['Codex', 'true'], ['Carbon', 'false']], where);
    };
    await checkDraft('local Codex selected');
    if (touch) {
      await fits(p, 'the line', { scope: agentDraft, check: checkDraft });
      await phone(p, 320, 568); await painted(p);
      await tap(p, agentName);
    }
    assert.ok(await hasFocus(p, agentName));
    assert.equal(invites(p).length, 0);
    await p.key('Enter');

    // Setup moves from a temporary card to the real, interactive roster entry.
    const roster = `.team-card[data-team-actor="${id}"]`;
    const card = roster + '[data-creation-setup]:not(.agent-creation-card)';
    const scope = card + ' > .agent-creation-footer';
    const sign = scope + ' .agent-creation-sign-in';
    const prompt = sign + ' > textarea[aria-label="Sign-in prompt"]';
    const copy = sign + ' > button';
    const status = scope + ' .agent-creation-state';
    const note = sign + ' > .agent-creation-note[role=status]';
    await until(() => drawn(p, prompt), 'the roster card shows its prompt');
    await until(async () => await text(p, status) === 'Waiting for it to sign in…', 'setup is waiting for sign-in');
    assert.equal(p.calls.some(c => c.payload?.kind === 'workspace.hosted_seat_add'), false);
    assert.equal(invites(p).length, 1, 'Return sent exactly one invitation');
    const [request] = invites(p);
    assert.ok(request.operation_id);
    assert.deepEqual(request.target, { workspace_id: workspace });
    assert.deepEqual(request.args, { name, harness: 'codex', setup: { roles: [], prompt: '' } });
    assert.equal(version, 1, 'the fixture is a new outcome');
    assert.equal(request.expected.workspace_revision, version);
    const agents = (await view('actors', { kind: 'agent' })).items;
    const members = (await view('workspace_members', { workspace_id: workspace })).items;
    assert.deepEqual(agents.filter(a => a.id === id || a.name === name).map(a => [a.id, a.name]), [[id, name]]);
    assert.deepEqual(members.filter(a => a.actor_id === id || a.name === name).map(a => [a.actor_id, a.name, a.kind]),
      [[id, name, 'agent']]);
    const written = await files();
    assert.equal(written.length, before + 1);
    assert.deepEqual(written.filter(f => f.actor === id || f.name === id + '.profile.json'),
      [{ name: id + '.profile.json', mode: '0o600', regular: true, mine: true, actor: id }]);
    const parts = [`You are ${name}. You run in Codex.`, `Your Theseus ID is ${id}; people address you as @${id}.`,
      `You serve the outcome “${title}”.`, `/sign-in/${id}.profile.json. It is private:`, 'docs/agent-guide.md',
      'First confirm your sign-in by running the command above with `sign-in` at the end.', 'Use native `watch --once`'];
    const secrets = await control({ method: 'secrets' });
    const checkPrompt = async where => {
      // A textarea's current value need not appear in the page markup.
      const shown = await p.evaluate(`document.documentElement.outerHTML + document.querySelector(${JSON.stringify(prompt)}).value`);
      assert.ok(secrets.every(secret => !shown.includes(secret)), `${where}: no sign-in secret on the page or in the prompt`);
      assert.equal(await p.evaluate(`document.querySelectorAll(${JSON.stringify(roster)}).length`), 1, where);
      assert.ok(await drawn(p, card + ' .agent-card-header button.pill-name'), where);
      assert.ok(await drawn(p, status), where);
      assert.equal(await text(p, card + ' button.pill-name'), name, where);
      assert.equal(await text(p, status), 'Waiting for it to sign in…', where);
      assert.ok(await drawn(p, prompt) && await drawn(p, copy), where);
      assert.equal(await text(p, copy), 'Copy', where);
      assert.equal(await p.evaluate(`(field => field.readOnly && ${JSON.stringify(parts)}.every(part => field.value.includes(part)))
        (document.querySelector(${JSON.stringify(prompt)}))`), true, where);
    };
    await checkPrompt('the private sign-in instructions match the agent and outcome');
    if (touch) {
      await fits(p, 'the prompt', { scope, check: checkPrompt });
    } else {
      // Observe equality only. Never write to the system clipboard or log the prompt.
      await p.evaluate(`(()=>{window.copyChecks=[];Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,
        value:async value=>{window.copyChecks.push(value===document.querySelector(${JSON.stringify(prompt)}).value)}})})()`);
      try {
        await until(async () => {
          await p.evaluate(`document.querySelector(${JSON.stringify(copy)})?.scrollIntoView({block:'center',behavior:'instant'})`);
          await painted(p);
          return p.evaluate(`(button => {
            if (!button) return false;
            const r = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(r.x + Math.min(12, r.width / 2), r.y + Math.min(12, r.height / 2)));
          })(document.querySelector(${JSON.stringify(copy)}))`);
        }, 'Copy is reachable on the roster card');
        await p.point(copy);
        await until(async () => await text(p, note) === 'Copied.', 'the copy is confirmed');
        await checkPrompt('immediately after Copy');
        assert.deepEqual(await p.evaluate('window.copyChecks'), [true]);
      } finally {
        await p.evaluate('(() => { delete navigator.clipboard.writeText; delete window.copyChecks; })()');
      }
      await fits(p, 'copied', { scope, check: async where => {
        await checkPrompt(where);
        assert.ok(await drawn(p, note), where);
        assert.equal(await text(p, note), 'Copied.', where);
      } });
    }
    assert.equal(invites(p).length, 1, 'no duplicate invitation during setup');
    assert.equal(p.calls.some(c => c.payload?.kind === 'workspace.hosted_seat_add'), false);
  };

  await check('forms invite an agent from the Team panel: a name, Codex, Return; it joins the team, its sign-in file is private, and the prompt names it, its file and the agent guide', async () => {
    const workspace = await outcome('Invite by pointer');
    const p = await open('invite-pointer', workspace);
    await createCodex(p, workspace, 'Release scribe', 'release-scribe');
    assert.deepEqual(p.errors, []);
  });

  // Only the four managed scenarios use these helpers. The handoff and
  // fresh-tab recovery cases keep their separate diagnostic paths.
  const creationVisible = (p, selector) => p.evaluate(`document.querySelector(${JSON.stringify(selector)})
    ?.checkVisibility({visibilityProperty:true, opacityProperty:true}) ?? false`);
  const draft = '[data-agent-draft]';
  const nameField = draft + ' input[aria-label="Agent name"]';
  const nameNote = draft + ' #agent-creation-name-note[role=status]';
  const submit = '.agent-creation-submit';
  const setup = id => `[data-creation-setup][data-team-actor="${id}"]`;
  const footer = id => setup(id) + ' > .agent-creation-footer';
  const signIn = 'textarea[aria-label="Sign-in prompt"]';
  const noPrompt = async p => {
    assert.equal(await p.evaluate(`[...document.querySelectorAll('${signIn}')].some(n => n.value || n.getClientRects().length)`),
      false, 'no prompt before recovery');
  };
  const typeName = async (p, name) => {
    await press(p, nameField);
    await p.key('a', 4);
    await p.send('Input.insertText', { text: name });
    assert.equal(await p.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(nameField)}) &&
      document.activeElement.value === ${JSON.stringify(name)}`), true);
    await until(() => creationVisible(p, draft + ' button[type=submit].agent-creation-submit:enabled'), 'Create is enabled');
    assert.equal(await text(p, draft + ' ' + submit), 'Create');
  };
  const startCreation = async (p, workspace, name) => {
    const { conversation } = await view('conversation', { workspace_id: workspace });
    const add = '#outcome-team #team-people > .chips > .add-chip';
    const opener = '#team-people .people-chips > button.choice-chip:not([data-id]):not(#add-headless-seat)';
    await until(() => creationVisible(p, add), 'the owner can add to this outcome');
    await press(p, add);
    await until(() => creationVisible(p, opener), 'the outcome offers agent creation');
    assert.deepEqual(await p.evaluate(`[...document.querySelectorAll(${JSON.stringify(opener)})].map(n => n.textContent)`), ['+ New agent']);
    await press(p, opener);
    // New outcomes have a conversation. Team resolves to its Agents view.
    await until(() => creationVisible(p, `${draft} [data-outcome="${workspace}"][aria-pressed=true]`), 'the intended outcome is selected');
    assert.equal(await p.evaluate('location.search'), '?' + new URLSearchParams({ topic: conversation.topic_id, view: 'agents' }));
    assert.deepEqual(await p.evaluate(`[...document.querySelectorAll('[data-agent-draft] [data-outcome][aria-pressed=true]')]
      .map(n => n.dataset.outcome)`), [workspace]);
    const harness = draft + ' button[data-program="claude-code"]';
    assert.equal(await text(p, harness), 'Claude Code');
    await press(p, harness);
    await until(() => creationVisible(p, harness + '[aria-pressed=true]'), 'local Claude Code is selected');
    await typeName(p, name);
  };
  const invitation = (p, workspace, name, count = 1) => {
    assert.equal(p.calls.some(c => c.payload?.kind === 'workspace.hosted_seat_add'), false);
    const requests = invites(p);
    assert.equal(requests.length, count, 'exact invitation count');
    const last = requests.at(-1);
    assert.deepEqual(last.target, { workspace_id: workspace });
    assert.deepEqual(last.args, { name, harness: 'claude-code', setup: { roles: [], prompt: '' } });
    assert.ok(last.operation_id);
    return last;
  };
  const replay = async (p, retry, first) => {
    await press(p, retry);
    await until(() => invites(p).length >= 2, 'Continue submits the saved invitation');
    // A different operation may never return a prompt. Check the request first.
    assert.deepEqual(invites(p)[1], first, 'Continue replays the original invitation');
  };
  const registered = async (p, workspace, id, name) => {
    const agents = (await view('actors', { kind: 'agent' })).items;
    const members = (await view('workspace_members', { workspace_id: workspace })).items;
    assert.deepEqual(agents.filter(a => a.id === id || a.name === name).map(a => [a.id, a.name]), [[id, name]]);
    assert.deepEqual(members.filter(a => a.actor_id === id || a.name === name).map(a => [a.actor_id, a.name, a.kind]),
      [[id, name, 'agent']], 'one team membership');
    // The temporary setup card has a plain label. Wait for the actual
    // roster card with its interactive name, including after a lost reply.
    await until(() => p.evaluate(`(()=>{
      const cards=document.querySelectorAll(${JSON.stringify(`.team-card[data-team-actor="${id}"]`)});
      const title=cards[0]?.querySelector('.agent-card-header button.pill-name');
      return cards.length===1 && title?.checkVisibility({visibilityProperty:true, opacityProperty:true}) && title.textContent===${JSON.stringify(name)};
    })()`), 'the team shows one roster card for the invited agent');
  };
  const promptReady = async (p, workspace, id, name) => {
    const prompt = footer(id) + ' ' + signIn;
    await until(() => creationVisible(p, prompt), 'the confirmed agent shows its sign-in prompt');
    const status = footer(id) + ' .agent-creation-state';
    await until(async () => await creationVisible(p, status) && await text(p, status) === 'Waiting for it to sign in…',
      'creation finished and is waiting for sign-in');
    assert.equal(await p.evaluate(`(field => field.readOnly && field.value.includes(${JSON.stringify('You are ' + name + '. You run in Claude Code.')}) &&
      field.value.includes(${JSON.stringify('Your Theseus ID is ' + id + ';')}) &&
      field.value.includes(${JSON.stringify('/' + id + '.profile.json. It is private:')}))(document.querySelector(${JSON.stringify(prompt)}))`),
      true, 'read-only prompt identifies this agent, harness and private profile');
    await registered(p, workspace, id, name);
    assert.deepEqual((await files()).filter(f => f.actor === id || f.name === id + '.profile.json'),
      [{ actor: id, name: id + '.profile.json', mode: '0o600', regular: true, mine: true }]);
    return prompt;
  };
  const checkRetry = async (p, id, message) => {
    const scope = footer(id), retry = scope + ' ' + submit + ':enabled';
    const status = scope + ' .agent-creation-state[role=status][data-phase=error]';
    await until(async () => await creationVisible(p, status) && await creationVisible(p, retry), 'the confirmed setup explains how to continue');
    const check = async where => {
      assert.equal(await text(p, status), message, where);
      assert.equal(await creationVisible(p, status), true, where);
      assert.equal(await creationVisible(p, retry), true, where);
      assert.equal(await text(p, retry), 'Continue creation', where);
      await noPrompt(p);
    };
    await check('retry available');
    return { scope, retry, check };
  };

  await check('forms invite a copy the browser refuses says so plainly and selects the prompt to copy by hand', async () => {
    const workspace = await outcome('Invite, copy refused');
    const p = await open('invite-copy-refused', workspace);
    const id = 'copy-tester', name = 'Copy tester';
    await startCreation(p, workspace, name);
    await p.key('Enter');
    const prompt = await promptReady(p, workspace, id, name);
    const scope = footer(id), sign = scope + ' .agent-creation-sign-in';
    const copy = sign + ' > button', note = sign + ' > .agent-creation-note[role=status]';
    const refusal = 'Copying was refused here. The prompt is selected: copy it with your keyboard or menu.';
    assert.equal(await text(p, copy), 'Copy');
    // Keep the private prompt in the page, including on assertion failures.
    await p.evaluate(`(() => {
      window.inviteCopyAttempts = [];
      Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async value => {
        window.inviteCopyAttempts.push(value === document.querySelector(${JSON.stringify(prompt)}).value);
        throw new DOMException('Write permission denied.', 'NotAllowedError');
      } });
    })()`);
    try {
      // The footer moves onto the roster card. Wait for the native click
      // point to be reachable after paint, then make exactly one attempt.
      await until(async () => {
        await p.evaluate(`document.querySelector(${JSON.stringify(copy)})?.scrollIntoView({block:'center',behavior:'instant'})`);
        await painted(p);
        return p.evaluate(`(button => {
          if (!button) return false;
          const r = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(r.x + Math.min(12, r.width / 2), r.y + Math.min(12, r.height / 2)));
        })(document.querySelector(${JSON.stringify(copy)}))`);
      }, 'Copy is reachable on the confirmed card');
      await p.point(copy);
      await until(async () => await text(p, note) === refusal, 'the refusal in plain words');
      assert.deepEqual(await p.evaluate('window.inviteCopyAttempts'), [true], 'one attempt with this prompt');
    } finally {
      await p.evaluate('(() => { delete navigator.clipboard.writeText; delete window.inviteCopyAttempts; })()');
    }
    const selected = async where => {
      assert.equal(await creationVisible(p, note), true, 'the copy refusal is visible at ' + where);
      assert.equal(await text(p, note), refusal, where);
      assert.equal(await creationVisible(p, copy), true, where);
      assert.equal(await creationVisible(p, prompt), true, where);
      assert.equal(await p.evaluate(`(field => document.activeElement === field && field.readOnly && field.value.length > 0 &&
        field.selectionStart === 0 && field.selectionEnd === field.value.length)(document.querySelector(${JSON.stringify(prompt)}))`), true, where);
    };
    await selected('the complete prompt is selected for manual copy');
    await fits(p, 'copy refused', { scope, check: selected });
    invitation(p, workspace, name);
    assert.deepEqual(p.errors, []);
  });

  await check('forms invite a taken name is refused in plain words, the name kept and selected to change in place, and no file is written', async () => {
    const workspace = await outcome('Invite, a taken name');
    const p = await open('invite-taken', workspace);
    const name = 'Fixture Notebook Agent';
    const roster = async () => ({
      agents: (await view('actors', { kind: 'agent' })).items.map(a => [a.id, a.name]),
      members: (await view('workspace_members', { workspace_id: workspace })).items.map(a => [a.actor_id, a.name]),
    });
    const before = await files(), people = await roster();
    await startCreation(p, workspace, name);
    await p.key('Enter');
    const refusal = '“Fixture Notebook Agent” is taken. Pick another name.';
    await until(async () => await text(p, nameNote) === refusal, 'the refusal beside the name');
    const first = invitation(p, workspace, name);
    const receipt = await view('operation', { operation_id: first.operation_id });
    assert.deepEqual([receipt.recorded, receipt.status, receipt.error.code, receipt.error.message],
      [true, 'rejected', 'NAME_TAKEN', 'There is already someone called fixture-notebook-agent here. Choose another name, such as Fixture Notebook Agent 2.']);
    const refused = async where => {
      assert.equal(await creationVisible(p, nameNote), true, 'the name refusal is visible at ' + where);
      assert.equal(await creationVisible(p, nameField), true, where);
      assert.equal(await text(p, nameNote), refusal, where);
      assert.deepEqual(await p.evaluate(`(i => [document.activeElement === i, i.value, i.selectionStart, i.selectionEnd,
        i.readOnly, i.getAttribute('aria-invalid')])(document.querySelector(${JSON.stringify(nameField)}))`),
        [true, name, 0, name.length, false, 'true'], where);
      await noPrompt(p);
    };
    await refused('the name is kept, focused and selected');
    await fits(p, 'a taken name', { scope: draft, check: refused });
    assert.deepEqual(await files(), before, 'no sign-in file');
    assert.deepEqual(await roster(), people, 'no new agent or membership');
    // Type straight over the selection. Re-focusing or selecting here could hide a broken recovery.
    await p.send('Input.insertText', { text: 'Second scribe' });
    assert.equal(await text(p, nameNote), '', 'typing clears the refusal');
    assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(nameField)}).hasAttribute('aria-invalid')`), false);
    await p.key('Enter');
    await promptReady(p, workspace, 'second-scribe', 'Second scribe');
    const second = invitation(p, workspace, 'Second scribe', 2);
    assert.notEqual(second.operation_id, first.operation_id, 'the new name starts another invitation');
    assert.deepEqual(p.errors, []);
  });

  await check('forms invite once the person no longer organises the outcome, before the page has read it, Core refuses in plain words and nothing is written or shown', async () => {
    const workspace = await outcome('Invite, handed on', { team: [facts.agent] });
    const p = await open('invite-handed-on', workspace);
    const before = await files();
    await openLine(p); await type(p, 'Late helper');
    // The page reads nothing more: it still believes the person owns the outcome.
    p.intercept(payload => typeof payload?.name === 'string');
    await control({ method: 'outcome_change', operation_id: 'invite-handed-on-owner', sender: facts.actor, workspace_id: workspace, owner: facts.agent });
    await until(async () => (await view('workspace', { workspace_id: workspace })).workspace.owner_id === facts.agent, 'Core has the new owner');
    assert.equal(await visible(p, '#invite-agent'), true, 'the page still shows the invite');
    const sent = p.calls.length;
    await p.key('Enter');
    const refusal = 'Only the outcome\'s owner or its coordinator can invite an agent to it.';
    await until(async () => (await said(p)) === refusal, 'Core\'s refusal in plain words');
    assert.equal(invites(p, sent).length, 1, 'the page asked, and Core refused');
    assert.equal(await visible(p, '#invite-prompt-text'), false, 'no prompt');
    assert.deepEqual(await files(), before, 'no sign-in file');
    assert.equal((await view('actors', { kind: 'agent' })).items.some(item => item.id === 'late-helper'), false, 'no agent registered');
    await fits(p, 'refused, no longer organising');
    p.intercept(null);
    for (const entry of p.held.splice(0)) await p.release(entry);
    // Once the page reads the outcome, the invite goes, and the refusal stays said.
    await until(async () => !await visible(p, '#invite-agent'), 'the page learns the person no longer organises it');
    assert.equal(await said(p), refusal);
    await fits(p, 'refused, the invite gone');
    assert.deepEqual(p.errors, []);
  });

  await check('forms invite a member who does not organise the outcome is offered no invite, and is offered it once the outcome is handed to them', async () => {
    const workspace = await outcome('Invite, a member only', { team: [facts.agent], owner: facts.agent });
    const p = await open('invite-member', workspace);
    await until(async () => (await teamNames(p)).length >= 2, 'the team shows');
    const checkMember = async () => {
      assert.equal((await view('workspace', { workspace_id: workspace })).workspace.owner_id, facts.agent);
      assert.equal(await p.evaluate(`[...document.querySelectorAll('${outcomeAdd},${newChoice},.team-add-agent,${agentDraft}')]
        .some(e => e.getClientRects().length)`), false, 'a member has no visible invitation control');
      assert.equal(invites(p).length, 0);
    };
    const handBack = async operation_id => {
      await control({ method: 'outcome_change', operation_id, sender: facts.agent, workspace_id: workspace, owner: facts.actor });
      await until(() => drawn(p, outcomeAdd), 'the owner can now add to the team');
      assert.equal((await view('workspace', { workspace_id: workspace })).workspace.owner_id, facts.actor);
      // Complete · Archive appearing above Team moves the button before the press.
      await until(() => drawn(p, '#target-panel .tg-end'), 'the target card offers its owner Complete · Archive');
      assert.equal(await p.evaluate('window.inviteMemberPage'), true, 'ownership changed on the original page');
    };
    await checkMember();
    await p.evaluate('window.inviteMemberPage = true');
    await shot(p, 'invite-member-only-1440');

    // The picker creates its choices on open. Revoke access while New agent
    // is present so closing its parent cannot mask a stale permission.
    await handBack('invite-member-handed-back');
    await press(p, outcomeAdd);
    await until(() => drawn(p, newChoice), 'the owner sees New agent before handoff');
    await control({ method: 'outcome_change', operation_id: 'invite-member-handed-on', sender: facts.actor, workspace_id: workspace, owner: facts.agent });
    await until(async () => !await visible(p, outcomeAdd), 'the member loses Add');
    await checkMember();
    assert.ok(await p.evaluate(`[...document.querySelectorAll(${JSON.stringify(newChoice)})].every(e => e.hidden)`),
      'New agent must itself be hidden or absent for a member');

    await handBack('invite-member-restored');
    await openFromOutcome(p, workspace);
    assert.equal(invites(p).length, 0, 'opening the draft sends no invitation');
    assert.equal(p.calls.some(c => c.payload?.kind === 'workspace.hosted_seat_add'), false);
    assert.deepEqual(p.errors, []);
  });

  await check('forms invite while the invitation is out the line says Inviting… and a second Return sends nothing; an answer lost then sends the same invitation, which Core takes once', async () => {
    const workspace = await outcome('Invite, a lost answer');
    const p = await open('invite-lost', workspace);
    const id = 'patient-helper', name = 'Patient helper';
    await startCreation(p, workspace, name);
    let hold = true;
    p.intercept(payload => payload?.kind === 'workspace.agent_invite' && hold && !(hold = false));
    await p.key('Enter');
    await until(() => p.held.some(entry => entry.payload?.kind === 'workspace.agent_invite'), 'the answer is held');
    const first = invitation(p, workspace, name);
    const working = async where => {
      const status = draft + ' .agent-creation-state[role=status][data-phase=working]';
      assert.equal(await creationVisible(p, status), true, where);
      assert.equal(await text(p, status), 'Creating the invitation…', where);
      assert.equal(await creationVisible(p, draft + ' ' + submit + ':disabled'), true, where);
      assert.equal(await creationVisible(p, draft + ' fieldset:disabled'), true, where);
      assert.equal(await creationVisible(p, nameField), true, where);
      assert.deepEqual(await p.evaluate(`(i => [document.activeElement === i, i.readOnly, i.value])
        (document.querySelector(${JSON.stringify(nameField)}))`), [true, true, name], where);
      await noPrompt(p);
    };
    await working('the invitation is pending');
    await p.key('Enter');
    await fits(p, 'inviting', { scope: draft, check: working });
    assert.deepEqual(invitation(p, workspace, name), first, 'a second Return sends nothing');
    // The reply is lost after commit. Operation lookup confirms the agent
    // but cannot supply the private prompt attached to the command response.
    await p.fail(p.held.splice(0, 1)[0]);
    const recovery = await checkRetry(p, id, 'The agent was added. Retry the saved request to write its sign-in file.');
    assert.ok(p.calls.some(({ payload }) => payload?.name === 'operation' && payload.args?.operation_id === first.operation_id));
    await registered(p, workspace, id, name);
    assert.deepEqual((await files()).filter(f => f.actor === id).map(f => f.mode), ['0o600']);
    await fits(p, 'a lost answer', recovery);
    assert.deepEqual(invitation(p, workspace, name), first, 'no automatic second invitation');
    await replay(p, recovery.retry, first);
    await promptReady(p, workspace, id, name);
    assert.deepEqual(invitation(p, workspace, name, 2), first, 'Continue sends exactly the saved invitation');
    assert.deepEqual(p.errors, []);
  });

  await check('forms invite a sign-in file that could not be written says so with Try again, which writes it with the same invitation', async () => {
    const workspace = await outcome('Invite, a file not written');
    const p = await open('invite-not-written', workspace);
    const id = 'quiet-helper', name = 'Quiet helper', before = await files();
    await startCreation(p, workspace, name);
    await control({ method: 'sign_in_folder', writable: false });
    try {
      await p.key('Enter');
      const message = await until(async () => {
        const words = await text(p, footer(id) + ' .agent-creation-state[data-phase=error]');
        return words?.startsWith('Quiet helper is on the team, but its sign-in file could not be written in ') && words;
      }, 'the unwritten file is explained on this agent’s card');
      assert.ok(message.endsWith('. Try again: the same invitation writes it, and nothing else is repeated.'));
      const recovery = await checkRetry(p, id, message);
      const first = invitation(p, workspace, name);
      const prior = await view('operation', { operation_id: first.operation_id });
      assert.deepEqual([prior.status, prior.recorded, prior.result.agent.id], ['committed', true, id]);
      await registered(p, workspace, id, name);
      assert.equal(await p.evaluate(`document.activeElement.matches(${JSON.stringify(setup(id))})`), true, 'focus follows the confirmed agent');
      assert.deepEqual(await files(), before, 'no file was written');
      await fits(p, 'not written, Try again', recovery);
      await control({ method: 'sign_in_folder', writable: true });
      await replay(p, recovery.retry, first);
      await promptReady(p, workspace, id, name);
      assert.deepEqual(invitation(p, workspace, name, 2), first, 'the saved invitation writes the file');
      assert.deepEqual(p.errors, []);
    } finally {
      await control({ method: 'sign_in_folder', writable: true });
    }
  });

  // The page keeps an invitation only while it is open (item 525): after a reload, or a move to another outcome, the
  // same name typed again is a new request, and Core gives back the agent the first one put on the team.
  const reload = async p => {
    const loaded = await p.evaluate('(window.documentOrigin??=performance.timeOrigin)');
    await p.send('Page.reload', {});
    await until(() => quiet(p, `document.body.dataset.ready === 'true' && (window.documentOrigin??=performance.timeOrigin) !== ${loaded}`), 'the page loads again');
    await until(() => visible(p, '#invite-agent'), 'the invite is offered again');
  };
  // Waits for what became of an invitation: its prompt, or words that are not Inviting….
  const answered = p => until(async () => await visible(p, '#invite-prompt-text') || !['', 'Inviting…', null].includes(await said(p)), 'the invitation is answered');
  const given = async (p, name, id, sent, first) => {
    assert.equal(await said(p), '', 'nothing refused');
    assert.equal(await visible(p, '#invite-prompt-text'), true, 'the prompt shows');
    const [request, ...more] = invites(p, sent);
    assert.deepEqual(more, [], 'one invitation');
    assert.notEqual(request.operation_id, first.operation_id, 'a new request: the page kept nothing');
    assert.equal(await text(p, '#team-invite .invite-said'), `${name} is on the team. Paste this into Claude Code:`);
    assert.ok((await text(p, '#invite-prompt-text')).includes(`You are ${name}, an agent in Theseus`));
    assert.deepEqual((await files()).filter(file => file.actor === id).map(file => [file.name, file.mode, file.regular, file.mine]),
      [[`${id}.profile.json`, '0o600', true, true]], 'its one sign-in file, private');
    assert.deepEqual((await view('actors', { kind: 'agent' })).items.filter(item => item.id === id).map(item => item.name), [name], 'registered once');
    assert.equal((await view('workspace_members', { workspace_id: first.target.workspace_id })).items.filter(item => item.actor_id === id).length, 1, 'on the team once');
    await until(async () => (await teamNames(p)).filter(n => n === name).length === 1, 'the team shows it once');
  };

  await check('forms invite after a sign-in file not written and a reload, the same name typed again gives back the same agent and writes its file', async () => {
    const workspace = await outcome('Invite, typed again after a reload');
    const p = await open('invite-retyped-reload', workspace);
    await openLine(p); await type(p, 'Late scribe');
    const before = p.calls.length;
    await control({ method: 'sign_in_folder', writable: false });
    try {
      await p.key('Enter');
      await until(async () => (await said(p))?.startsWith('Late scribe is on the team, but its sign-in file could not be written in '), 'the file not written is said');
    } finally {
      await control({ method: 'sign_in_folder', writable: true });
    }
    const [first] = invites(p, before);
    assert.equal((await files()).some(file => file.actor === 'late-scribe'), false, 'no sign-in file yet');
    await reload(p);
    assert.equal(await visible(p, '#invite-prompt-text'), false);
    const sent = p.calls.length;
    await openLine(p); await type(p, 'Late scribe'); await p.key('Enter');
    await answered(p);
    await given(p, 'Late scribe', 'late-scribe', sent, first);
    await fits(p, 'given back after a reload');
    assert.deepEqual(p.errors, []);
  });

  await check('forms invite after a lost answer and a move to another outcome and back, the same name typed again gives back the same agent with its file', async () => {
    const workspace = await outcome('Invite, typed again after a lost answer');
    const elsewhere = await outcome('Invite, somewhere else');
    const p = await open('invite-retyped-moved', workspace);
    await openLine(p); await type(p, 'Night scribe');
    let hold = true;
    p.intercept(payload => payload?.kind === 'workspace.agent_invite' && hold && !(hold = false));
    const before = p.calls.length;
    await p.key('Enter');
    await until(() => p.held.some(entry => entry.payload?.kind === 'workspace.agent_invite'), 'the answer is held');
    await p.fail(p.held.splice(0, 1)[0]);
    await until(async () => (await said(p))?.startsWith('Not confirmed: '), 'the lost answer is said');
    p.intercept(null);
    const [first] = invites(p, before);
    const written = (await files()).filter(file => file.actor === 'night-scribe');
    assert.equal(written.length, 1, 'Core took it and its file was written; only the answer was lost');
    for (const place of [elsewhere, workspace]) {
      const loaded = await p.evaluate('(window.documentOrigin??=performance.timeOrigin)');
      await p.send('Page.navigate', { url: `${facts.origin}/?workspace=${place}` });
      await until(() => quiet(p, `document.body.dataset.ready === 'true' && (window.documentOrigin??=performance.timeOrigin) !== ${loaded}`), `the outcome ${place} opens`);
      await until(() => visible(p, '#invite-agent'), `the invite is offered on ${place}`);
    }
    const sent = p.calls.length;
    await openLine(p); await type(p, 'Night scribe'); await p.key('Enter');
    await answered(p);
    await given(p, 'Night scribe', 'night-scribe', sent, first);
    assert.deepEqual((await files()).filter(file => file.actor === 'night-scribe'), written, 'the file written then is kept as it is');
    assert.deepEqual(p.errors, []);
  });

  await check('forms invite on a phone by touch the line and the prompt fit at 320, 375 and 390 and on a laptop, in light and dark', async () => {
    const workspace = await outcome('Invite on a phone, with a title long enough to wrap on the narrowest screen');
    const p = await open('invite-phone', workspace);
    await phone(p, 320, 568); await painted(p);
    await tap(p, '#outcome-tab-agents');
    await until(() => visible(p, '#outcome-tab-agents[aria-selected=true]'), 'the Agents tab is active');
    await createCodex(p, workspace, 'Phone helper', 'phone-helper', tap);
    assert.deepEqual(p.errors, []);
  });
}

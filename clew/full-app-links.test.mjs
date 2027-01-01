import assert from 'node:assert/strict';
import test from 'node:test';
import { handOffLinks, fullAppPath } from './src/full-app-links.mjs';

const location = new URL('https://board.test/clew/?topic=trees');
function draw(href) {
  const link = new URL(href, location);
  link.ownerDocument = { location };
  handOffLinks({ querySelectorAll: () => [link] });
  return link;
}

test('Notebook links keep their scope, encoded query and exact revision', () => {
  for (const path of ['', '/', '/clew', '/clew/']) {
    for (const query of ['?topic=trees&page=a', '?workspace=field&page=b%2Bc&revision=17', '?page=x&revision=2&topic=t']) {
      const link = draw(path + query);
      assert.equal(link.href, location.origin + '/' + query);
      assert.equal(link.target, '_blank');
      assert.equal(link.rel, 'noopener noreferrer');
    }
  }
});

test('ordinary places, other sites, credentials and unrelated paths stay unchanged', () => {
  for (const href of ['?topic=trees', '?topic=trees&message=m-1', '?topic=trees&message=m-1&land=dossier',
    '?topic=t&at=unread', '?topic=t&at=latest', '?topic=t&message=m-1&land=question',
    '?topic=t&message=m-1&land=only', '?outcome=trees', '?topic=trees#thread-window=private',
    '?revision=1', '?subpage=x', '?q=page=x', '?topic=trees#?page=x', '/search?page=x',
    'https://elsewhere.test/?page=x', 'https://reader@board.test/?page=x']) {
    const link = draw(href);
    assert.equal(link.href, new URL(href, location).href);
    assert.equal(link.target, undefined);
    assert.equal(link.rel, undefined);
  }
});

test('defer full-app views, deep links and menu actions to the shared router', () => {
  for (const query of [
    '?topic=t&wiki=wiki-t', '?topic=t&wiki=wiki-t&page=kp-a&section=The+orchard',
    '?topic=t&view=knowledge', '?topic=t&view=agents',
    '?image=media-1&message=m-1', '?conversation=w', '?workspace=w', '?pipeline=w',
    '?pipeline=w&item=42', '?cards=n-1', '?topic=t#act=topic-settings',
    '?topic=t&message=m-1#act=discussion-answer&choice=fact%3Aone',
    '?people', '?person=p', '?measurements=w', '?team=w', '?workspace=w&tool=a', '?health',
  ]) {
    const link = draw(query);
    assert.equal(link.href, location.origin + '/' + query);
    assert.equal(link.target, '_blank');
    assert.equal(fullAppPath(new URL(query, location)), '/' + query);
  }
  assert.equal(fullAppPath(new URL('?topic=t&page=n#thread-window=private', location)), '/?topic=t&page=n');
});

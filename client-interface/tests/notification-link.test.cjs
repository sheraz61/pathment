/**
 * Clicking a notification opens what it is about, in the clan it is about.
 *
 * The second half reads every link the server writes and checks a page exists
 * for it. Three of them led to a 404 for months, because nothing on either side
 * ever compared the two lists.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const link = {};
vm.runInNewContext(
  ts.transpileModule(read('lib/utils/notification-link.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText,
  { exports: link, module: { exports: link } },
);

const { notificationHref, clanToOpen } = link;

test('a link that is right is left alone', () => {
  const row = { actionUrl: '/mentor/approvals?task=t1' };
  assert.equal(notificationHref(row, 'mentor', ['mentor']), '/mentor/approvals?task=t1');
  assert.equal(notificationHref({ actionUrl: null }, 'mentor', ['mentor']), null);
});

test('rows written before the links were fixed still open', () => {
  assert.equal(notificationHref({ actionUrl: '/' }, 'mentee', ['mentee']), '/mentee/dashboard');
  assert.equal(notificationHref({ actionUrl: '/mentee/profile/progress' }, 'mentee', ['mentee']), '/mentee/gamification');
  assert.equal(
    notificationHref({ actionUrl: '/admin/clans/r1?tab=shortlist' }, 'admin', ['admin']),
    '/admin/pools/rounds/r1?tab=selection',
  );
  assert.equal(notificationHref({ actionUrl: '/admin/top-performers' }, 'mentor', ['mentor']), '/mentor/top-performers');
  assert.equal(notificationHref({ actionUrl: '/admin/top-performers' }, 'admin', ['admin']), '/admin/top-performers');
});

test('a mentor told about a post reads it as a mentor', () => {
  const row = { actionUrl: '/mentee/community', relatedEntityType: 'community_post', relatedEntityId: 'p1' };
  assert.equal(notificationHref(row, 'mentor', ['mentor']), '/mentor/community?post=p1');
  assert.equal(notificationHref(row, 'mentee', ['mentee']), '/mentee/community?post=p1');
  // Holding both, the link's own portal stands.
  assert.equal(notificationHref(row, 'mentor', ['mentor', 'mentee']), '/mentee/community?post=p1');
});

test('the clan is switched only when it is another clan they hold', () => {
  const held = { mentor: [{ id: 'a' }, { id: 'b' }], mentee: [{ id: 'c' }] };
  const at = { mentor: 'a', mentee: 'c' };
  const go = (clanId, href, now = at) => {
    const found = clanToOpen({ clanId }, href, held, now);
    return found && `${found.portal}:${found.clanId}`;
  };

  assert.equal(go('b', '/mentor/review'), 'mentor:b');
  assert.equal(go('a', '/mentor/review'), null);
  assert.equal(go('zzz', '/mentor/review'), null, 'a clan they have left');
  assert.equal(go('b', '/mentor/review', { mentor: 'all', mentee: 'c' }), null, 'All clans already has it');
  assert.equal(go('c', '/mentee/tasks', { mentor: 'a', mentee: 'pool:p' }), 'mentee:c');
  assert.equal(go('b', '/admin/requests'), null);
  assert.equal(go(null, '/mentor/review'), null);
});

test('the bell and the full list open a notification the same way', () => {
  for (const file of ['components/shared/NotificationDrawer.tsx', 'components/shared/notifications/NotificationsPage.tsx']) {
    const source = read(file);
    assert.match(source, /useOpenNotification\(/, file);
    assert.doesNotMatch(source, /push\([^)]*actionUrl/, `${file} must not skip the clan switch`);
  }
});

/** Every address under app/, with [param] as a wildcard and (groups) removed. */
function pages(dir = path.join(ROOT, 'app'), at = []) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return pages(path.join(dir, entry.name), entry.name.startsWith('(') ? at : [...at, entry.name]);
    }
    return entry.name === 'page.tsx' ? [at] : [];
  });
}

function linksIn(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return linksIn(file);
    if (!entry.name.endsWith('.js')) return [];
    const source = fs.readFileSync(file, 'utf8');
    // Everything from `actionUrl:` to the end of its line, which covers a
    // choice between two links as well as a single one.
    return [...source.matchAll(/actionUrl:([^\n]*(?:\n\s*[?:][^\n]*)*)/g)].flatMap(([, rest]) =>
      [...rest.matchAll(/(['`])(\/[^'`]*)\1/g)].map(([, , url]) => ({ file: entry.name, url })));
  });
}

test('every link the server writes has a page', () => {
  const known = pages();
  const found = linksIn(path.join(ROOT, '..', 'server', 'src', 'services'));
  assert.ok(found.length > 80, `only ${found.length} links were read, so the search has stopped matching`);

  const dead = found.filter(({ url }) => {
    // Nested templates inside ${} would split wrongly, so blank them first.
    const parts = url.replace(/\$\{[^}]*\}/g, '*').split(/[?#]/)[0].split('/').filter(Boolean);
    return !known.some((page) => page.length === parts.length
      && page.every((name, i) => name === parts[i] || name.startsWith('[') || (parts[i] === '*' && i === 0)));
  });
  assert.deepEqual(dead, []);
});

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

/** Every page address written out in the server's services and workers. */
function linksIn(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return linksIn(file);
    if (!entry.name.endsWith('.js')) return [];
    // Expressions are blanked first, or a quote inside one ends the link early.
    const source = fs.readFileSync(file, 'utf8').replace(/\$\{[^{}]*\}/g, '*');
    return [...source.matchAll(/(['`])(\/(?:admin|mentor|mentee|programs|\*)\/[^'`\s]+)\1/g)].map(([, , url]) => url);
  });
}

const SERVER = path.join(ROOT, '..', 'server');
const written = [...new Set(['services', 'workers'].flatMap((dir) => linksIn(path.join(SERVER, 'src', dir))))].sort();

test('every link the server writes has a page', () => {
  const known = pages();
  assert.ok(written.length > 40, `only ${written.length} links were read, so the search has stopped matching`);

  const dead = written.filter((url) => {
    const parts = url.split(/[?#]/)[0].split('/').filter(Boolean);
    return !known.some((page) => page.length === parts.length
      && page.every((name, i) => name === parts[i] || name.startsWith('[') || (parts[i] === '*' && i === 0)));
  });
  assert.deepEqual(dead, []);
});

/**
 * The phone app is another repository and cannot see this one. It keeps a copy
 * of this list and fails its own tests when a link has no screen, so a new link
 * has to be written down here and copied there.
 */
test('the list the phone app is checked against is up to date', () => {
  const file = path.join(SERVER, 'contracts', 'notification-links.json');
  if (process.env.UPDATE_NOTIFICATION_LINKS) fs.writeFileSync(file, `${JSON.stringify(written, null, 2)}\n`);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(file, 'utf8')),
    written,
    'Run this test with UPDATE_NOTIFICATION_LINKS=1, then copy server/contracts/notification-links.json to contracts/ in pathment-mobile and run its tests.',
  );
});

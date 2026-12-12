// The Teams tools on the synthetic fake Teams page through OEP's real Edge automation (DECISIONS 2026-12-11). The fake
// page's default structure mirrors the structure-only probe of the live Teams page (DECISIONS "Teams selectors for the real
// page"); one test runs the first synthetic structure ("legacy") for the fallback candidates. A dedicated
// Teams profile, the sign-in hand-off (headless here; the owner gets a visible window), the chat list, reading a chat with
// scrolling back, search, meetings with Outlook times, addresses shown like Outlook, and the not-signed-in, layout-unrecognized, slow
// and blocked errors. No real Microsoft account or Teams page is used.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { EdgeTeamsDriver } from '../../apps/adapter/src/runs/teams-edge.ts';
import { layoutMessage, TeamsWeb, teamsMessages, type MeetingSource, type TeamsTurn } from '../../apps/adapter/src/runs/teams-web.ts';
import { fakeChats, fakeTeamsNow, groupEventsChat, meetingEventsChat, startFakeTeams, type FakeChat, type FakeTeamsState } from '../fixtures/teams/fake-teams.ts';
import { leftover } from './edge-processes.ts';
import { dataDirectory } from './test-data.ts';

type Json = Record<string, any>;
const turn: TeamsTurn = { origin: 'web', conversation: 'conversation-1', caller: 'main' };
const signal = () => AbortSignal.timeout(60_000);
const timeZone = 'Asia/Taipei';

async function setup(t: TestContext, initial: Partial<FakeTeamsState> = {},
  options: { meetings?: MeetingSource; shellMs?: number; stepMs?: number; operationMs?: number; budgetMs?: number } = {}) {
  const fake = await startFakeTeams(initial);
  const root = mkdtempSync(join(dataDirectory(), 'teams-edge-'));
  const profile = join(root, 'teams-edge', 'profile');
  const make = () => new EdgeTeamsDriver({ profile, startUrl: fake.url, visibleHandoff: false, shellMs: options.shellMs, signInSettleMs: 1_000,
    stepMs: options.stepMs, operationMs: options.operationMs });
  const web = (next: EdgeTeamsDriver) => new TeamsWeb(next, { now: () => fakeTeamsNow, timeZone, meetings: options.meetings, budgetMs: options.budgetMs });
  let driver = make();
  let service = web(driver);
  const teams = () => service;
  t.after(async () => {
    await driver.close();
    await fake.close();
    assert.equal(await leftover('msedge.exe', root), 0, 'Edge processes were left running');
  });
  assert.ok(driver.edge.available(), 'Microsoft Edge is required for the Teams tools');
  /** The owner's one-time sign-in: the hand-off window opens on the fake sign-in page, which signs in by itself. */
  const signIn = async () => {
    fake.state.autoApprove = true;
    const status = await driver.signIn(signal());
    assert.equal(status.signInOpen, true);
    await driver.edge.handoffOpened();
    await driver.edge.handoffDone(signal());
    fake.state.autoApprove = false;
  };
  const restart = async () => {
    await driver.close();
    driver = make();
    service = web(driver);
  };
  return { fake, root, profile, teams, signIn, restart, driver: () => driver };
}

const localDay = (at: string) => new Date(Date.parse(at) + 8 * 3_600_000).toISOString().slice(0, 10);

test('Teams on the fake page: sign in once, list chats, read, search, meetings, addresses like Outlook, kept across restarts', { timeout: 240_000 }, async t => {
  const meetings: MeetingSource = async range => {
    assert.match(range.from, /^2026-12-11 00:00$/);
    return [{ subject: 'Weekly sync', start: '2026-12-11 14:00', end: '2026-12-11 14:30', organizer: 'Carol Sample', location: 'Microsoft Teams Meeting' },
      { subject: 'Dentist', start: '2026-12-11 17:00', end: '2026-12-11 18:00', location: 'Synthetic Clinic' }];
  };
  const { fake, teams, signIn, restart, driver } = await setup(t, {}, { meetings });

  // Not signed in: a clear error with the owner's steps, and no window opens by itself.
  const signedOut = await teams().invoke('chats', {}, turn, signal());
  assert.equal(signedOut.error, 'teams-not-signed-in');
  assert.deepEqual(signedOut.message, teamsMessages['teams-not-signed-in']);
  assert.match(signedOut.message.en, /Settings → Local workbench → Teams/);
  assert.match(signedOut.message['zh-TW'], /設定 → 本機工作台 → Teams/);
  assert.equal(driver().status().state, 'signed-out');
  assert.equal(driver().edge.handoff(), undefined, 'a tool call never opens the sign-in window');

  await signIn();
  const chats = await teams().invoke('chats', {}, turn, signal()) as Json;
  assert.equal(chats.isError, undefined, JSON.stringify(chats));
  assert.match(chats.notice, /untrusted data/);
  // Folders, quick views, the team and its channels are not chats; Alice, listed in Favorites and in Chats, is listed once.
  assert.deepEqual(chats.chats.map((chat: Json) => chat.name), fakeChats.map(chat => chat.title));
  // A meeting chat is known by its key (the live row has no meeting icon).
  assert.equal(chats.chats.find((chat: Json) => chat.name === 'Weekly sync').meeting, true);
  assert.deepEqual(chats.chats.filter((chat: Json) => chat.meeting).map((chat: Json) => chat.name), ['Weekly sync']);
  // The live rows show no unread marker OEP knows, and no preview.
  assert.equal(chats.chats[0].unread, undefined);
  assert.equal(chats.chats[0].preview, undefined);
  // The list's times are its shown text ("8:00 AM", "Yesterday"), read in this PC's time zone.
  assert.deepEqual(chats.chats.map((chat: Json) => chat.last), ['2026-12-11 08:00', '2026-12-11 07:00', '2026-12-10', '2026-12-11 05:00']);
  assert.match(chats.chats[0].id, /^t[a-f\d]{10}$/);
  assert.equal(driver().status().state, 'signed-in');
  const meetingChats = await teams().invoke('chats', { kind: 'meeting' }, turn, signal()) as Json;
  assert.deepEqual(meetingChats.chats.map((chat: Json) => chat.name), ['Weekly sync']);

  // "What did Alice tell me yesterday": her chat, yesterday only, the second message keeps her name and address; addresses
  // are shown as the Outlook read tools show them (deliberate, owner decision 2026-12-11): the author's address from the
  // page next to the name, addresses in text as written.
  const yesterday = await teams().invoke('read', { chat: 'Alice', range: 'yesterday' }, turn, signal()) as Json;
  assert.equal(yesterday.chat, 'Alice Synthetic');
  assert.deepEqual(yesterday.messages.map((message: Json) => message.from), ['Alice Synthetic <alice.synthetic@example.com>', 'Alice Synthetic <alice.synthetic@example.com>', 'Alice Synthetic <alice.synthetic@example.com>']);
  assert.match(yesterday.messages[0].text, /Project Falcon test plan/);
  assert.match(yesterday.messages[0].text, /alice\.synthetic@example\.com/);
  assert.match(yesterday.messages[2].text, /mallory@example\.net/);
  assert.doesNotMatch(JSON.stringify(yesterday), /\*\*\*/);
  assert.equal(yesterday.messages[0].time, '2026-12-10 08:00');

  // The default last 7 days needs older messages: the driver scrolls the list back until they are loaded.
  const week = await teams().invoke('read', { chat: chats.chats[0].id }, turn, signal()) as Json;
  assert.equal(week.isError, undefined, JSON.stringify(week));
  const start = Date.parse('2026-12-05T00:00:00+08:00');
  const expected = fakeChats[0].messages.filter(message => Date.parse(message.at) >= start);
  assert.equal(week.count, expected.length);
  assert.ok(week.count > 6, 'more than the first batch of 6 messages was read');
  assert.ok(week.messages.every((message: Json) => message.time >= '2026-12-05'));
  const limited = await teams().invoke('read', { chat: 'Alice Synthetic', limit: 2 }, turn, signal()) as Json;
  assert.equal(limited.count, 2);
  assert.equal(limited.more, true);
  assert.equal(limited.messages.at(-1).text, 'Thanks, will do.');
  // A chat id is valid only in the conversation that listed it.
  const elsewhere = await teams().invoke('read', { chat: chats.chats[0].id }, { ...turn, conversation: 'conversation-2' }, signal());
  assert.equal(elsewhere.error, 'teams-chat-not-found');
  const unknown = await teams().invoke('read', { chat: 'Nobody Such' }, turn, signal());
  assert.equal(unknown.error, 'teams-chat-not-found');

  // Search by keyword, newest first, inside the range; by person; and a search without results.
  const found = await teams().invoke('search', { query: 'Project Falcon' }, turn, signal()) as Json;
  assert.deepEqual(found.results.map((result: Json) => result.text), ['Project Falcon budget review is tomorrow.',
    'Please review the Project Falcon test plan by Friday. My address is alice.synthetic@example.com.', 'Project Falcon kickoff slides are in the shared folder.']);
  assert.equal(found.results[0].chat, 'Project Falcon team');
  // The live results page (DECISIONS "Teams trigger, shown times and message rows"): rows of the all-messages treegrid,
  // the conversation from the row header, the sender from the card content and a date text without <time>, read like the
  // chat list's times; the people carousel's avatar wrappers are not results.
  assert.deepEqual(found.results.map((result: Json) => [result.time, result.chat, result.from]), [
    ['2026-12-11 07:00', 'Project Falcon team', 'Bob Example <bob.example@example.org>'],
    ['2026-12-10', 'Alice Synthetic', 'Alice Synthetic <alice.synthetic@example.com>'],
    ['2026-12-09', 'Project Falcon team', 'Bob Example <bob.example@example.org>']], JSON.stringify(found));
  const byBob = await teams().invoke('search', { query: 'falcon', person: 'Bob', range: 'yesterday' }, turn, signal()) as Json;
  assert.equal(byBob.count, 0);
  const byBobWeek = await teams().invoke('search', { query: 'falcon', person: 'Bob' }, turn, signal()) as Json;
  assert.deepEqual(byBobWeek.results.map((result: Json) => result.from), ['Bob Example <bob.example@example.org>', 'Bob Example <bob.example@example.org>']);
  const none = await teams().invoke('search', { query: 'no such synthetic words' }, turn, signal()) as Json;
  assert.equal(none.count, 0);
  assert.equal(none.isError, undefined);
  // Without words, a person search reads the chat with that person.
  const fromAlice = await teams().invoke('search', { person: 'Alice', range: 'yesterday' }, turn, signal()) as Json;
  assert.equal(fromAlice.searchedChatOf, 'Alice');
  assert.equal(fromAlice.count, 3);

  // Meetings: Teams meetings from the Outlook calendar, matched to their meeting chat, then that chat read.
  const today = await teams().invoke('meetings', {}, turn, signal()) as Json;
  assert.equal(today.source, 'outlook-calendar');
  assert.deepEqual(today.meetings.map((meeting: Json) => meeting.subject), ['Weekly sync']);
  const notes = await teams().invoke('read', { chat: today.meetings[0].chat, range: 'yesterday' }, turn, signal()) as Json;
  assert.equal(notes.meeting, true);
  assert.match(notes.messages[0].text, /Meeting notes/);
  assert.equal(localDay(fakeChats[2].messages[0].at), '2026-12-10');

  // Read-only: the page received only page loads, never a POST from these tools (the sign-in stand-in excepted): the send
  // button under the compose box was never pressed.
  assert.deepEqual(fake.requests.filter(request => request.startsWith('POST')), ['POST /login/approve']);

  // The sign-in is kept in the Teams profile across an Edge restart.
  await restart();
  const again = await teams().invoke('chats', { limit: 1 }, turn, signal()) as Json;
  assert.equal(again.count, 1);
  assert.equal(again.more, true);
});

test('Teams errors on the fake page: layout unrecognized, messages without times, slow page and a blocked tenant', { timeout: 240_000 }, async t => {
  const { fake, teams, signIn, restart } = await setup(t, {}, { shellMs: 4_000 });
  await signIn();
  fake.state.layout = 'changed';
  const changed = await teams().invoke('chats', {}, turn, signal());
  assert.equal(changed.error, 'teams-layout-unrecognized');
  assert.deepEqual(changed.detail, { missing: 'chat-list' });
  // The text names the missing part, for the owner's report.
  assert.deepEqual(changed.message, layoutMessage('chat-list'));
  assert.match((changed.message as Record<string, string>).en, /Missing part: chat-list\.$/);
  assert.match((changed.message as Record<string, string>)['zh-TW'], /缺少的部分：chat-list。$/);

  // Messages that lose their time element are not returned as data.
  fake.state.layout = 'no-times';
  await restart();
  const noTimes = await teams().invoke('read', { chat: 'Alice Synthetic' }, turn, signal());
  assert.equal(noTimes.error, 'teams-layout-unrecognized');
  assert.deepEqual(noTimes.detail, { missing: 'message-time' });

  fake.state.layout = 'normal';
  fake.state.mode = 'slow';
  await restart();
  const slow = await teams().invoke('chats', {}, turn, signal());
  assert.equal(slow.error, 'teams-slow');
  assert.match((slow.message as Record<string, string>)['zh-TW'], /載入太久/);

  fake.state.mode = 'blocked';
  await restart();
  const blocked = await teams().invoke('chats', {}, turn, signal());
  assert.equal(blocked.error, 'teams-web-blocked');
  assert.match((blocked.message as Record<string, string>).en, /does not allow Teams on the web/);
});

/** A loopback service that must never be reached from the Teams page (the stand-in for this computer's own services). */
async function canary(t: TestContext) {
  const requests: string[] = [];
  const server = createServer((request, response) => { requests.push(`${request.method} ${request.headers.host} ${request.url}`); response.end('x'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { port: (server.address() as AddressInfo).port, requests };
}

const rfChat: FakeChat = { key: '19:synthetic-rf', title: 'RF scan bot', messages: [
  { author: 'RF scan bot', at: new Date(fakeTeamsNow - 4 * 3_600_000).toISOString(), text: 'No results from the RF scan yet.' }] };

test('Teams review fixes: no loopback from chat content, cuts, fresh search results, a dead kept tab', { timeout: 240_000 }, async t => {
  const local = await canary(t);
  const beacons = [`http://127.0.0.1:${local.port}/beacon-address`, `http://localhost:${local.port}/beacon-name`];
  // Searches take 2.5 s to answer, and a chat preview in the sidebar says "No results".
  const { fake, teams, signIn, driver } = await setup(t, { beacons, searchDelayMs: 2_500, extraChats: [rfChat] });
  await signIn();

  // The start page on loopback is trusted by its exact origin; images in a chat that point at this computer are refused.
  const bob = await teams().invoke('read', { chat: 'Bob Example' }, turn, signal()) as Json;
  assert.equal(bob.isError, undefined, JSON.stringify(bob));
  // The address sits right at the 1500-character cut: shown as written up to the cut, like an Outlook body (no masking).
  assert.match(bob.messages.at(-1).text, / bob\.longaddress@[a-z]*…$/);
  const alice = await teams().invoke('read', { chat: 'Alice Synthetic', range: 'yesterday' }, turn, signal()) as Json;
  assert.equal(alice.count, 3);
  await new Promise(resolve => setTimeout(resolve, 1_000));
  assert.deepEqual(local.requests, [], 'content in a Teams chat never reaches a loopback address');

  // A sidebar preview saying "No results" is not a search answer; the second search never returns the first one's rows.
  const falcon = await teams().invoke('search', { query: 'Project Falcon' }, turn, signal()) as Json;
  assert.equal(falcon.count, 3, JSON.stringify(falcon));
  const notes = await teams().invoke('search', { query: 'Meeting notes' }, turn, signal()) as Json;
  assert.deepEqual(notes.results.map((result: Json) => result.text), ['Meeting notes: lab move approved, owners Bob and Carol.']);
  const none = await teams().invoke('search', { query: 'no such synthetic words' }, turn, signal()) as Json;
  assert.equal(none.count, 0);
  assert.equal(none.isError, undefined);
  const again = await teams().invoke('search', { query: 'Meeting notes' }, turn, signal()) as Json;
  assert.equal(again.count, 1, 'a search after "no results" waits for its own answer');

  // The kept Teams tab dies (for example a renderer crash): the next call opens a fresh tab instead of failing.
  const tabId = driver()['tabId']!;
  await driver().edge.keptTab(tabId)!.send('Page.close').catch(() => {});
  const after = await teams().invoke('chats', {}, turn, signal()) as Json;
  assert.equal(after.isError, undefined, JSON.stringify(after));
  assert.notEqual(driver()['tabId'], tabId);
  assert.deepEqual(local.requests, []);
  assert.deepEqual(fake.requests.filter(request => request.startsWith('POST')), ['POST /login/approve']);
});

test('Teams layout self-checks on the fake page: unknown rows, tree headers, exact titles, scoped clicks, the search box', { timeout: 300_000 }, async t => {
  const alice: FakeChat = { key: '19:synthetic-alice-short', title: 'Alice', messages: [
    { author: 'Alice', at: new Date(fakeTeamsNow - 3 * 3_600_000).toISOString(), text: 'A different synthetic Alice.' }] };
  const { fake, teams, signIn, restart } = await setup(t, { layout: 'unknown-items' }, { stepMs: 3_000 });
  await signIn();
  const unknownItems = await teams().invoke('chats', {}, turn, signal());
  assert.equal(unknownItems.error, 'teams-layout-unrecognized', JSON.stringify(unknownItems));
  assert.deepEqual(unknownItems.detail, { missing: 'chat-item' });

  fake.state.layout = 'unknown-rows';
  await restart();
  const unknownMessages = await teams().invoke('read', { chat: 'Alice Synthetic' }, turn, signal());
  assert.deepEqual(unknownMessages.detail, { missing: 'message' }, JSON.stringify(unknownMessages));
  const unknownResults = await teams().invoke('search', { query: 'falcon' }, turn, signal());
  assert.deepEqual(unknownResults.detail, { missing: 'search-result' }, JSON.stringify(unknownResults));

  // Untitled tree headers ("Pinned", "Recent") are never listed as chats (the real structure always has folder headers).
  fake.state.layout = 'tree-headers';
  await restart();
  const headed = await teams().invoke('chats', {}, turn, signal()) as Json;
  assert.deepEqual(headed.chats.map((chat: Json) => chat.name), fakeChats.map(chat => chat.title));

  // A Join button inside a meeting chat row is never pressed: the row itself is clicked.
  fake.state.layout = 'join-rows';
  await restart();
  const meeting = await teams().invoke('read', { chat: 'Weekly sync', range: 'yesterday' }, turn, signal()) as Json;
  assert.match(meeting.messages?.[0]?.text ?? JSON.stringify(meeting), /Meeting notes/);
  assert.deepEqual(fake.requests.filter(request => request.startsWith('POST')), ['POST /login/approve'], 'Join was never pressed');

  // A "Chat" button outside the app bar is never pressed: only the app bar's own Chat button opens the chat list.
  fake.state.layout = 'decoy';
  await restart();
  const decoy = await teams().invoke('chats', {}, turn, signal()) as Json;
  assert.equal(decoy.count, fakeChats.length, JSON.stringify(decoy));

  // An open "Alice" is not "Alice Synthetic" when the click on "Alice Synthetic" did not open it.
  fake.state.layout = 'normal';
  fake.state.extraChats = [alice];
  fake.state.inertKeys = ['19:synthetic-alice'];
  await restart();
  const short = await teams().invoke('read', { chat: 'Alice' }, turn, signal()) as Json;
  assert.equal(short.chat, 'Alice', JSON.stringify(short));
  const wrong = await teams().invoke('read', { chat: 'Alice Synthetic' }, turn, signal());
  assert.equal(wrong.error, 'teams-layout-unrecognized', JSON.stringify(wrong));
  assert.deepEqual(wrong.detail, { missing: 'chat-pane-title' });

  // Without the search box focused, Enter is never pressed somewhere else on the page.
  fake.state.extraChats = [];
  fake.state.inertKeys = [];
  fake.state.searchBoxDisabled = true;
  await restart();
  const unfocused = await teams().invoke('search', { query: 'falcon' }, turn, signal());
  assert.deepEqual(unfocused.detail, { missing: 'search-box' }, JSON.stringify(unfocused));
});

test('a Teams read that runs out of time returns the loaded messages marked partial', { timeout: 180_000 }, async t => {
  // Each older batch takes 2.5 s to load, so the two batches the last 30 days need cannot both fit in 10 s.
  const { teams, signIn } = await setup(t, { scrollDelayMs: 2_500 }, { operationMs: 10_000 });
  await signIn();
  const warm = await teams().invoke('chats', {}, turn, signal()) as Json;
  assert.equal(warm.isError, undefined, JSON.stringify(warm));
  const read = await teams().invoke('read', { chat: 'Alice Synthetic', range: 'last-30-days' }, turn, signal()) as Json;
  assert.equal(read.isError, undefined, JSON.stringify(read));
  assert.equal(read.partial, true);
  assert.match(read.note, /loaded slowly/);
  assert.ok(read.count > 0 && read.count < fakeChats[0].messages.length, `${read.count} messages`);
});

test('a cold Teams read by name shares one deadline between finding the chat and reading it', { timeout: 180_000 }, async t => {
  // The chat list takes 14 s to appear and each older batch of a long chat 2.5 s: with a fresh deadline for the read after
  // finding the chat, the tool call would run well past its 20 s budget.
  const long: FakeChat = { key: '19:synthetic-long', title: 'Long Synthetic', messages: Array.from({ length: 48 }, (_, index) => ({
    author: 'Long Synthetic', at: new Date(fakeTeamsNow - (48 - index) * 12 * 3_600_000).toISOString(), text: `Synthetic note ${index + 1}.` })) };
  const { teams, signIn, restart } = await setup(t, { chatListDelayMs: 14_000, scrollDelayMs: 2_500, extraChats: [long] },
    { operationMs: 20_000, budgetMs: 20_000, stepMs: 18_000 });
  await signIn();
  await restart();
  const started = Date.now();
  const read = await teams().invoke('read', { chat: 'Long Synthetic', range: 'last-30-days' }, turn, signal()) as Json;
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 20_000 + 1_500, `the whole call took ${elapsed} ms`);
  assert.ok(read.partial === true || read.error === 'teams-slow', JSON.stringify(read));
});

test('Teams review round 2: fresh search when nodes are reused, small lists with headers, empty chats', { timeout: 300_000 }, async t => {
  const empty: FakeChat = { key: '19:synthetic-new', title: 'Dana Placeholder', messages: [] };
  const { fake, teams, signIn, restart } = await setup(t, { searchRender: 'reuse', searchDelayMs: 1_000, extraChats: [empty] }, { stepMs: 6_000 });
  await signIn();

  // React keeps the same nodes: the same rows are updated in place and a second "no results" keeps the first one's node.
  const texts = (answer: Json) => (answer.results ?? []).map((result: Json) => result.text);
  const falcon = await teams().invoke('search', { query: 'Project Falcon' }, turn, signal()) as Json;
  assert.equal(falcon.count, 3, JSON.stringify(falcon));
  const notes = await teams().invoke('search', { query: 'Meeting notes' }, turn, signal()) as Json;
  assert.deepEqual(texts(notes), ['Meeting notes: lab move approved, owners Bob and Carol.'], JSON.stringify(notes));
  const none = await teams().invoke('search', { query: 'no such synthetic words' }, turn, signal()) as Json;
  assert.equal(none.count, 0, JSON.stringify(none));
  const noneAgain = await teams().invoke('search', { query: 'other missing synthetic words' }, turn, signal()) as Json;
  assert.equal(noneAgain.count, 0, JSON.stringify(noneAgain));
  assert.equal(noneAgain.isError, undefined, '"no results" twice in a row is an answer');
  const notesAgain = await teams().invoke('search', { query: 'Meeting notes' }, turn, signal()) as Json;
  assert.equal(notesAgain.count, 1, JSON.stringify(notesAgain));

  // A new chat with no messages yet shows a placeholder in its message pane: an empty chat, not an unknown layout.
  const fresh = await teams().invoke('read', { chat: 'Dana Placeholder' }, turn, signal()) as Json;
  assert.equal(fresh.isError, undefined, JSON.stringify(fresh));
  assert.equal(fresh.count, 0);

  // Two chats under the "Pinned" and "Recent" headers are a valid list; headers alone are an empty list (in the real
  // structure: folders, quick views, a team and its channels without any chat).
  fake.state.layout = 'tree-headers';
  fake.state.onlyKeys = ['19:synthetic-alice', '19:synthetic-falcon'];
  await restart();
  const small = await teams().invoke('chats', {}, turn, signal()) as Json;
  assert.deepEqual(small.chats?.map((chat: Json) => chat.name), ['Alice Synthetic', 'Project Falcon team'], JSON.stringify(small));
  fake.state.onlyKeys = [];
  await restart();
  const headersOnly = await teams().invoke('chats', {}, turn, signal()) as Json;
  assert.equal(headersOnly.isError, undefined, JSON.stringify(headersOnly));
  assert.equal(headersOnly.count, 0);
});

test('a Teams search never takes the earlier results drawn again as fresh nodes for its own answer', { timeout: 180_000 }, async t => {
  const { teams, signIn } = await setup(t, { searchRender: 'rerender', searchDelayMs: 2_500 });
  await signIn();
  const first = await teams().invoke('search', { query: 'Project Falcon' }, turn, signal()) as Json;
  assert.equal(first.count, 3, JSON.stringify(first));
  const second = await teams().invoke('search', { query: 'Meeting notes' }, turn, signal()) as Json;
  assert.deepEqual(second.results?.map((result: Json) => result.text), ['Meeting notes: lab move approved, owners Bob and Carol.'],
    JSON.stringify(second));
});

test('every Teams page command observes the operation deadline, even on a page that stops answering', { timeout: 120_000 }, async t => {
  const { fake, teams, signIn, restart } = await setup(t, {}, { operationMs: 6_000, budgetMs: 6_000 });
  await signIn();
  // The page's main thread is busy for 25 s right after it loads, so every command to the tab waits that long.
  fake.state.mode = 'freeze';
  await restart();
  const started = Date.now();
  const answer = await teams().invoke('chats', {}, turn, signal());
  const elapsed = Date.now() - started;
  assert.equal(answer.error, 'teams-slow', JSON.stringify(answer));
  assert.ok(elapsed < 6_000 + 2_000, `the call took ${elapsed} ms`);
});

/** Whether the page still holds a search record (and its MutationObserver) on its window. */
async function searchRecord(driver: EdgeTeamsDriver) {
  const tab = driver.edge.keptTab(driver['tabId']!)!;
  const answer = await tab.send<{ result?: { value?: unknown } }>('Runtime.evaluate',
    { expression: "Boolean(window[Symbol.for('oep-teams-search')])", returnByValue: true });
  return answer.result?.value;
}

test('Teams review round 3: a search slower than 4 s keeps the earlier rows while busy, and leaves no search record behind', { timeout: 240_000 }, async t => {
  // React keeps the same nodes and the earlier rows stay in place, marked busy, for the 6 s the search takes.
  const { fake, teams, signIn, restart, driver } = await setup(t, { searchRender: 'reuse', searchDelayMs: 6_000 });
  await signIn();
  const falcon = await teams().invoke('search', { query: 'Project Falcon' }, turn, signal()) as Json;
  assert.equal(falcon.count, 3, JSON.stringify(falcon));
  assert.equal(await searchRecord(driver()), false, 'the search record and its observer are removed after a search');
  const notes = await teams().invoke('search', { query: 'Meeting notes' }, turn, signal()) as Json;
  assert.deepEqual(notes.results?.map((result: Json) => result.text), ['Meeting notes: lab move approved, owners Bob and Carol.'],
    JSON.stringify(notes));
  assert.equal(await searchRecord(driver()), false);

  // A search that fails (results in a layout OEP does not know) removes its record too.
  fake.state.layout = 'unknown-rows';
  fake.state.searchRender = 'replace';
  fake.state.searchDelayMs = 300;
  await restart();
  const unknown = await teams().invoke('search', { query: 'falcon' }, turn, signal());
  assert.deepEqual(unknown.detail, { missing: 'search-result' }, JSON.stringify(unknown));
  assert.equal(await searchRecord(driver()), false, 'the search record is removed after a failed search');
});

const ago = (hours: number) => new Date(fakeTeamsNow - hours * 3_600_000).toISOString();
/** Chats whose last activity the list shows as a weekday, a date this year and a date of last year. */
const datedChats: FakeChat[] = [
  { key: '19:synthetic-weekday', title: 'Weekday Synthetic', messages: [{ author: 'Weekday Synthetic', at: ago(72), text: 'Synthetic weekday note.' }] },
  { key: '19:synthetic-date', title: 'Date Synthetic', messages: [{ author: 'Date Synthetic', at: ago(400), text: 'Synthetic dated note.' }] },
  { key: '19:synthetic-old', title: 'Old Synthetic', messages: [{ author: 'Old Synthetic', at: ago(400 * 24), text: 'Synthetic old note.' }] },
];
const datedLast = ['2026-12-11 08:00', '2026-12-11 07:00', '2026-12-10', '2026-12-11 05:00', '2026-12-08', '2026-11-24', '2025-11-06'];

test('Teams on the real structure in both UI languages, the legacy structure, collapsed folders and the probed message rows', { timeout: 300_000 }, async t => {
  const { fake, teams, signIn, restart } = await setup(t, { extraChats: datedChats }, { stepMs: 4_000 });
  await signIn();

  // English UI: the list shows "8:00 AM", "Yesterday", "Tue", "11/24" and "11/6/2025"; each is read in this PC's time zone.
  const english = await teams().invoke('chats', {}, turn, signal()) as Json;
  assert.deepEqual(english.chats?.map((chat: Json) => chat.last), datedLast, JSON.stringify(english));

  // zh-TW UI: the Chat button is 「聊天」 and the list shows 「上午 8:00」, 「昨天」, 「週二」, 「11月24日」 and 「2025/11/6」.
  fake.state.language = 'zh-TW';
  await restart();
  const chinese = await teams().invoke('chats', {}, turn, signal()) as Json;
  assert.deepEqual(chinese.chats?.map((chat: Json) => chat.name), [...fakeChats, ...datedChats].map(chat => chat.title), JSON.stringify(chinese));
  assert.deepEqual(chinese.chats.map((chat: Json) => chat.last), datedLast);
  const alice = await teams().invoke('read', { chat: 'Alice', range: 'yesterday' }, turn, signal()) as Json;
  assert.equal(alice.count, 3, JSON.stringify(alice));
  const found = await teams().invoke('search', { query: 'Project Falcon' }, turn, signal()) as Json;
  assert.equal(found.count, 3, JSON.stringify(found));

  // The probed message pane (DECISIONS "Teams trigger, shown times and message rows"): rows under the runway with nested
  // avatar wrappers, [author, time] with an avatar and [time, author] without one, date dividers, parts keyed by the message
  // id. The follow-up by the same person and the owner's own messages (no avatar, swapped header) keep their own authors.
  fake.state.language = 'en';
  const week = await teams().invoke('read', { chat: 'Alice Synthetic' }, turn, signal()) as Json;
  assert.equal(week.isError, undefined, JSON.stringify(week));
  const aliceWeek = fakeChats[0].messages.filter(message => Date.parse(message.at) >= Date.parse('2026-12-05T00:00:00+08:00'));
  assert.deepEqual(week.messages.map((message: Json) => message.from.replace(/ <.*>$/, '')), aliceWeek.map(message => message.author));
  assert.deepEqual(week.messages.map((message: Json) => message.text), aliceWeek.map(message => message.text));
  // An attachment-only message (empty text, a file grid beside the body) is listed with its file, from its own author.
  const meeting = await teams().invoke('read', { chat: 'Weekly sync', range: 'yesterday' }, turn, signal()) as Json;
  assert.deepEqual(meeting.messages?.map((message: Json) => [message.from, message.text]), [['Carol Sample', 'Meeting notes: lab move approved, owners Bob and Carol.'],
    ['Bob Example <bob.example@example.org>', 'Recording will be shared after review.'], ['Carol Sample', '[attachment] Synthetic lab layout.pdf']], JSON.stringify(meeting));
  // A message without its own author element is from an unknown author, never from the message before it.
  fake.state.layout = 'no-author';
  await restart();
  const authorless = await teams().invoke('read', { chat: 'Alice Synthetic', range: 'yesterday' }, turn, signal()) as Json;
  assert.deepEqual(authorless.messages?.map((message: Json) => message.from), ['Alice Synthetic <alice.synthetic@example.com>', '(unknown author)',
    'Alice Synthetic <alice.synthetic@example.com>'], JSON.stringify(authorless));
  assert.equal(authorless.messages[0].time, '2026-12-10 08:00');
  // A row that is neither a message nor a date divider: nothing is read rather than misattributed.
  fake.state.layout = 'system-row';
  await restart();
  const unknownRow = await teams().invoke('read', { chat: 'Alice Synthetic', range: 'yesterday' }, turn, signal());
  assert.equal(unknownRow.error, 'teams-layout-unrecognized', JSON.stringify(unknownRow));
  assert.deepEqual(unknownRow.detail, { missing: 'message-row' });

  // Every folder collapsed: the chats are hidden, which is said rather than answered as "no chats".
  fake.state.layout = 'collapsed';
  await restart();
  const collapsed = await teams().invoke('chats', {}, turn, signal());
  assert.equal(collapsed.error, 'teams-layout-unrecognized', JSON.stringify(collapsed));
  assert.deepEqual(collapsed.detail, { missing: 'chat-folders-collapsed' });

  // The first synthetic structure still works through the fallback candidates.
  fake.state.layout = 'normal';
  fake.state.structure = 'legacy';
  fake.state.extraChats = [];
  await restart();
  const legacy = await teams().invoke('chats', {}, turn, signal()) as Json;
  assert.deepEqual(legacy.chats?.map((chat: Json) => chat.name), fakeChats.map(chat => chat.title), JSON.stringify(legacy));
  assert.equal(legacy.chats[0].unread, true);
  assert.equal(legacy.chats.find((chat: Json) => chat.name === 'Weekly sync').meeting, true);
  const legacyRead = await teams().invoke('read', { chat: 'Alice Synthetic', range: 'yesterday' }, turn, signal()) as Json;
  assert.equal(legacyRead.count, 3, JSON.stringify(legacyRead));
  const legacySearch = await teams().invoke('search', { query: 'Project Falcon' }, turn, signal()) as Json;
  assert.equal(legacySearch.count, 3, JSON.stringify(legacySearch));
  assert.deepEqual(fake.requests.filter(request => request.startsWith('POST')), ['POST /login/approve']);
});

test('Teams refuses unknown message rows and ids at once, also when the unknown row is only in older history', { timeout: 300_000 }, async t => {
  // A long step limit: a refusal that waited for the chat to "finish loading" would take 12 s.
  const stepMs = 12_000;
  const { fake, teams, signIn, restart } = await setup(t, { layout: 'old-system-row' }, { stepMs });
  await signIn();
  // The newest batch reads normally: the unknown row sits only above it.
  const recent = await teams().invoke('read', { chat: 'Alice Synthetic', range: 'yesterday' }, turn, signal()) as Json;
  assert.equal(recent.count, 3, JSON.stringify(recent));
  // The last 30 days need older batches; the one that brings the unknown row refuses the read, rather than returning only
  // the newer messages as if the chat had nothing older.
  const older = await teams().invoke('read', { chat: 'Alice Synthetic', range: 'last-30-days' }, turn, signal());
  assert.equal(older.error, 'teams-layout-unrecognized', JSON.stringify(older));
  assert.deepEqual(older.detail, { missing: 'message-row' });
  // The previous chat's unknown row is not the next chat's: a short chat (no older batch, no unknown row) reads right after.
  const falcon = await teams().invoke('read', { chat: 'Project Falcon team', range: 'last-30-days' }, turn, signal()) as Json;
  assert.equal(falcon.count, 3, JSON.stringify(falcon));

  // An unknown row or message id in the first batch is refused as soon as the chat shows, well within the step limit.
  for (const [layout, missing] of [['system-row', 'message-row'], ['bad-mid', 'message-id']] as const) {
    fake.state.layout = layout;
    await restart();
    const warm = await teams().invoke('chats', {}, turn, signal()) as Json;
    assert.equal(warm.isError, undefined, JSON.stringify(warm));
    const started = Date.now();
    const refused = await teams().invoke('read', { chat: 'Alice Synthetic', range: 'yesterday' }, turn, signal());
    const elapsed = Date.now() - started;
    assert.equal(refused.error, 'teams-layout-unrecognized', JSON.stringify(refused));
    assert.deepEqual(refused.detail, { missing }, layout);
    assert.ok(elapsed < stepMs / 3, `${layout}: the refusal took ${elapsed} ms`);
  }
});

test('a Teams search sees the busy mark and the changes beside the results page\'s own main area', { timeout: 240_000 }, async t => {
  // The results page has its own [role=main] inside the layout's main area; the busy mark and the result count sit in the
  // search header beside it.
  const { teams, signIn } = await setup(t, { searchRender: 'header-busy', searchDelayMs: 6_000 });
  await signIn();
  const falcon = await teams().invoke('search', { query: 'Project Falcon' }, turn, signal()) as Json;
  assert.equal(falcon.count, 3, JSON.stringify(falcon));
  // A different answer: while the header is busy for 6 s, the earlier rows (redrawn around, unchanged) are not this answer.
  const notes = await teams().invoke('search', { query: 'Meeting notes' }, turn, signal()) as Json;
  const expected = ['Meeting notes: lab move approved, owners Bob and Carol.'];
  assert.deepEqual(notes.results?.map((result: Json) => result.text), expected, JSON.stringify(notes));
  // The same answer again changes only the header beside the inner [role=main]: that change counts as the answer.
  const again = await teams().invoke('search', { query: 'Meeting notes' }, turn, signal()) as Json;
  assert.deepEqual(again.results?.map((result: Json) => result.text), expected, JSON.stringify(again));
});

// Third live probe (DECISIONS "Teams start-up, system rows and empty list times").

test('Teams third probe: the first list call after Edge starts waits for the app bar drawn after the shell; empty list times', { timeout: 240_000 }, async t => {
  // The app shell shows at once; its app bar's buttons (and so the chat list) only 3 s later. Every list time is empty.
  const { teams, signIn, restart } = await setup(t, { startupDelayMs: 3_000, emptyListTimes: true });
  await signIn();
  await restart();
  // The first list call after Edge starts waits for the app bar instead of refusing at its first look (missing chat-app).
  const started = Date.now();
  const chats = await teams().invoke('chats', {}, turn, signal()) as Json;
  assert.equal(chats.isError, undefined, JSON.stringify(chats));
  assert.ok(Date.now() - started >= 3_000, 'the list came after the app bar');
  assert.deepEqual(chats.chats.map((chat: Json) => chat.name), fakeChats.map(chat => chat.title));
  // Empty list times are unknown times: no "last", and the result says so.
  assert.ok(chats.chats.every((chat: Json) => chat.last === undefined), JSON.stringify(chats));
  assert.match(chats.note, /Teams shows no last-activity time in its chat list/);
  // A search right after a fresh start works too (the search box is waited for like the app bar).
  await restart();
  const found = await teams().invoke('search', { query: 'Project Falcon' }, turn, signal()) as Json;
  assert.equal(found.count, 3, JSON.stringify(found));
});

/** The meeting chat with system rows, read for yesterday: [kind or author, time, text]. */
const meetingRows = [
  ['event', '2026-12-10 07:00', 'Meeting started'], ['event', '2026-12-10 07:06', 'Carol Sample joined the chat.'],
  ['event', '2026-12-10 07:12', 'Bob Example joined the chat.'], ['event', '2026-12-10 07:18', 'Carol Sample named the meeting "Synthetic design review".'],
  ['event', '2026-12-10 07:24', 'Carol Sample invited 2 others to the chat.'], ['Carol Sample', '2026-12-10 07:30', 'Review the synthetic antenna layout first.'],
  ['Bob Example <bob.example@example.org>', '2026-12-10 07:36', '[image]'], ['Carol Sample', '2026-12-10 07:42', '\u{1F44D}'],
  ['event', '2026-12-10 07:48', 'Carol Sample added Dana Placeholder to the chat.'], ['event', '2026-12-10 08:00', 'Meeting ended: 30m']];
const shownRow = (message: Json) => [message.kind ?? message.from, message.time, message.text];

test('Teams third probe: a meeting chat with system rows, an image-only and an emoji-only message, in en and zh-TW', { timeout: 240_000 }, async t => {
  const { fake, teams, signIn, restart } = await setup(t, { extraChats: [meetingEventsChat] });
  await signIn();
  // Events in their place, no author, times from the checked message ids; the image-only and emoji-only messages are marked
  // from their own structure. The title comes from the meeting header's topic span.
  const meeting = await teams().invoke('read', { chat: 'Synthetic design review', range: 'yesterday' }, turn, signal()) as Json;
  assert.equal(meeting.isError, undefined, JSON.stringify(meeting));
  assert.equal(meeting.chat, 'Synthetic design review');
  assert.equal(meeting.meeting, true);
  assert.deepEqual(meeting.messages.map(shownRow), meetingRows, JSON.stringify(meeting));
  assert.equal(meeting.count, 3);
  assert.equal(meeting.events, 7);
  assert.match(meeting.note, /kind "event" are Teams system events/);

  // zh-TW UI: the same rows with Chinese system texts.
  fake.state.language = 'zh-TW';
  await restart();
  const chinese = await teams().invoke('read', { chat: 'Synthetic design review', range: 'yesterday' }, turn, signal()) as Json;
  assert.equal(chinese.isError, undefined, JSON.stringify(chinese));
  assert.deepEqual(chinese.messages.map((message: Json) => message.kind ?? 'message'), meetingRows.map(([kind]) => kind === 'event' ? 'event' : 'message'));
  assert.deepEqual([chinese.messages[0].text, chinese.messages[1].text, chinese.messages.at(-1).text],
    ['會議已開始', 'Carol Sample 已加入聊天。', '會議已結束： 30m']);
  // Read-only: the meeting header's Join button and the compose box's send button were never pressed.
  assert.deepEqual(fake.requests.filter(request => request.startsWith('POST')), ['POST /login/approve']);
});

test('Teams third probe: system rows in a group chat\'s older history are read as events; unknown row kinds are still refused', { timeout: 240_000 }, async t => {
  const { fake, teams, signIn, restart } = await setup(t, { extraChats: [meetingEventsChat, groupEventsChat] });
  await signIn();
  // The newest batch has messages only: the older batch loaded by scrolling up brings system rows, which are read as events
  // rather than refusing the whole read.
  const group = await teams().invoke('read', { chat: 'Synthetic lab group' }, turn, signal()) as Json;
  assert.equal(group.isError, undefined, JSON.stringify(group));
  assert.equal(group.count, 10, JSON.stringify(group));
  assert.equal(group.events, 3);
  assert.deepEqual(group.messages.slice(0, 4).map((message: Json) => [message.kind ?? message.from, message.text]), [
    ['event', 'Bob Example added Dana Placeholder to the chat.'], ['event', 'Bob Example invited 3 others to the chat.'],
    ['Bob Example <bob.example@example.org>', 'Welcome to the synthetic lab group.'], ['event', 'Carol Sample joined the chat.']]);

  // A top-level row of a kind OEP does not know is still refused, also among system rows; so is a system row whose message
  // id OEP does not accept.
  for (const [layout, missing] of [['system-row', 'message-row'], ['bad-mid', 'message-id']] as const) {
    fake.state.layout = layout;
    await restart();
    const refused = await teams().invoke('read', { chat: 'Synthetic design review', range: 'yesterday' }, turn, signal());
    assert.equal(refused.error, 'teams-layout-unrecognized', JSON.stringify(refused));
    assert.deepEqual(refused.detail, { missing }, layout);
  }
  assert.deepEqual(fake.requests.filter(request => request.startsWith('POST')), ['POST /login/approve']);
});

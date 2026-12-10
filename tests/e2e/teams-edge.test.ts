// The Teams tools on the synthetic fake Teams page through OEP's real Edge automation (DECISIONS 2026-12-11): a dedicated
// Teams profile, the sign-in hand-off (headless here; the owner gets a visible window), the chat list, reading a chat with
// scrolling back, search, meetings with Outlook times, masked addresses, and the not-signed-in, layout-unrecognized, slow
// and blocked errors. No real Microsoft account or Teams page is used.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { EdgeTeamsDriver } from '../../apps/adapter/src/runs/teams-edge.ts';
import { TeamsWeb, teamsMessages, type MeetingSource, type TeamsTurn } from '../../apps/adapter/src/runs/teams-web.ts';
import { fakeChats, fakeTeamsNow, startFakeTeams, type FakeTeamsState } from '../fixtures/teams/fake-teams.ts';
import { leftover } from './edge-processes.ts';
import { dataDirectory } from './test-data.ts';

type Json = Record<string, any>;
const turn: TeamsTurn = { origin: 'web', conversation: 'conversation-1', caller: 'main' };
const signal = () => AbortSignal.timeout(60_000);
const timeZone = 'Asia/Taipei';

async function setup(t: TestContext, initial: Partial<FakeTeamsState> = {}, options: { meetings?: MeetingSource; shellMs?: number } = {}) {
  const fake = await startFakeTeams(initial);
  const root = mkdtempSync(join(dataDirectory(), 'teams-edge-'));
  const profile = join(root, 'teams-edge', 'profile');
  const make = () => new EdgeTeamsDriver({ profile, startUrl: fake.url, visibleHandoff: false, shellMs: options.shellMs, signInSettleMs: 1_000 });
  const web = (next: EdgeTeamsDriver) => new TeamsWeb(next, { now: () => fakeTeamsNow, timeZone, meetings: options.meetings });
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

test('Teams on the fake page: sign in once, list chats, read, search, meetings, masked addresses, kept across restarts', { timeout: 240_000 }, async t => {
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
  assert.deepEqual(chats.chats.map((chat: Json) => chat.name), fakeChats.map(chat => chat.title));
  assert.equal(chats.chats.find((chat: Json) => chat.name === 'Weekly sync').meeting, true);
  assert.equal(chats.chats[0].unread, true);
  assert.match(chats.chats[0].id, /^t[a-f\d]{10}$/);
  assert.equal(driver().status().state, 'signed-in');
  const meetingChats = await teams().invoke('chats', { kind: 'meeting' }, turn, signal()) as Json;
  assert.deepEqual(meetingChats.chats.map((chat: Json) => chat.name), ['Weekly sync']);

  // "What did Alice tell me yesterday": her chat, yesterday only, the second message keeps her name, addresses masked.
  const yesterday = await teams().invoke('read', { chat: 'Alice', range: 'yesterday' }, turn, signal()) as Json;
  assert.equal(yesterday.chat, 'Alice Synthetic');
  assert.deepEqual(yesterday.messages.map((message: Json) => message.from), ['Alice Synthetic', 'Alice Synthetic', 'Alice Synthetic']);
  assert.match(yesterday.messages[0].text, /Project Falcon test plan/);
  assert.match(yesterday.messages[0].text, /a\*\*\*@\*\*\*\.com/);
  assert.doesNotMatch(JSON.stringify(yesterday), /alice\.synthetic@example\.com|mallory@example\.net/);
  assert.match(yesterday.messages[2].text, /m\*\*\*@\*\*\*\.net/);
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
    'Please review the Project Falcon test plan by Friday. My address is a***@***.com.', 'Project Falcon kickoff slides are in the shared folder.']);
  assert.equal(found.results[0].chat, 'Project Falcon team');
  const byBob = await teams().invoke('search', { query: 'falcon', person: 'Bob', range: 'yesterday' }, turn, signal()) as Json;
  assert.equal(byBob.count, 0);
  const byBobWeek = await teams().invoke('search', { query: 'falcon', person: 'Bob' }, turn, signal()) as Json;
  assert.deepEqual(byBobWeek.results.map((result: Json) => result.from), ['Bob Example', 'Bob Example']);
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

  // Read-only: the page received only page loads, never a POST from these tools (the sign-in stand-in excepted).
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
  assert.deepEqual(changed.message, teamsMessages['teams-layout-unrecognized']);

  // Messages that lose their time element are not returned as data.
  fake.state.layout = 'no-times';
  await restart();
  const noTimes = await teams().invoke('read', { chat: 'Alice Synthetic' }, turn, signal());
  assert.equal(noTimes.error, 'teams-layout-unrecognized');
  assert.deepEqual(noTimes.detail, { missing: 'message' });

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

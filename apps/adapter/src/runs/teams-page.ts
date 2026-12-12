// Everything OEP knows about the Microsoft Teams web page (owner decision 2026-12-11, docs/DECISIONS.md "Teams on the
// web"). Teams changes its page often, so the selectors, the page addresses and the in-page reading program live in this
// one module; the driver (teams-edge.ts) only waits, clicks through these programs and checks what they return.
//
// Rules for this module:
// - Prefer accessibility roles, labels, `time[datetime]` and Teams' own data attributes (`data-tid`, Fluent's
//   `data-fui-tree-item-value`) over CSS classes. Every landmark has an ordered list of candidates; the first that
//   matches a visible element wins.
// - Read only. The programs click the app bar's Chat button, a chat in the chat list (the row itself, never a button
//   inside it such as Join) and the search box, type a search query and scroll the message list. They never touch the
//   compose box, reactions or menus. They change nothing in the page's DOM; for a search they keep a small record (the query,
//   a fingerprint of the results showing before Enter and a MutationObserver's change count) on the page's window, so that a
//   new search is never answered with the old results, and remove it (observer disconnected) when the search ends.
// - The app counts only on a Teams host (or the configured test host), so another site that copies Teams' markup is
//   never read as Teams.
// - When a landmark is missing the program says which one (`missing`), and the driver reports teams-layout-unrecognized
//   instead of guessing. No token, cookie or storage value is ever read.
//
// The first candidates follow a structure-only probe of the live Teams page (teams.cloud.microsoft, new Teams, 2026-12-11,
// DECISIONS "Teams selectors for the real page"): the chat list is a Fluent tree (`simple-collab-dnd-rail`) of folders,
// sections, chats and channels; chat rows are `[data-item-type="chat"]`; list times are `<time>` elements without a
// `datetime` (their shown text is parsed by teams-time.ts); the app bar's buttons carry bare app ids, so the Chat button is
// found by its label (en and zh-TW); there is no `[role="main"]`. The older candidates stay as fallbacks. A second
// structure probe (DECISIONS "Teams trigger, shown times and message rows") covered the message pane (rows under the
// runway, parts keyed by the message id) and the search results page. The fake page in tests/fixtures/teams mirrors the
// probed structures (its default) and the older one. A third probe (DECISIONS "Teams start-up, system rows and empty list
// times") found the app bar drawn about 2.6 s after the app shell, system rows (`control-message-renderer`) in meeting
// chats and in older group chat history, empty list times, image- or emoji-only messages and the meeting chat title span.

/** Where the driver opens Teams. The account may redirect to another Teams host (teams.cloud.microsoft). */
export const teamsStartUrl = 'https://teams.microsoft.com/v2/';
/** Hosts that serve the Teams web app itself. */
export const teamsHosts = ['teams.microsoft.com', 'teams.cloud.microsoft', 'teams.live.com'];
/** Microsoft sign-in hosts: being here means the profile is not signed in (or the sign-in expired). */
export const signInHosts = ['login.microsoftonline.com', 'login.microsoft.com', 'login.live.com', 'login.windows.net',
  'account.live.com', 'device.login.microsoftonline.com'];

export const teamsSelectors = {
  // The Teams app shell: the left app bar exists on every signed-in page.
  appShell: ['[data-tid="app-bar-wrapper"]', '[data-tid="app-layout-area--nav"]', 'nav[aria-label="App bar"]',
    '[role="navigation"][aria-label="App bar"]', '[role="navigation"][aria-label="應用程式列"]'],
  // Teams' loading screen while the app starts.
  loading: ['[data-tid="app-loading-screen"]', '#loadingScreen', '[role="progressbar"][aria-label*="Loading" i]',
    '[role="progressbar"][aria-label*="載入"]'],
  // The Chat app in the app bar, searched only inside the app shell. The live app bar's buttons carry bare app ids (not
  // `app-bar-<id>`), so its label decides (en "Chat", zh-TW 「聊天」); the older id stays as a fallback.
  chatApp: ['[data-tid="app-bar-86fcd49b-61a2-4701-b771-54728cd291fb"]', 'button[aria-label^="Chat" i]', 'button[aria-label^="聊天"]'],
  // The live chat list is the Fluent tree of the middle column; its label names neither Chat nor 聊天.
  chatList: ['[data-tid="app-layout-area--mid-nav"] [role="tree"][data-tid="simple-collab-dnd-rail"]',
    '[role="tree"][data-tid="simple-collab-dnd-rail"]', '[data-tid="chat-list"]', '[role="tree"][aria-label*="Chat" i]',
    '[role="tree"][aria-label*="聊天"]'],
  // In a tree whose items carry `data-item-type` (the live list) only `chat` rows count (never folders, sections, slices,
  // teams or channels; see `typedRows`); the other candidates are for lists without item types.
  chatItem: ['[role="treeitem"][data-item-type="chat"]', '[data-tid="chat-list-item"]', '[role="treeitem"]'],
  chatTitle: ['span[role="text"][id^="title-chat-list-item"]', '[id^="title-chat-list-item"]', '[data-tid="chat-list-item-title"]'],
  chatPreview: ['[data-tid="chat-list-item-preview"]', '[id^="last-message-chat-list-item"]'],
  // The live list's `<time>` has no `datetime`: its shown text ("10:32 AM", "Yesterday", 「上午 10:32」, 「昨天」) is kept.
  // The third probe found it empty in every row (no text, no attribute): the list time is then unknown.
  chatTime: ['time[datetime]', '[id^="time-chat-list-item"] time', '[id^="time-chat-list-item"]', '[data-tid="chat-list-item-time"]'],
  meetingMarker: ['[data-tid="chat-list-item-meeting-icon"]', '[data-tid="meeting-chat-icon"]'],
  unreadMarker: ['[data-tid="chat-list-item-unread"]', '[data-tid="unread-badge"]'],
  // The open conversation: its header title and the message list. The live page has no `[role="main"]`; its main area is
  // `app-layout-area--main` (`mainArea`).
  // A meeting chat's (and a named chat's) header holds the topic in `h2 > div > span#custom-chat-topic-renderer[title]`.
  paneTitle: ['h2[data-tid="chat-title"] [id^="custom-chat-topic-renderer"]', 'h2[data-tid="chat-title"]', '[data-tid="chat-header-title"]', '[data-tid="chat-title"]', '[role="main"] h2'],
  mainArea: ['[role="main"]', '[data-tid="app-layout-area--main"]'],
  messagePane: ['[data-tid="message-pane-list-viewport"]', '[role="main"] [role="list"][aria-label*="message" i]',
    '[role="main"] [role="list"][aria-label*="訊息"]'],
  message: ['[data-tid="chat-pane-message"]', '[data-tid="chat-pane-item"]', '[role="listitem"]'],
  // The live pane's rows (second structure probe): each top-level chat-pane-item sits alone in a plain wrapper under the
  // runway; a nested chat-pane-item (with data-person-mri) is the sender's avatar, never a row. Date dividers are
  // "chat-pane-item > [role=heading] > [id^=divider-]". A message body's text is its [data-ask-copilot-content].
  messageRow: ['[data-tid="message-pane-list-runway"] > div > [data-tid="chat-pane-item"]'],
  divider: ['[role="heading"] > [id^="divider-"]', '[id^="divider-"]'],
  bodyText: ['[data-ask-copilot-content]'],
  // A system row (third probe): meeting started or ended, people joined, were added or invited, the meeting was named. Its
  // renderer carries the message id (`data-mid`, `message-body-<mid>`); the heading `control-message-<mid>` is a screen-reader
  // sentence and the body `content-control-message-<mid>` the shown text. It has no author and no time element.
  controlMessage: ['[data-tid="control-message-renderer"]'],
  // Images in a message body: emoji are images inside the emoticon renderer, other images are pictures.
  emoticon: ['[data-tid="emoticon-renderer"]'],
  author: ['[data-tid="message-author-name"]', '[data-tid="message-author"]'],
  time: ['time[datetime]'],
  body: ['[data-tid="message-body-content"]', '[id^="content-"]', '[data-tid="message-body"]'],
  // Search: the box in the title bar, the results list and its "no results" state. The live results page (second structure
  // probe; the URL stays the same) has a real `[role=main] > [data-tid=search-content]`; on its All tab the message results
  // are the rows of `[role=treegrid][data-tid=all-messages]`: a rowheader (the conversation name in
  // `[data-tid=message-app-card-header] span[title]`) and three gridcells (the sender and a date text without `<time>` in
  // `[id^=serp-message-card-content-]`, the snippet, attachments). `[data-tid=search-message-card]` is a person's avatar
  // wrapper, not a result. Typing opens a suggestion popup (`[data-tid=ms-searchux-popup]`), whose changes never count as
  // an answer. The live "no results" page was not probed: its candidates are unchanged.
  searchBox: ['#ms-searchux-input', '[data-tid="AUTOSUGGEST_INPUT"]', 'input[type="search"]',
    'input[role="combobox"][aria-label*="Search" i]', 'input[aria-label*="搜尋"]'],
  searchResults: ['[role="main"] [data-tid="search-content"] [role="treegrid"][data-tid="all-messages"]', '[data-tid="all-messages"]',
    '[data-tid="search-results-list"]', '[role="main"] [role="list"][aria-label*="result" i]',
    '[role="main"] [role="list"][aria-label*="結果"]', '[data-tid="app-layout-area--main"] [role="list"][aria-label*="result" i]',
    '[data-tid="app-layout-area--main"] [role="list"][aria-label*="結果"]'],
  searchResult: ['[role="row"]', '[data-tid="search-result-message"]', '[role="listitem"]'],
  resultChat: ['[role="rowheader"] [data-tid="message-app-card-header"] span[title]', '[data-tid="search-result-chat-name"]',
    '[data-tid="search-result-thread-name"]'],
  resultAuthor: ['[id^="serp-message-card-content-"] > div > span > span', '[data-tid="message-author-name"]', '[data-tid="message-author"]'],
  // The live result's date is text only (parsed like the chat list's times); older layouts carry `time[datetime]`.
  resultTime: ['time[datetime]', '[id^="serp-message-card-content-"] > span'],
  resultBody: [':scope > [role="gridcell"]:nth-child(3)', '[data-tid="message-body-content"]', '[id^="content-"]', '[data-tid="message-body"]'],
  suggestions: ['[data-tid="ms-searchux-popup"]', '[role="listbox"]'],
  searchEmpty: ['[data-tid="search-no-results"]'],
  // A chat with no messages yet: its message pane shows a placeholder instead of rows.
  chatEmpty: ['[data-tid="message-pane-empty-state"]', '[data-tid="chat-empty-state"]', '[data-tid="new-chat-empty-state"]'],
};

/** Words of a page that refuses web Teams for this account or tenant (conditional access, policy, unsupported browser). */
const blockedWords = [
  "doesn't allow you to use Teams on the web", 'does not allow you to use Teams on the web', "organization doesn't allow",
  'AADSTS53003', 'AADSTS50105', 'AADSTS530032', 'blocked by conditional access', "You can't get there from here",
  'access has been blocked', '您的組織不允許', '貴組織不允許', '無法從這裡存取', '存取已遭封鎖'];
const emptyWords = ["didn't find any", 'did not find any', 'No results', '找不到任何', '沒有結果', '沒有找到'];
/** Words of a message pane of a chat with no messages yet (en and zh-TW). Only a short pane text counts. */
const noMessageWords = ['No messages yet', 'no messages yet', 'Start a new conversation', 'start the conversation', 'Say hello',
  '尚無訊息', '還沒有訊息', '開始新的對話', '開始對話', '打個招呼'];
/**
 * A search is answered once the main area changed after Enter and then stayed quiet this long. When the results look the
 * same as before Enter (the same query again, or "no results" twice), they must stay quiet longer: an earlier answer that is
 * drawn again while the search is still running looks exactly like that.
 */
const searchQuietMs = 400;
const searchSameQuietMs = 4_000;

/**
 * Attributes of the author element that may carry the author's address (a hover title or label); used only when one holds
 * an e-mail address. Teams usually shows only the display name, and then no address is shown (not verified on the live page).
 */
const authorAddressAttributes = ['title', 'aria-label', 'data-upn', 'data-email'];

/**
 * The live chat row's stable key (`data-fui-tree-item-value`) is `<folder>/OneGQL_<kind>ChatConversation|<thread id>`.
 * The conversation part names the kind of chat (a meeting chat is `Meeting`) and is the same when one chat is listed in two
 * folders (Favorites and Recent), so it is listed once.
 */
const conversationPattern = 'OneGQL_[A-Za-z]*ChatConversation\\|.*$';
const meetingPattern = 'OneGQL_MeetingChatConversation\\|';

/** Item types of the live chat tree that are not chats (seen in the probe): quick views, custom folders, teams, channels. */
const knownItemTypes = ['chat', 'slice', 'custom-folder', 'team', 'channel'];

const constants = { signInHosts, blockedWords, emptyWords, noMessageWords, searchQuietMs, searchSameQuietMs, authorAddressAttributes,
  conversationPattern, meetingPattern, knownItemTypes };

/**
 * The in-page program. One function for every operation so that the visibility and candidate rules are the same
 * everywhere. It returns plain JSON and never reads cookies, storage or tokens.
 */
const program = String.raw`(S, K, op, args) => {
  const visible = element => Boolean(element) && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  const all = (list, root = document) => {
    for (const selector of list) {
      try {
        const found = [...root.querySelectorAll(selector)].filter(visible);
        if (found.length) return found;
      } catch { /* An unsupported selector only skips this candidate. */ }
    }
    return [];
  };
  const first = (list, root = document) => all(list, root)[0] || null;
  const line = element => element ? String(element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim() : '';
  const block = element => element ? String(element.innerText || element.textContent || '').replace(/\r\n/g, '\n')
    .replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim() : '';
  // The author's address, only when the author element itself carries one (K.authorAddressAttributes).
  const addressOf = element => {
    for (const name of element ? K.authorAddressAttributes : []) {
      const found = String(element.getAttribute(name) || '').match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/);
      if (found) return found[0];
    }
    return '';
  };
  const stamp = root => {
    const time = root && (root.matches && root.matches('time[datetime]') ? root : first(S.time, root));
    return time ? { at: time.getAttribute('datetime') || '', shown: line(time) } : { at: '', shown: '' };
  };
  // A title element's text, or its title attribute when it shows none.
  const titleText = element => element ? line(element) || String(element.getAttribute('title') || '').replace(/\s+/g, ' ').trim() : undefined;
  // A body without text (an image or emoji alone): its images are named from the body's own structure, never guessed.
  // Emoji keep their own short alt text (the emoji itself), other images are '[image]'.
  const imagesOf = content => {
    if (!content) return '';
    return [...content.querySelectorAll('img')].map(image => {
      const emoji = S.emoticon.some(selector => Boolean(image.closest(selector)));
      const alt = String(image.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
      return emoji ? (alt && alt.length <= 16 ? alt : '[emoji]') : '[image]';
    }).join(' ');
  };
  const host = location.hostname.toLowerCase();
  // The app shell counts only on a Teams host (or the configured test host).
  const shells = K.appHosts.includes(host) ? all(S.appShell) : [];
  const shell = shells.length > 0;
  const pageText = (document.title + '\n' + (document.body ? String(document.body.innerText || '').slice(0, 4000) : ''));
  if (op === 'probe') {
    const blocked = K.blockedWords.some(word => pageText.includes(word));
    const signInField = Boolean(first(['input[name="loginfmt"]', 'input[type="email"]', 'input[type="password"]']));
    const signIn = !shell && (K.signInHosts.includes(host) || signInField);
    const loading = !shell && (document.readyState !== 'complete' || Boolean(first(S.loading)));
    return { host, ready: document.readyState, shell, blocked: !shell && blocked, signIn, loading };
  }
  // A search's record on the page's window: its query, the answer showing before Enter and a MutationObserver's change count.
  const RECORD = Symbol.for('oep-teams-search');
  // Stops the search's observer and forgets its record (after every search, and before the next one starts), whatever the page shows.
  const disarm = () => {
    const record = window[RECORD];
    if (record && record.observer) record.observer.disconnect();
    delete window[RECORD];
  };
  if (op === 'disarm') {
    disarm();
    return { disarmed: true };
  }
  if (!shell) return { missing: 'app-shell' };
  // A row is clicked itself, or through its own link; never through a button inside it (Join, options).
  const clickable = element => element.matches('a[href]') ? element : element.querySelector(':scope > a[href]') || element;
  const main = () => first(S.mainArea);
  // Every main area: the live results page has its own [role=main] inside the layout's main area (app-layout-area--main),
  // and the search's busy marks and changes can sit beside it (the search header), so both count.
  const mains = () => S.mainArea.flatMap(selector => all([selector]));
  // The innermost elements of the main area that say a search found nothing (Teams' own words, en and zh-TW).
  const emptyNodes = () => {
    const area = main();
    if (!area || !K.emptyWords.some(word => line(area).includes(word))) return [];
    const says = element => K.emptyWords.some(word => line(element).includes(word));
    return [...area.querySelectorAll('*')].filter(element => visible(element) && says(element) && ![...element.children].some(says));
  };
  const chatList = () => first(S.chatList);
  const keyOf = item => item.getAttribute('data-fui-tree-item-value') || item.getAttribute('data-item-id') || item.id || '';
  const conversationOf = key => (key.match(new RegExp(K.conversationPattern)) || [key])[0];
  // A tree whose items carry data-item-type (the live list): only its chat rows are chats.
  const typedTree = list => Boolean(list.querySelector('[role="treeitem"][data-item-type]'));
  const rowsOf = list => typedTree(list) ? all(['[role="treeitem"][data-item-type="chat"]'], list) : all(S.chatItem, list);
  // The row's time: a datetime when it has one, and always the text it shows (the live list shows only text).
  const listTime = item => {
    const element = first(S.chatTime, item);
    if (!element) return { at: '', shown: '' };
    const dated = element.matches('time[datetime]') ? element : element.querySelector('time[datetime]');
    return { at: dated ? dated.getAttribute('datetime') || '' : '', shown: line(element) };
  };
  const chatItems = list => {
    const seen = new Set();
    return rowsOf(list).map(item => {
      const title = line(first(S.chatTitle, item)) || line(item).split(' ').slice(0, 6).join(' ');
      const time = listTime(item);
      const key = keyOf(item);
      return { key, title, titled: Boolean(first(S.chatTitle, item)), preview: line(first(S.chatPreview, item)).slice(0, 300),
        at: time.at, shown: time.shown, meeting: Boolean(first(S.meetingMarker, item)) || new RegExp(K.meetingPattern).test(key),
        unread: Boolean(first(S.unreadMarker, item)) };
    }).filter(item => {
      // One chat listed in two folders (Favorites and Recent) is one chat.
      const conversation = item.key ? conversationOf(item.key) : '';
      if (!conversation) return true;
      if (seen.has(conversation)) return false;
      seen.add(conversation);
      return true;
    });
  };
  // What a list without chat rows shows. In the live tree: folder headers, quick views, teams and channels alone are an
  // empty list, collapsed folders hide the chats (a state OEP reports rather than answering "no chats"), and rows of an item
  // type OEP does not know are a layout OEP does not know.
  const listState = list => {
    if (!typedTree(list)) return { content: line(list).length > 0 };
    const items = [...list.querySelectorAll('[role="treeitem"]')].filter(visible);
    const header = item => item.hasAttribute('aria-expanded') || item.hasAttribute('data-conversation-folder');
    const collapsed = items.some(item => item.getAttribute('aria-expanded') === 'false');
    const leaf = item => !header(item) && !item.querySelector('[role="treeitem"]');
    const others = items.some(item => leaf(item) && item.hasAttribute('data-item-type') &&
      !K.knownItemTypes.includes(item.getAttribute('data-item-type')));
    // Untyped leaf rows in a typed tree: inside a folder, or carrying a chat title or a time, they may be chats in a shape
    // OEP does not know, so the list is not answered as empty. An untyped top-level entry without either (the live tree's
    // helper row above the folders) is not a chat.
    const untyped = items.some(item => leaf(item) && !item.hasAttribute('data-item-type') &&
      (Boolean(item.parentElement && item.parentElement.closest('[role="treeitem"]')) || Boolean(first(S.chatTitle, item)) ||
        Boolean(item.querySelector('time'))));
    return { content: others || untyped, ...(collapsed && { collapsed: true }) };
  };
  if (op === 'chats') {
    const list = chatList();
    // content: the list shows something even when no row matched (a layout OEP does not know).
    if (list) {
      const items = chatItems(list);
      return { items, ...(items.length ? { content: true } : listState(list)) };
    }
    // Only the Chat button of the app bar itself, never a "Chat" button elsewhere on the page.
    const app = shells.map(element => first(S.chatApp, element)).find(Boolean);
    if (!app) return { missing: 'chat-app' };
    clickable(app).click();
    return { navigated: true };
  }
  if (op === 'open-chat') {
    const list = first(S.chatList);
    if (!list) return { missing: 'chat-list' };
    const items = rowsOf(list);
    const item = items.find(entry => args.key && keyOf(entry) === args.key) || items.find(entry => line(first(S.chatTitle, entry)) === args.title);
    if (!item) return { found: false };
    clickable(item).click();
    return { found: true };
  }
  if (op === 'messages') {
    const pane = first(S.messagePane);
    if (!pane) return { missing: 'message-pane' };
    const titleElement = first(S.paneTitle);
    // The live pane (second structure probe): top-level rows under the runway; nested chat-pane-items are avatar wrappers.
    // A message's author, time, body and attachments are found by its message id (data-mid), never by their order in the
    // row (avatar rows show [author, time], rows without an avatar [time, author]). Date dividers are skipped; a row that is
    // neither a message nor a divider is a layout OEP does not know, so nothing is read rather than misattributed.
    // A structural refusal also names the shown title, so that the driver refuses only for the chat it asked for (never
    // for the previous chat still showing while the pane switches).
    const refuse = missing => ({ missing, structural: true, title: titleText(titleElement) });
    const runwayRows = all(S.messageRow, pane).filter(row => !row.hasAttribute('data-person-mri'));
    if (runwayRows.length) {
      const keyed = [];
      for (const row of runwayRows) {
        const elements = all(['[data-tid="chat-pane-message"]'], row);
        if (!elements.length) {
          if (first(S.divider, row)) continue;
          // A system row (meeting started, someone joined): an event without author or time, found by its own message id.
          const renderer = first(S.controlMessage, row);
          if (!renderer) return refuse('message-row');
          const id = renderer.getAttribute('data-mid') || '';
          if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return refuse('message-id');
          const content = row.querySelector('[id="content-control-message-' + id + '"]');
          const heading = row.querySelector('[id="control-message-' + id + '"]');
          const text = line(content) || line(heading);
          if (!text) return refuse('event-text');
          keyed.push({ kind: 'event', author: '', address: '', at: '', shown: '', text: text.slice(0, 500), bodied: true, keyed: true, mid: id });
          continue;
        }
        for (const message of elements) {
          const id = message.getAttribute('data-mid') || (message.id.startsWith('message-body-') ? message.id.slice('message-body-'.length) : '');
          if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return refuse('message-id');
          const part = prefix => row.querySelector('[id="' + prefix + id + '"]');
          const author = part('author-');
          const time = part('timestamp-');
          const content = part('content-');
          const attachments = part('attachments-');
          const body = content ? first(S.bodyText, content) || content : null;
          const text = block(body) || (attachments ? '[attachment] ' + line(attachments) : '') || imagesOf(content);
          keyed.push({ author: line(author), address: addressOf(author), at: time ? time.getAttribute('datetime') || '' : '',
            shown: line(time), text: text.slice(0, 8000), bodied: Boolean(content || attachments), keyed: true, mid: id });
        }
      }
      // Only dividers (a new chat): the placeholder rules below decide between an empty chat and unknown content.
      if (keyed.length) return { title: titleText(titleElement), messages: keyed, content: true, top: pane.scrollTop };
    }
    // Panes without the runway (older layouts): the message's own row (chat-pane-item) when it holds only this message; the
    // author and time may sit beside the message element there rather than inside it.
    const rowOf = message => {
      const row = message.parentElement && message.parentElement.closest('[data-tid="chat-pane-item"]');
      return row && pane.contains(row) && all(S.message, row).length === 1 ? row : message;
    };
    // A row matched by a fallback candidate (chat-pane-item, listitem) counts only with a body: date dividers and system
    // rows hold no message. A chat-pane-message always counts, so a body OEP cannot find is still reported.
    const messages = all(S.message, pane).filter(message => message.matches('[data-tid="chat-pane-message"]') || first(S.body, message)).map(message => {
      const row = rowOf(message);
      const own = stamp(message);
      const time = own.at || row === message ? own : stamp(row);
      const body = first(S.body, message) || (row === message ? null : first(S.body, row));
      const author = first(S.author, message) || (row === message ? null : first(S.author, row));
      return { author: line(author), address: addressOf(author), at: time.at, shown: time.shown, text: block(body).slice(0, 8000), bodied: Boolean(body) };
    });
    const text = line(pane);
    // A new chat with no messages yet shows a placeholder: a known state (empty), unlike unknown content without rows.
    const empty = !messages.length && (Boolean(first(S.chatEmpty, pane)) || text.length <= 200 && K.noMessageWords.some(word => text.includes(word)));
    return { title: titleText(titleElement), messages, content: text.length > 0, ...(empty && { empty: true }), top: pane.scrollTop };
  }
  if (op === 'scroll-up') {
    const pane = first(S.messagePane);
    if (!pane) return { missing: 'message-pane' };
    const before = pane.scrollTop;
    pane.scrollTop = 0;
    pane.dispatchEvent(new Event('scroll'));
    return { moved: before > 0 };
  }
  // What the main area shows as a search answer now: the results list, a "no results" state, or nothing yet.
  const answer = () => {
    const region = first(S.searchResults);
    if (region) return { region, sign: 'list:' + line(region) };
    const marker = first(S.searchEmpty);
    const empty = marker ? [marker] : emptyNodes();
    return empty.length ? { empty: true, sign: 'empty:' + empty.map(line).join('|') } : { sign: '' };
  };
  const sameQuery = (box, query) => Boolean(box) && String(box.value).replace(/\s+/g, ' ').trim() === String(query).replace(/\s+/g, ' ').trim();
  const BUSY = '[aria-busy="true"]';
  // A main area or the results list is (or holds, or sits inside) a visible busy mark or a loading indicator: the search
  // still runs, and what shows meanwhile may still be the earlier answer. Every main area is checked (mains): the live
  // results page has its own [role=main] within the layout's main area, and the busy mark may sit on either or beside it.
  const busy = roots => roots.some(root => root && ([BUSY, ...S.loading].some(selector => {
    try { const marked = root.closest(selector); return Boolean(marked) && visible(marked); } catch { return false; }
  }) || all([BUSY, ...S.loading], root).length > 0));
  if (op === 'search') {
    const box = first(S.searchBox);
    if (!box) return { missing: 'search-box' };
    box.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(box, String(args.query));
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new Event('change', { bubbles: true }));
    return { focused: document.activeElement === box };
  }
  if (op === 'arm') {
    // Right before Enter: remember the query and what the main area shows now, and count every change in a main area from
    // here on (the search box's own suggestion list aside). Only a change after this moment can be this search's answer.
    // An earlier search's observer is stopped first, even when this one fails its checks below.
    disarm();
    const box = first(S.searchBox);
    if (!box || document.activeElement !== box || !sameQuery(box, args.query)) return { missing: 'search-box' };
    const record = { query: String(args.query), sign: answer().sign, changes: 0, last: Date.now(), observer: null };
    const ignored = node => {
      const element = node && (node.nodeType === 1 ? node : node.parentElement);
      return !element || element === box || S.suggestions.some(selector => Boolean(element.closest(selector)));
    };
    record.observer = new MutationObserver(list => {
      const areas = mains();
      const counted = list.filter(change => !ignored(change.target) &&
        (!areas.length || areas.some(area => area.contains(change.target) || change.target.contains(area))));
      if (!counted.length) return;
      record.changes += counted.length;
      record.last = Date.now();
    });
    // Attributes only where they say that an answer is loading or changed, never style or class churn (animations).
    record.observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true,
      attributeFilter: ['aria-busy', 'aria-hidden', 'hidden', 'data-tid'] });
    window[RECORD] = record;
    return { armed: true };
  }
  if (op === 'results') {
    const record = window[RECORD];
    // The page reloaded (or another search started): this search can no longer be told apart from an earlier one.
    if (!record || record.query !== String(args.query)) return { pending: true, lost: true };
    // The search box must still hold this query (Teams keeps it there while its results show).
    if (!sameQuery(first(S.searchBox), args.query)) return { pending: true };
    const now = answer();
    if (busy([...mains(), now.region])) return { pending: true };
    if (!now.region && !now.empty) return { pending: true };
    // Fresh: the main area changed after Enter and has been quiet since; an answer that looks like the one before Enter must
    // stay quiet longer (an earlier answer drawn again while this search runs looks exactly like it).
    const quiet = Date.now() - record.last;
    if (!record.changes || quiet < (now.sign === record.sign ? K.searchSameQuietMs : K.searchQuietMs)) return { pending: true };
    if (!now.region) return { results: [], empty: true };
    const region = now.region;
    const rows = all(S.searchResult, region);
    // A results list with content but no row OEP knows is a layout OEP does not know (the driver reports it at its deadline).
    if (!rows.length) return { pending: true, unmatched: line(region).length > 0 };
    const results = rows.map(result => {
      const timeElement = first(S.resultTime, result);
      const dated = timeElement && timeElement.matches('time[datetime]');
      const body = first(S.resultBody, result);
      const author = first(S.resultAuthor, result);
      const chat = first(S.resultChat, result);
      return { author: line(author), address: addressOf(author), at: dated ? timeElement.getAttribute('datetime') || '' : '', shown: line(timeElement),
        chat: line(chat) || (chat ? String(chat.getAttribute('title') || '').trim() : ''), text: block(body).slice(0, 2000), bodied: Boolean(body) };
    });
    return { results };
  }
  return { missing: 'operation' };
}`;

export type TeamsOperation = 'probe' | 'chats' | 'open-chat' | 'messages' | 'scroll-up' | 'search' | 'arm' | 'results' | 'disarm';

/** The expression that runs one operation in the Teams tab (Runtime.evaluate with returnByValue). */
export function teamsPageScript(op: TeamsOperation, args: Record<string, unknown> = {}, extraHosts: readonly string[] = []) {
  const known = { ...constants, appHosts: [...teamsHosts, ...extraHosts.map(host => host.toLowerCase())] };
  return `(${program})(${JSON.stringify(teamsSelectors)}, ${JSON.stringify(known)}, ${JSON.stringify(op)}, ${JSON.stringify(args)})`;
}

/**
 * The hand-off probe of the Teams sign-in window (WebEdge `handoffDoneProbe`): the sign-in is done once a Teams host
 * shows the app shell. Microsoft's sign-in has several pages (account, password, MFA) and only some show a password field,
 * so the generic probe would close the window too early.
 */
export function teamsSignedInProbe(extraHosts: readonly string[] = []) {
  const hosts = JSON.stringify([...teamsHosts, ...extraHosts.map(host => host.toLowerCase())]);
  const shell = JSON.stringify(teamsSelectors.appShell);
  return String.raw`(() => {
    const visible = element => Boolean(element) && element.getClientRects().length > 0;
    const shell = ${shell}.some(selector => { try { return [...document.querySelectorAll(selector)].some(visible); } catch { return false; } });
    const signedIn = ${hosts}.includes(location.hostname.toLowerCase()) && shell;
    return { kind: signedIn ? '' : 'sign-in', ready: document.readyState, url: location.href };
  })()`;
}

export type ProbeResult = { host: string; ready: string; shell: boolean; blocked: boolean; signIn: boolean; loading: boolean };
export type ChatItem = { key: string; title: string; titled: boolean; preview: string; at: string; shown: string; meeting: boolean; unread: boolean };
/**
 * `address`: the author's e-mail address when the page shows one with the author (empty otherwise). `keyed`: the parts
 * were found by the message's own id (the live pane), so an empty author is unknown, never the previous message's author.
 * `kind: 'event'`: a Teams system row (meeting started or ended, people joined, were added or invited, the meeting was
 * named), without author or time. `mid`: the message id of the live pane (never shown; teams-web.ts checks whether it
 * can stand for an event's time).
 */
export type PageMessage = { author: string; address?: string; at: string; shown: string; text: string; bodied: boolean; keyed?: boolean;
  kind?: 'event'; mid?: string };
export type PageResult = PageMessage & { chat: string };

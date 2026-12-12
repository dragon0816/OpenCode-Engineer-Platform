// A Teams driver over the synthetic fake Teams data, without a browser (contract and Settings tests). Everything is invented.
import type { ChatItem, PageMessage, PageResult } from '../../../apps/adapter/src/runs/teams-page.ts';
import { TeamsError, type TeamsDriver, type TeamsErrorCode, type TeamsSignIn } from '../../../apps/adapter/src/runs/teams-web.ts';
import { fakeAuthorAddresses, fakeChats } from './fake-teams.ts';

export class FakeTeamsDriver implements TeamsDriver {
  calls: string[] = [];
  /** The absolute deadline each call was given (undefined: none). */
  deadlines: (number | undefined)[] = [];
  /** The next calls fail with this code (for example teams-not-signed-in). */
  failure?: TeamsErrorCode;
  signedIn: TeamsSignIn = { available: true, signInOpen: false, state: 'unknown' };

  private check(call: string) {
    this.calls.push(call);
    if (this.failure) throw new TeamsError(this.failure, this.failure === 'teams-layout-unrecognized' ? { missing: 'chat-list' } : undefined);
  }

  async chats(_signal?: AbortSignal, deadline?: number): Promise<ChatItem[]> {
    this.deadlines.push(deadline);
    this.check('chats');
    return fakeChats.map(chat => {
      const last = chat.messages.at(-1)!;
      return { key: chat.key, title: chat.title, titled: true, preview: last.text, at: last.at, shown: '', meeting: Boolean(chat.meeting),
        unread: Boolean(chat.unread) };
    });
  }

  async read(chat: { key: string; title: string }, _since?: number, _signal?: AbortSignal, deadline?: number):
    Promise<{ title: string; messages: PageMessage[]; partial?: boolean }> {
    this.deadlines.push(deadline);
    this.check('read');
    const found = fakeChats.find(entry => entry.key === chat.key)!;
    return { title: found.title, messages: found.messages.map(message => ({ author: message.sameAuthor ? '' : message.author,
      address: message.sameAuthor ? '' : fakeAuthorAddresses[message.author] ?? '', at: message.at, shown: '', text: message.text, bodied: true })) };
  }

  async search(query: string, _signal?: AbortSignal, deadline?: number): Promise<PageResult[]> {
    this.deadlines.push(deadline);
    this.check('search');
    return fakeChats.flatMap(chat => chat.messages.filter(message => message.text.toLowerCase().includes(query.toLowerCase()))
      .map(message => ({ author: message.author, address: fakeAuthorAddresses[message.author] ?? '', at: message.at, shown: '', text: message.text,
        bodied: true, chat: chat.title })));
  }

  status() { return this.signedIn; }

  async signIn() {
    this.calls.push('sign-in');
    this.signedIn = { ...this.signedIn, signInOpen: true };
    return this.signedIn;
  }

  async close() {}
}

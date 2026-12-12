import { connect } from './app-bridge.js';
import { strings } from './strings.js';

const oep = await connect();
// The browser tests call the bridge from the page's own world, as page code would.
globalThis.oep = oep;
const find = id => document.getElementById(id);
const text = (key, values = {}) => strings[oep.host.locale][key].replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
let remembered = (await oep.call('viewer.get', { key: 'note' })).value;
let job;

function render() {
  find('heading').textContent = text('heading');
  find('locale').textContent = text('locale');
  find('scheme').textContent = text(oep.host.theme.scheme);
  find('stages').replaceChildren(...strings[oep.host.locale].stages.map(name => Object.assign(document.createElement('li'), { textContent: name })));
  find('note-label').textContent = text('note');
  find('remember').textContent = text('remember');
  find('remembered').textContent = remembered === null ? '' : text('remembered', { value: remembered });
  find('run').textContent = text('run');
  find('job').textContent = job ? text('job', { state: job }) : '';
  document.body.dataset.scheme = oep.host.theme.scheme;
}

find('remember').addEventListener('click', async () => {
  remembered = find('note').value;
  await oep.call('viewer.set', { key: 'note', value: remembered });
  render();
});
find('run').addEventListener('click', async () => {
  const started = await oep.call('jobs.start', { worker: 'oep.synthetic.worker', input: {} });
  job = started.state;
  oep.on('job.update', update => { if (update.id === started.id) { job = update.state; render(); } });
  await oep.call('jobs.watch', { id: started.id });
  render();
});
// A call the manifest does not grant (knowledge.read): the adapter refuses it and the page shows the code.
find('probe').addEventListener('click', async () => {
  try {
    await oep.call('knowledge.editions.list', {});
    find('probe-result').textContent = 'allowed';
  } catch (error) { find('probe-result').textContent = error.code; }
});
oep.on('locale.changed', render);
oep.on('host.theme', render);
render();
await oep.ready();

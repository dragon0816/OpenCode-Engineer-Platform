// A page with its own code (design docs/design/APPLICATION_SELF_CONTAINED_UI.md). It connects to OEP, follows OEP's
// language and theme, keeps a per-person value with viewer.*, runs the Application's worker with jobs.start and follows
// it with jobs.watch. Try it without OEP: `oep-app preview <folder>`.
import { connect } from './app-bridge.js';
import { message } from './messages.js';

const $ = id => document.getElementById(id);
const oep = await connect();
const text = (key, values) => message(oep.host.locale, key, values);
let remembered = (await oep.call('viewer.get', { key: 'name' })).value ?? '';

function render() {
  $('title').textContent = text('title');
  $('intro').textContent = text('intro');
  $('name-label').textContent = text('nameLabel');
  $('run').textContent = text('run');
  $('remembered').textContent = remembered ? text('remembered', { name: remembered }) : '';
  if (!$('name').value) $('name').value = remembered;
}

function show(update) {
  if (update.state === 'succeeded') $('result').textContent = update.result?.message ?? '';
  else if (update.state === 'failed') fail(update.error ?? update.state);
  else $('result').textContent = text('running');
  $('run').disabled = update.state === 'starting' || update.state === 'running';
}

function fail(error) {
  $('error').hidden = false;
  $('error').textContent = text('failed', { message: error?.message ?? String(error) });
  $('run').disabled = false;
}

oep.on('locale.changed', render);
oep.on('job.update', show);
$('greet').addEventListener('submit', async event => {
  event.preventDefault();
  $('error').hidden = true;
  const name = $('name').value.trim();
  try {
    if (name !== remembered) {
      await oep.call('viewer.set', { key: 'name', value: name });
      remembered = name;
    }
    const job = await oep.call('jobs.start', { worker: 'example.pageui.greet', input: { name } });
    show(job);
    if (job.state === 'starting' || job.state === 'running') await oep.call('jobs.watch', { id: job.id });
  } catch (error) { fail(error); }
  render();
});

render();
await oep.call('ui.title', { title: text('title') });
await oep.ready();

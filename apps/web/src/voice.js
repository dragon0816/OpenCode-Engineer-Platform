import { errorText, request, serverText } from './api.js';
import { getLocale, message, setAttribute, setText } from './i18n.js';

const unavailableKey = 'oep.speech-service-unavailable';
const unavailableMessage = message('voice.speech-service-unavailable');
const permissionDenied = message('voice.microphone-access-denied');
const genericError = message('voice.could-not-complete-dictation-try-again');
const noSpeech = message('voice.no-speech-detected-try-again-or-type');
const defaultModel = 'speech-to-text';
const recordingType = 'audio/webm;codecs=opus';
const maxDurationMs = 120_000;
const maxBytes = 4 * 1024 * 1024;
const mediaErrors = new Map([
  ['NotAllowedError', permissionDenied],
  ['NotFoundError', message('voice.microphone-not-found')],
  ['NotReadableError', message('voice.microphone-not-readable')],
]);
const desktop = /\bElectron\//.test(navigator.userAgent);
const speechErrors = new Map([
  ['not-allowed', permissionDenied],
  ['service-not-allowed', unavailableMessage],
  ['audio-capture', message('voice.microphone-capture-failed')],
  ['no-speech', noSpeech],
]);
const permissionMessages = new Map([
  ['denied', message('voice.microphone-status-denied')],
  ['granted', message('voice.microphone-status-granted')],
  ['prompt', message('voice.microphone-status-prompt')],
]);

function settingsURL() {
  const brands = navigator.userAgentData?.brands?.map(({ brand }) => brand) ?? [];
  let browser;
  if (brands.includes('Microsoft Edge') || /\bEdg\//.test(navigator.userAgent)) browser = 'edge';
  else if (brands.includes('Google Chrome') || brands.includes('Chromium') || /\bChrome\//.test(navigator.userAgent)) browser = 'chrome';
  return browser && `${browser}://settings/content/siteDetails?site=${encodeURIComponent(location.origin)}`;
}

async function microphonePermission() {
  try { return (await navigator.permissions?.query({ name: 'microphone' }))?.state; }
  catch { return undefined; }
}

export function bindVoice(enabled, button, status, composer, getContext, report) {
  const dialog = document.getElementById('microphone-permission');
  const permissionStatus = document.getElementById('microphone-permission-status');
  const copyHelp = document.getElementById('microphone-copy-help');
  const copy = document.getElementById('copy-microphone-settings');
  const copyStatus = document.getElementById('microphone-copy-status');
  const urlInput = document.getElementById('microphone-settings-url');
  const recheck = document.getElementById('recheck-microphone');
  const close = document.getElementById('close-microphone-permission');
  const source = document.getElementById('voice-source');
  const gatewaySettings = document.getElementById('voice-gateway-settings');
  const model = document.getElementById('voice-model');
  const models = document.getElementById('voice-models');
  const language = document.getElementById('voice-language');
  const test = document.getElementById('test-voice');
  const testStatus = document.getElementById('voice-test-status');
  const recordingStatus = document.getElementById('voice-recording-status');
  let preferred;
  let preferredModel;
  let microphoneEnabled;
  let saving = Promise.resolve();
  let verifiedModel;
  let checking;
  let attempt;
  let permissionCheck;
  let url;
  let serviceUnavailable = sessionStorage.getItem(unavailableKey) === '1';
  const legacyPreference = localStorage.getItem('oep.microphone');
  if (desktop) {
    source.querySelector('[value=browser]').remove();
    document.getElementById('microphone-browser-help').hidden = true;
    document.getElementById('microphone-desktop-help').hidden = false;
  }
  model.value = preferredModel || defaultModel;
  const effectiveSource = () => desktop ? 'gateway' : preferred || (verifiedModel ? 'gateway' : 'browser');

  async function loadSettings() {
    try {
      const settings = await request('/api/voice/settings');
      preferred = settings.source;
      preferredModel = settings.model;
      microphoneEnabled = settings.enabled;
      model.value = preferredModel || defaultModel;
      language.value = settings.language ?? 'locale';
    } catch (error) {
      setText(status, errorText(error, genericError));
    }
    update();
  }

  function save(data) {
    saving = saving.then(() => request('/api/voice/settings', { data })).catch(error => { setText(status, errorText(error, genericError)); });
  }

  function update() {
    const selected = effectiveSource();
    const desktopUnavailable = desktop && !verifiedModel;
    source.value = selected;
    gatewaySettings.hidden = selected !== 'gateway';
    enabled.checked = microphoneEnabled ??
      (legacyPreference ? legacyPreference === 'on' : selected === 'gateway' && Boolean(verifiedModel));
    enabled.disabled = desktopUnavailable;
    enabled.closest('label').hidden = desktopUnavailable;
    document.getElementById('microphone-settings-help').hidden = desktopUnavailable;
    document.getElementById('microphone-desktop-note').hidden = !desktopUnavailable;
    button.hidden = desktopUnavailable || !enabled.checked;
    button.disabled = composer.disabled || Boolean(attempt?.transcribing);
    const unavailable = selected === 'browser' && serviceUnavailable;
    for (const [name, value] of [['aria-disabled', 'true'], ['title', unavailableMessage], ['aria-description', unavailableMessage]]) {
      setAttribute(button, name, unavailable ? value : '');
      if (!unavailable) button.removeAttribute(name);
    }
    if (button.hidden || composer.disabled || (attempt && attempt.source !== selected)) cancel();
  }

  async function refresh(startup = false) {
    if (checking && (startup || !checking.startup)) return;
    checking?.controller.abort();
    const controller = new AbortController();
    checking = { controller, startup };
    test.disabled = true;
    setText(testStatus, message('voice.testing'));
    try {
      const result = await request('/api/voice/status', {
        data: { ...(preferredModel && { model: preferredModel }), ...(startup && { startup }) }, signal: controller.signal,
      });
      if (checking?.controller !== controller) return;
      models.replaceChildren(...result.models.map(id => new Option(id, id)));
      model.value = preferredModel || result.model;
      verifiedModel = result.available ? result.model : undefined;
      setText(testStatus, result.available ? message('voice.test-passed') : serverText(result.issue, genericError));
    } catch (error) {
      if (checking?.controller !== controller) return;
      verifiedModel = undefined;
      setText(testStatus, errorText(error, genericError));
    } finally {
      if (checking?.controller === controller) {
        checking = undefined;
        test.disabled = false;
        update();
      }
    }
  }

  function finish() {
    const prior = attempt;
    attempt = undefined;
    clearTimeout(prior?.limit);
    prior?.controller.abort();
    if (prior?.recorder?.state === 'recording') prior.recorder.stop();
    for (const track of prior?.stream?.getTracks() ?? []) track.stop();
    recheck.removeAttribute('aria-disabled');
    button.setAttribute('aria-pressed', 'false');
    button.disabled = composer.disabled;
    setText(button, message('ui.start-dictation'));
    recordingStatus.hidden = true;
    setText(recordingStatus, '');
  }

  function cancel() {
    const prior = attempt;
    if (prior) {
      finish();
      prior.recognition?.abort();
    }
    if (dialog.open) dialog.close();
  }

  async function refreshPermission() {
    const check = microphonePermission();
    permissionCheck = check;
    const state = await check;
    if (permissionCheck === check && dialog.open) {
      setText(permissionStatus, permissionMessages.get(state) ?? message('voice.microphone-status-unknown'));
    }
  }

  function showPermissionHelp() {
    if (!dialog.open) {
      url = desktop ? undefined : settingsURL();
      copyHelp.hidden = copy.hidden = !url;
      copyStatus.hidden = urlInput.hidden = true;
      setText(permissionStatus, '');
      dialog.showModal();
    }
    void refreshPermission();
  }

  function fail(reason) {
    finish();
    if (reason === permissionDenied) {
      showPermissionHelp();
    } else if (dialog.open) {
      dialog.close();
    }
    if (reason === unavailableMessage) {
      serviceUnavailable = true;
      sessionStorage.setItem(unavailableKey, '1');
      update();
    }
    if (reason) report(desktop && reason === permissionDenied ? message('voice.desktop-microphone-help') : reason);
  }

  function insert(current, transcript) {
    if (attempt !== current || current.context !== getContext() || composer.disabled) return;
    const text = transcript?.trim();
    if (!text) { report(noSpeech); return; }
    const { selectionStart: start, selectionEnd: end, value } = composer;
    const prefix = /\S$/.test(value.slice(0, start)) ? ' ' : '';
    const suffix = /^\S/.test(value.slice(end)) ? ' ' : '';
    const remaining = composer.maxLength - value.length + end - start;
    composer.setRangeText((prefix + text + suffix).slice(0, remaining), start, end, 'end');
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    composer.focus();
    report();
  }

  function record(current) {
    const chunks = [];
    let size = 0;
    const capture = new MediaRecorder(current.stream, { mimeType: recordingType });
    current.recorder = capture;
    capture.ondataavailable = ({ data }) => {
      if (attempt !== current || !data.size) return;
      size += data.size;
      if (size > maxBytes) fail(message('server.voice-too-long'));
      else chunks.push(data);
    };
    capture.onerror = () => { if (attempt === current) fail(genericError); };
    capture.onstop = async () => {
      if (attempt !== current) return;
      clearTimeout(current.limit);
      for (const track of current.stream.getTracks()) track.stop();
      current.stream = undefined;
      if (!size) { fail(noSpeech); return; }
      if (!current.durationMs || current.durationMs > maxDurationMs) { fail(message('server.voice-too-long')); return; }
      current.transcribing = true;
      button.disabled = true;
      setText(recordingStatus, message('voice.transcribing'));
      try {
        const result = await request('/api/voice/transcribe', { signal: current.controller.signal, audio: {
          blob: new Blob(chunks, { type: recordingType }), model: current.model, durationMs: current.durationMs, language: current.language,
        } });
        insert(current, result.text);
        if (attempt === current) finish();
      } catch (error) {
        if (attempt === current) fail(errorText(error, genericError));
      }
    };
    capture.start(1000);
    current.startedAt = performance.now();
    current.limit = setTimeout(() => { if (attempt === current) fail(message('server.voice-too-long')); }, maxDurationMs);
    setText(button, message('voice.stop-dictation'));
    setText(recordingStatus, message('voice.recording'));
    recordingStatus.hidden = false;
    report();
  }

  async function start() {
    const selected = effectiveSource();
    const gateway = selected === 'gateway';
    if (attempt || !enabled.checked || composer.disabled || (!gateway && serviceUnavailable)) return;
    const Speech = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!navigator.mediaDevices?.getUserMedia || (gateway ? !window.MediaRecorder?.isTypeSupported(recordingType) : !Speech)) {
      fail(message('voice.this-browser-doesnt-support-dictation-enter-the'));
      return;
    }
    const current = { context: getContext(), controller: new AbortController(), source: selected, model: preferredModel || verifiedModel || defaultModel,
      language: language.value === 'auto' ? 'auto' : getLocale() === 'en' ? 'en' : 'zh' };
    attempt = current;
    recheck.setAttribute('aria-disabled', 'true');
    button.setAttribute('aria-pressed', 'true');
    setText(button, message('voice.cancel-dictation'));
    if (dialog.open) void refreshPermission();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!gateway || attempt !== current) for (const track of stream.getTracks()) track.stop();
      else current.stream = stream;
    } catch (error) {
      if (attempt === current) fail(mediaErrors.get(error.name) ?? genericError);
      return;
    }
    if (attempt !== current) return;
    if (dialog.open) dialog.close();

    try {
      if (gateway) { record(current); return; }
      const policy = await request(`${current.context.path}/voice-policy`, { signal: current.controller.signal });
      if (attempt !== current) return;
      if (!policy.browserSpeech) { fail(message('voice.confidential-gateway-only')); return; }
      const capture = new Speech();
      current.recognition = capture;
      capture.lang = getLocale();
      capture.interimResults = false;
      capture.onresult = (event) => insert(current, event.results[event.resultIndex]?.[0]?.transcript);
      capture.onerror = (event) => {
        if (attempt === current) fail(event.error === 'aborted' ? undefined : speechErrors.get(event.error) ?? genericError);
      };
      capture.onend = () => { if (attempt === current) finish(); };
      report();
      capture.start();
    } catch (error) {
      if (attempt === current) fail(mediaErrors.get(error.name) ?? genericError);
    }
  }

  enabled.addEventListener('change', () => {
    microphoneEnabled = enabled.checked;
    localStorage.setItem('oep.microphone', enabled.checked ? 'on' : 'off');
    save({ enabled: enabled.checked });
    setText(status, enabled.checked ? message('voice.start-dictation-in-the-message-box') : message('voice.voice-input-is-off'));
    update();
  });
  source.addEventListener('change', () => {
    preferred = source.value;
    save({ source: preferred });
    update();
    if (preferred === 'gateway' && !verifiedModel) void refresh();
  });
  model.addEventListener('change', () => {
    preferredModel = model.value.trim() || defaultModel;
    if (!desktop) preferred = 'gateway';
    save({ ...(!desktop && { source: preferred }), model: preferredModel });
    checking?.controller.abort();
    checking = undefined;
    verifiedModel = undefined;
    test.disabled = false;
    cancel();
    setText(testStatus, '');
    update();
  });
  language.addEventListener('change', () => save({ language: language.value }));
  test.addEventListener('click', () => void refresh());
  button.addEventListener('click', () => {
    if (attempt?.recorder?.state === 'recording') {
      attempt.durationMs = Math.max(1, Math.round(performance.now() - attempt.startedAt));
      clearTimeout(attempt.limit);
      button.disabled = true;
      attempt.recorder.stop();
    } else if (attempt) cancel();
    else void start();
  });
  recheck.addEventListener('click', start);
  close.addEventListener('click', cancel);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    cancel();
  });
  copy.addEventListener('click', async () => {
    const address = url;
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      if (!dialog.open) return;
      urlInput.hidden = true;
      setText(copyStatus, message('voice.settings-url-copied'));
    } catch {
      if (!dialog.open) return;
      urlInput.value = address;
      urlInput.hidden = false;
      urlInput.focus();
      urlInput.select();
      setText(copyStatus, message('voice.copy-failed'));
    }
    copyStatus.hidden = false;
  });
  update();
  return { update, cancel, refresh, loadSettings };
}

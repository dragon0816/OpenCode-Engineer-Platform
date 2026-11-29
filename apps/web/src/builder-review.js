// Owner side of the capability builder: the review screens behind its chat consent cards (ChatProposals), the test
// evidence (proof bundle) in review panels, the Skill import review, and project Python environments. Every change still
// goes through an existing owner action.
import { errorText, request } from './api.js';
import { message, setText, t } from './i18n.js';
import { capabilityAction as action, capabilityBadge } from './capability-cards.js';

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) setText(node, content);
  if (className) node.className = className;
  return node;
}

function data(tag, text, className) {
  const node = element(tag, text, className);
  node.dataset.uiContent = '';
  return node;
}

/** The proof bundle the agent submitted: checks, trials, files and what the trials did not cover. */
export function proofSection(proof) {
  const section = element('details', undefined, 'builder-proof');
  section.dataset.builderProof = '';
  section.open = true;
  section.append(element('summary', message('builder.proof')));
  if (proof.summary) section.append(data('p', proof.summary));
  const checks = proof.checks?.[0];
  section.append(element('h4', message('builder.checks')),
    capabilityBadge(checks?.result === 'pass' ? message('builder.passed') : message('builder.failed'), checks?.result === 'pass' ? 'active' : 'pending'));
  const trials = element('ul');
  for (const trial of proof.trials ?? []) {
    const row = data('li', `${trial.case} · ${trial.kind}${trial.status ? ' · ' + trial.status : ''}`);
    row.append(' ', capabilityBadge(trial.result === 'pass' ? message('builder.passed') : message('builder.failed'),
      trial.result === 'pass' ? 'active' : 'pending'));
    trials.append(row);
  }
  section.append(element('h4', message('builder.trials')), trials);
  if (proof.notCovered?.length) {
    const list = element('ul');
    for (const item of proof.notCovered) list.append(data('li', item));
    section.append(element('h4', message('builder.not-covered')), list);
  }
  const files = element('ul');
  for (const file of proof.files ?? []) files.append(data('li', `${file.path} · ${file.bytes} B · ${file.sha256.slice(0, 12)}`));
  const advanced = element('details');
  advanced.append(element('summary', message('builder.files')), files, data('small', 'SHA-256 ' + proof.digest, 'capability-identity'));
  section.append(advanced);
  return section;
}

/**
 * Opens the existing owner screen for a builder consent card (a ChatProposals card in the conversation). The model never
 * reaches these routes; the owner's own click in this paired UI is the approval.
 */
export function bindBuilderReview({ openPanel, openWorkflow, openSkillRevision, refresh }) {
  // A new Skill: the staged package with its instructions and test evidence. Install is the existing Skills → Import
  // operation, claimed once with this card's continuation.
  async function skillInstall(review, opener) {
    const form = review.prefill;
    const { body, signal } = openPanel('builder-skill-' + review.requestId, message('builder.skill-install-title', { name: form.name }), opener);
    if (body.dataset.builderReview) return;
    body.dataset.builderReview = 'skill-install';
    const status = element('p');
    status.setAttribute('role', 'status');
    const procedure = data('pre', form.instructions, 'skill-procedure');
    const install = action(message('builder.install-skill'), () => void decide('apply'));
    install.className = 'button-primary';
    install.dataset.builderAction = 'apply';
    const decline = action(message('builder.decline'), () => void decide('decline'));
    decline.dataset.builderAction = 'decline';
    const controls = element('div', undefined, 'plugin-actions');
    controls.append(install, decline);
    body.replaceChildren(data('h3', form.name), data('p', form.description, 'capability-description'), controls, status,
      element('h4', message('capabilities.skill-procedure')), procedure);
    if (form.proof) body.append(proofSection(form.proof));
    async function decide(operation) {
      if (operation === 'apply' && !window.confirm(t('builder.install-skill-confirm', { name: form.name }))) return;
      install.disabled = decline.disabled = true;
      try {
        if (operation === 'apply') await request('/api/capabilities/skills/zip', { data: {}, proposal: review.continuation, signal });
        else await request(`/api/chat-proposals/${review.requestId}/decline`, { data: { continuation: review.continuation }, signal });
        setText(status, operation === 'apply' ? message('builder.skill-installed') : message('builder.declined'));
        controls.hidden = true;
        refresh?.();
      } catch (error) {
        if (!signal.aborted) setText(status, errorText(error));
        install.disabled = decline.disabled = false;
      }
    }
  }

  async function openProposal(review, opener) {
    const form = review.prefill;
    if (review.action === 'builder-workflow') await openWorkflow(form.workflowId, opener);
    else if (review.action === 'builder-skill-revision') await openSkillRevision(form.name, form.name, form.revision, opener);
    else if (review.action === 'builder-skill') await skillInstall(review, opener);
    refresh?.();
  }

  function pythonFiles(python) {
    const list = element('ul', undefined, 'builder-files');
    for (const file of python.files) {
      const item = element('li');
      const link = data('a', `${file.path} (${file.bytes} B)`);
      link.href = `/api/python-envs/${python.env}/outputs/${python.run}/${file.sha256}`;
      link.download = file.path.split('/').at(-1);
      item.append(link);
      list.append(item);
    }
    return list;
  }

  async function pythonEnvironments(opener) {
    const { body, signal } = openPanel('python-environments', message('builder.python-title'), opener);
    if (body.dataset.builderReview) return;
    body.dataset.builderReview = 'python';
    const status = element('p');
    status.setAttribute('role', 'status');
    const file = element('input');
    file.type = 'file';
    file.accept = '.whl';
    const hash = element('input');
    hash.maxLength = 64;
    hash.placeholder = t('builder.hash-placeholder');
    hash.dataset.wheelHash = '';
    const mirror = element('input');
    mirror.type = 'url';
    mirror.maxLength = 2048;
    const mirrorForm = element('form', undefined, 'settings-group');
    const mirrorLabel = element('label', message('builder.python-mirror'));
    const mirrorSave = element('button', message('builder.mirror-save'));
    mirrorLabel.append(mirror);
    mirrorForm.append(mirrorLabel, mirrorSave);
    mirrorForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (!event.isTrusted || mirrorSave.disabled) return;
      mirrorSave.disabled = true;
      try {
        await request('/api/python-envs/mirror', { data: { url: mirror.value.trim() || null }, signal });
        await load();
        setText(status, message('hostGrants.saved'));
      } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
      finally { mirrorSave.disabled = false; }
    });
    const list = element('div');
    async function load() {
      const state = await request('/api/python-envs', { signal });
      list.replaceChildren();
      const limits = state.limits;
      list.append(data('p', message('builder.python-limits', { minutes: Math.round(limits.timeoutSeconds / 60), memory: limits.memoryMiB,
        files: limits.outputFiles, output: limits.outputMiB }), 'muted'));
      mirror.value = state.mirror.url ?? '';
      for (const env of state.environments) {
        const section = element('section', undefined, 'builder-env');
        section.append(data('h4', `${env.agent} · ${env.project}`));
        section.append(data('p', env.dataPack.available ? message('builder.data-pack', { packages: env.dataPack.packages.map(item => item.name + ' ' + item.version).join(', ') })
          : message('builder.data-pack-missing'), 'muted'));
        const packages = element('ul');
        for (const item of env.packages) {
          const row = data('li', `${item.name} ${item.version} · ${item.license} · ${item.sha256.slice(0, 12)}`);
          row.append(' ', action(message('capabilities.uninstall'), () => void request(`/api/python-envs/${env.id}/remove-package`,
            { data: { name: item.name }, signal }).then(load, error => setText(status, errorText(error)))));
          packages.append(row);
        }
        const upload = action(message('builder.import-wheel'), async () => {
          const chosen = file.files[0];
          if (!chosen) { setText(status, message('builder.choose-wheel')); return; }
          try {
            const bytes = await chosen.arrayBuffer();
            await request(`/api/python-envs/${env.id}/wheels`, { bytes, sha256: hash.value.trim(), signal,
              pluginFile: chosen.name });
            setText(status, message('builder.wheel-imported'));
            await load();
          } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
        });
        upload.dataset.wheelImport = env.id;
        section.append(packages, upload);
        if (state.mirror.available) {
          const wheel = element('input');
          wheel.maxLength = 1024;
          const label = element('label', message('builder.mirror-relative-wheel'));
          label.append(wheel);
          const download = action(message('builder.mirror-approve-install'), async () => {
            if (!window.confirm(t('builder.mirror-confirm'))) return;
            download.disabled = true;
            try {
              await request('/api/python-envs/' + env.id + '/mirror-wheel',
                { data: { path: wheel.value.trim(), sha256: hash.value.trim(), approved: true }, signal });
              await load();
              setText(status, message('builder.wheel-imported'));
            } catch (error) { if (!signal.aborted) setText(status, errorText(error)); }
            finally { download.disabled = false; }
          });
          section.append(label, download);
        }
        list.append(section);
      }
      if (!state.environments.length) list.append(element('p', message('builder.python-empty')));
    }
    const picker = element('div', undefined, 'capability-toolbar');
    picker.append(file, hash);
    body.replaceChildren(element('p', message('builder.python-help')), mirrorForm, picker, status, list);
    await load().catch(error => setText(status, errorText(error)));
  }

  return { openProposal, pythonFiles, pythonEnvironments };
}

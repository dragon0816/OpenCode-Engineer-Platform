// Chat cards of the SOP plan-then-build flow: the build plan the assistant proposed (oep_build_plan) and the outcome of
// assembling it (oep_build_assemble). The plan card is not an approval: 「照這個計畫建置」 only sends that sentence as the
// owner's next message, and the owner can instead reply with changes. A passing draft offers Run right away.
import { message, setText } from './i18n.js';

const sources = { sop: message('buildPlan.source-sop'), attachment: message('buildPlan.source-attachment'),
  owner: message('buildPlan.source-owner'), template: message('buildPlan.source-template') };
// What each Workflow step of a template does, in the UI language (the run log names the same steps by number).
const templateSteps = { 'sales-orders': [message('buildPlan.sales-orders-step-1'), message('buildPlan.sales-orders-step-2'),
  message('buildPlan.sales-orders-step-3')] };

function content(node, tag, text, className) {
  const element = node(tag, undefined, className);
  element.textContent = text;
  element.dataset.uiContent = '';
  return element;
}

/** The plan and outcome cards. `send` posts a message as the owner; `openWorkflow` opens the draft's run panel. */
export function bindBuildCards({ node, button, send, openWorkflow, workflowOffer }) {
  function planCard(plan, readOnly) {
    const card = node('section', undefined, 'build-plan-card');
    card.dataset.buildPlan = plan.build + ':' + plan.revision;
    card.dataset.current = String(plan.current);
    const heading = node('h3');
    heading.append(node('span', message('buildPlan.title')), document.createTextNode(' · '));
    heading.append(content(node, 'span', plan.title));
    card.append(heading);
    card.append(node('p', plan.template ? message('buildPlan.meta-template', { template: plan.template, revision: plan.revision })
      : message('buildPlan.meta', { revision: plan.revision }), 'build-plan-meta'));
    const steps = node('ol', undefined, 'build-plan-steps');
    const workflowSteps = Array.isArray(plan.workflowSteps) ? plan.workflowSteps : [];
    if (workflowSteps.length) {
      // The same steps as the Workflow and its run log; the plan's parts are listed under the step they belong to.
      steps.classList.add('build-plan-workflow-steps');
      workflowSteps.forEach((capability, index) => {
        const item = node('li');
        item.dataset.workflowStep = String(index + 1);
        const label = templateSteps[plan.template]?.[index];
        item.append(node('strong', message('buildPlan.workflow-step', { step: index + 1 })));
        if (label) item.append(document.createTextNode(' · '), node('span', label));
        item.append(content(node, 'small', capability, 'build-plan-capability'));
        const parts = plan.steps.filter(step => step.templateStep === index);
        if (parts.length) {
          const list = node('ul', undefined, 'build-plan-parts');
          for (const step of parts) list.append(content(node, 'li', step.text));
          item.append(list);
        }
        steps.append(item);
      });
      card.append(node('h4', message('buildPlan.steps')),
        node('p', message('buildPlan.workflow-steps-note', { count: workflowSteps.length }), 'build-plan-meta'), steps);
    } else {
      for (const step of plan.steps) {
        const item = node('li');
        item.append(content(node, 'span', step.text), content(node, 'small', step.capability, 'build-plan-capability'));
        steps.append(item);
      }
      card.append(node('h4', message('buildPlan.steps')), steps);
    }
    if (plan.parameters.length) {
      const list = node('ul', undefined, 'build-plan-values');
      for (const parameter of plan.parameters) {
        const item = node('li');
        item.dataset.parameter = parameter.name;
        item.dataset.missing = String(parameter.missing);
        item.append(content(node, 'span', parameter.label ? `${parameter.label} (${parameter.name})` : parameter.name, 'build-plan-name'));
        if (parameter.missing) item.append(node('strong', message('buildPlan.missing'), 'build-plan-missing'));
        else {
          item.append(content(node, 'span', String(parameter.value), 'build-plan-value'));
          if (Object.hasOwn(sources, parameter.source)) item.append(node('small', sources[parameter.source]));
        }
        list.append(item);
      }
      card.append(node('h4', message('buildPlan.values')), list);
    }
    if (plan.folder) card.append(node('p', message('buildPlan.folder', { folder: plan.folder })));
    if (plan.questions.length) {
      const list = node('ul', undefined, 'build-plan-questions');
      for (const question of plan.questions) list.append(content(node, 'li', question));
      card.append(node('h4', message('buildPlan.questions')), list);
    }
    if (plan.operations) card.append(node('p', message('buildPlan.operations', { count: plan.operations }), 'build-plan-meta'));
    const footer = node('div', undefined, 'build-plan-actions');
    if (!plan.current) footer.append(node('p', message('buildPlan.superseded')));
    else if (plan.buildDirectly) footer.append(node('p', message('buildPlan.building-directly')));
    else if (plan.assembled) footer.append(node('p', message('buildPlan.assembled')));
    else if (!readOnly) {
      const build = button(message('buildPlan.build'), () => {
        if (send(message('buildPlan.build-text')())) build.disabled = true;
      });
      build.dataset.buildPlanAction = 'build';
      footer.append(build, node('p', message('buildPlan.edit-hint'), 'build-plan-hint'));
    }
    card.append(footer);
    return card;
  }

  function failureText(result) {
    const failure = result.failure ?? {};
    if (result.stage === 'check') return message('buildPlan.check-failed', { count: result.findings?.length ?? 0 });
    if (result.stage === 'trial' && failure.step !== undefined) {
      const parts = [message('buildPlan.trial-step', { step: failure.step, target: failure.target ?? '' })];
      if (failure.action !== undefined) {
        parts.push(message('buildPlan.trial-action', { action: failure.action, what: [failure.do, failure.actionTarget].filter(Boolean).join(' ') }));
      }
      if (failure.page) parts.push(message('buildPlan.trial-page', { page: failure.page }));
      return message('buildPlan.trial-failed', { where: () => parts.map(part => part()).join(' · '), reason: failure.reason ?? '' });
    }
    return message('buildPlan.assemble-failed', { reason: failure.reason ?? '' });
  }

  function resultCard(result, readOnly, context, toolID) {
    const card = node('section', undefined, 'build-result-card');
    card.dataset.buildResult = result.result;
    card.dataset.stage = result.stage;
    const status = node('p');
    status.setAttribute('role', 'status');
    card.append(status);
    if (result.result === 'pass') {
      setText(status, message('buildPlan.passed'));
      if (result.workflow && !readOnly) {
        if (result.stage !== 'trial') {
          const run = button(message('buildPlan.run'), () => void openWorkflow(result.workflow.id, run));
          run.dataset.buildPlanAction = 'run';
          card.append(run);
        }
        card.append(workflowOffer(context, result.workflow, toolID));
      }
      if (result.stage !== 'trial') card.append(node('p', message('buildPlan.compare-hint'), 'build-plan-hint'));
    } else if (result.result === 'skipped') {
      setText(status, message('buildPlan.trial-skipped', { values: (result.needs ?? []).join(', ') }));
    } else {
      setText(status, failureText(result));
      if (result.findings?.length) {
        const list = node('ul');
        for (const finding of result.findings) list.append(content(node, 'li', finding));
        card.append(list);
      }
    }
    return card;
  }

  return {
    /** The card for a tool of a chat message, or undefined. Unchanged cards are reused so focus stays put. */
    render(tool, readOnly, context) {
      const data = tool.buildPlan ?? tool.buildResult;
      if (!data || tool.status === 'running') return undefined;
      const cache = context.buildCards ??= new Map();
      const signature = JSON.stringify([tool.buildPlan, tool.buildResult, readOnly]);
      const previous = cache.get(tool.id);
      if (previous?.signature === signature) return previous.card;
      const card = tool.buildPlan ? planCard(tool.buildPlan, readOnly) : resultCard(tool.buildResult, readOnly, context, tool.id);
      cache.set(tool.id, { signature, card });
      return card;
    },
  };
}

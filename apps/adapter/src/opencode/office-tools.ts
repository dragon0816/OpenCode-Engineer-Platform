import { officeCall, officeNeedsConfirmation, officeTargets, type OfficeTarget } from '../runs/office-input.ts';

const descriptions = {
  [officeTargets.excelRead]: 'Read a sheet range from a granted workbook. The request takes path, sheet, range and optional recalculate.',
  [officeTargets.excelWrite]: 'Stage an original workbook update for owner review. The request takes path, sheet, range and a rectangular values array with optional recalculate.',
  [officeTargets.word]: 'Extract text and tables from a granted DOCX. Add fields and output to fill a template and create a new DOCX.',
  [officeTargets.outlook]: 'Stage an Outlook draft for owner review. The request takes recipients, subject, body and optional attachments with grant and path.',
};

export const officeTools = Object.values(officeTargets).map(target => {
  const outlook = target === officeTargets.outlook;
  const properties = { grant: { type: 'string' }, request: { type: 'object' },
    ...(outlook && { attachmentGrants: { type: 'array', items: { type: 'string' }, maxItems: 10 } }) };
  return { target, name: 'oep_office_' + target.split('/')[1].split('@')[0].replaceAll('-', '_'),
    description: descriptions[target] + ' Supply the host permission ID and paths relative to granted folders.',
    required: ['grant', 'request'], properties, readOnly: !officeNeedsConfirmation(target) && target !== officeTargets.word,
    validate: (args: Record<string, unknown>) => Object.keys(args).every(key => Object.hasOwn(properties, key)) && !!officeCall(target, args) };
});
export const officeToolNames = officeTools.map(({ name }) => name);
export const officeToolTarget = (name: string): OfficeTarget | undefined => officeTools.find(tool => tool.name === name)?.target;

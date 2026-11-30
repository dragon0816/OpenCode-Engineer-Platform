import { officeCall, officeChanges, officeTargets, type OfficeTarget } from '../runs/office-input.ts';

const descriptions = {
  [officeTargets.excelRead]: 'Read a sheet range from a workbook. The request takes path, sheet, range and optional recalculate.',
  [officeTargets.excelWrite]: 'Update a range in the original workbook; OEP saves a backup beside it first. The request takes path, sheet, range and a rectangular values array with optional recalculate.',
  [officeTargets.word]: 'Extract text and tables from a DOCX. Add fields and output to fill a template and create a new DOCX.',
  [officeTargets.outlook]: 'Save an Outlook draft; it is never sent. The request takes recipients, subject, body and optional attachments, each with a path.',
};

export const officeTools = Object.values(officeTargets).map(target => {
  const outlook = target === officeTargets.outlook;
  const properties = { request: { type: 'object' }, grant: { type: 'string' },
    ...(outlook && { attachmentGrants: { type: 'array', items: { type: 'string' }, maxItems: 10 } }) };
  return { target, name: 'oep_office_' + target.split('/')[1].split('@')[0].replaceAll('-', '_'),
    description: descriptions[target] + ' Use absolute local paths, for example C:/Users/name/Documents/book.xlsx. ' +
      'grant is only for older Workflows that name a permission ID with a relative path.',
    required: ['request'], properties, readOnly: !officeChanges(target) && target !== officeTargets.word,
    validate: (args: Record<string, unknown>) => Object.keys(args).every(key => Object.hasOwn(properties, key)) && !!officeCall(target, args) };
});
export const officeToolNames = officeTools.map(({ name }) => name);
export const officeToolTarget = (name: string): OfficeTarget | undefined => officeTools.find(tool => tool.name === name)?.target;

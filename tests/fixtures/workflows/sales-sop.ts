import { strToU8, zipSync } from 'fflate';
import { styledWorkbook } from '../../../apps/adapter/src/runs/workbook.ts';
import { fakeColumns, type FakeOrder } from './fake-crm.ts';

export const sopSteps = [
  'Open the CRM home at https://crm.example.test.',
  'Open the Sales menu.',
  'Open Sales Order.',
  'Switch the list from My Orders to All.',
  'Open Advanced Search.',
  'Set Document Date to Between 1 July and 30 June of the next year.',
  'Press OK, then Go.',
  'Copy all results into Excel, including later pages.',
  'Merge Owner with Sales Name / Owner and bring over Sub-Dept.',
  'Convert Net Value to EUR. USD → EUR: 0.925. TWD → EUR: 0.0285.',
  'Sum the EUR amounts in a salesperson × month pivot. Flag missing owners and unsupported currencies.',
];
export const screenshotLabels = ['CRM dashboard', 'Sales menu', 'All orders view', 'Advanced Search panel', 'Document date range'];

export function salesSopDocx() {
  const types = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const packageRelationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const drawing = 'http://schemas.openxmlformats.org/drawingml/2006';
  const shape = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
  const picture = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
  const image = (label: string, id: number) => `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="457200"/>
    <wp:docPr id="${id}" name="Screenshot ${id}" descr="${label}"/><a:graphic><a:graphicData uri="${picture}">
    <pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Placeholder"/><pic:cNvPicPr/></pic:nvPicPr>
    <pic:blipFill><a:blip r:embed="image"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
    <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="457200"/></a:xfrm>
    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>
    </a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const imagesAt = new Map([0, 1, 3, 4, 5].map((step, index) => [step, image(screenshotLabels[index], index + 1)]));
  return zipSync({
    '[Content_Types].xml': strToU8(`<Types xmlns="${types}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml"
      ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
    '_rels/.rels': strToU8(`<Relationships xmlns="${packageRelationships}"><Relationship Id="doc" Type="${relationships}/officeDocument"
      Target="word/document.xml"/></Relationships>`),
    'word/_rels/document.xml.rels': strToU8(`<Relationships xmlns="${packageRelationships}"><Relationship Id="image"
      Type="${relationships}/image" Target="media/placeholder.png"/></Relationships>`),
    'word/document.xml': strToU8(`<w:document xmlns:w="${word}" xmlns:wp="${shape}" xmlns:a="${drawing}" xmlns:pic="${picture}" xmlns:r="${relationships}">
      <w:body>${sopSteps.map((step, index) => `<w:p><w:r><w:t>${index + 1}. ${step}</w:t></w:r></w:p>${imagesAt.get(index) ?? ''}`).join('')}
      </w:body></w:document>`),
    'word/media/placeholder.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aLZsAAAAASUVORK5CYII=', 'base64'),
  });
}

export const mappingHeaders = ['Pers.No.', 'Name of employee', 'Chinese Name', 'Sales Name / Owner', 'Department Name', 'Department', 'Sub-Dept.'];
export function salesSopMapping() {
  return styledWorkbook([{ name: 'Owners', rows: [mappingHeaders,
    ['1', 'Avery Stone', '甲', 'Avery Stone', 'Example Sales', 'S1', 'North'],
    ['2', 'Blake Rivers', '乙', 'Blake Rivers', 'Example Sales', 'S2', 'South'],
  ] }]);
}

export const fiscalYear = { date_from: '2026-07-01', date_to: '2027-06-30' };
// Amounts use integer minor units here, so the test can calculate EUR without parsing the displayed amounts.
export const orderFixtures = [
  { id: '1', date: fiscalYear.date_from, owner: 'Avery Stone', minor: 15001, currency: 'EUR', display: '150.01 EUR' },
  { id: '2', date: '2026-07-02', owner: 'Avery Stone', minor: 100, currency: 'USD', display: '1.00 USD' },
  { id: '3', date: '2026-08-09', owner: 'Blake Rivers', minor: 200, currency: 'TWD', display: '2.00 TWD' },
  { id: '4', date: '2027-01-03', owner: 'Blake Rivers', minor: -100, currency: 'USD', display: '-1.00 USD' },
  { id: '5', date: '2027-02-22', owner: 'Riley Unmapped', minor: 201, currency: 'EUR', display: '2.01 EUR' },
  { id: '6', date: '2027-02-22', owner: 'Avery Stone', minor: 500000, currency: 'JPY', display: '5,000 JPY' },
  { id: '7', date: fiscalYear.date_to, owner: 'Avery Stone', minor: 21, currency: 'EUR', display: '0.21 EUR' },
  { id: '8', date: '2026-06-30', owner: 'Avery Stone', minor: 99999, currency: 'EUR', display: '999.99 EUR' },
];
export const sopOrders: FakeOrder[] = orderFixtures.map(order => ({
  iso: order.date, cells: { ...Object.fromEntries(fakeColumns.map(column => [column, ''])),
    ID: order.id, 'Document Date': order.date, Owner: order.owner, 'Net Value': order.display },
}));

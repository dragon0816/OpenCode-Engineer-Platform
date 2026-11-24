import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const content = 'http://schemas.openxmlformats.org/package/2006/content-types';
const p = (text: string) => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>';
const row = (cells: string[]) => '<w:tr>' + cells.map(value => '<w:tc>' + p(value) + '</w:tc>').join('') + '</w:tr>';
const tbl = (header: string[]) => '<w:tbl><w:tblPr/><w:tblGrid>' + header.map(() => '<w:gridCol w:w="900"/>').join('') +
  '</w:tblGrid>' + row(header) + row(header.map(() => 'Fixture placeholder')) + '</w:tbl>';

export function syntheticNccFiles(root: string) {
  const catalogue = join(root, 'catalogue.json');
  const template = join(root, 'template.docx');
  const photos = join(root, 'photos');
  const station = join(photos, 'Synthetic Ridge');
  const output = join(root, 'output');
  mkdirSync(station, { recursive: true });
  mkdirSync(output);
  writeFileSync(catalogue, JSON.stringify({
    stations: [{ station: 'Synthetic Ridge', location: 'Sample County', authority: 'Sample Office', builtYear: '110',
      area: 'Sample district', population: 315, channels: ['CH17'], systems: ['Synthetic transmitter'] },
    { station: 'Synthetic Valley', location: 'Sample County', channels: ['CH19'] }],
    document: { planYear: '115', completionDate: '115/09/30', equipmentModel: 'Fixture-17', power: '5W' },
    systems: [{ system: 'Synthetic transmitter', field: 'transmitter', perChannel: true, service: 'Synthetic tuning' }],
    prices: [{ item: 'Synthetic tuning', unitPrice: 1250 }],
    planLines: { Synthetictuning: '調整 {channels} 個合成頻道的量測。' },
    faultLines: { Synthetictuning: '{channel} 合成照片' },
    paths: { template: 'ignored-placeholder' }, ops: { route: 'ignored-placeholder' },
  }));
  const original = zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="' + content + '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<Relationships xmlns="' + relationships + '"><Relationship Id="rId1" Target="word/document.xml" Type="' +
      office + '/officeDocument"/></Relationships>'),
    'word/document.xml': strToU8('<w:document xmlns:w="' + word + '"><w:body>' +
      ['標的區域所在機關：範例', '標的區域 範例', '（一）數位無線電視為民眾提供範例', '1、數位無線電視服務提供起始年度範例',
        '2、服務區域範例', '（一）標的區域仍有機關範例', '（二）樣板項目', '四、附件'].map(p).join('') +
      tbl(['序號', '系統', '狀態']) + tbl(['照片']) + tbl(['序號', '服務', '數量', '金額', '日期', '成果']) +
      '<w:sectPr/></w:body></w:document>'),
  });
  writeFileSync(template, original);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVxsAAAAASUVORK5CYII=', 'base64');
  writeFileSync(join(station, '外觀.png'), png);
  writeFileSync(join(station, 'CH17.png'), png);
  return { catalogue, template, original, photos, output, png };
}

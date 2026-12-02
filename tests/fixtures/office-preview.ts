import { crc32, deflateSync } from 'node:zlib';
import { strToU8, zipSync } from 'fflate';

// Synthetic PowerPoint decks for the slide view. Every name, colour and text is invented.
const types = 'http://schemas.openxmlformats.org/package/2006/content-types';
const packageRelationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const deck = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const contentType = (kind: string) => `application/vnd.openxmlformats-officedocument.${kind}+xml`;
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A solid-colour PNG of the given size. */
export function syntheticPng(width = 4, height = 3, rgb: [number, number, number] = [32, 96, 160]) {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgb).flat())]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

export type SyntheticDeckSlide = { title: string; bullets?: string[]; picture?: boolean; table?: string[][]; hidden?: boolean };

const offset = (x: number, y: number, cx: number, cy: number) => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;
const paragraph = (text: string) => `<a:p><a:r><a:rPr lang="en-US"/><a:t>${escape(text)}</a:t></a:r></a:p>`;

/**
 * A 16:9 deck with a theme, a master, a layout whose title and body placeholders carry the positions (the slides
 * inherit them), a master logo bar, and per-slide pictures and tables.
 */
export function syntheticDeck(slides: SyntheticDeckSlide[]) {
  const files: Record<string, Uint8Array> = {};
  const slideOverrides = slides.map((_, index) =>
    `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="${contentType('presentationml.slide')}"/>`).join('');
  files['[Content_Types].xml'] = strToU8(`<Types xmlns="${types}">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>
    <Override PartName="/ppt/presentation.xml" ContentType="${contentType('presentationml.presentation.main')}"/>
    <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${contentType('presentationml.slideMaster')}"/>
    <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${contentType('presentationml.slideLayout')}"/>
    <Override PartName="/ppt/theme/theme1.xml" ContentType="${contentType('theme')}"/>${slideOverrides}</Types>`);
  files['_rels/.rels'] = strToU8(`<Relationships xmlns="${packageRelationships}"><Relationship Id="deck"
    Type="${relationships}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`);
  files['ppt/presentation.xml'] = strToU8(`<p:presentation xmlns:p="${deck}" xmlns:r="${relationships}" xmlns:a="${drawing}">
    <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="master"/></p:sldMasterIdLst>
    <p:sldIdLst>${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="s${index}"/>`).join('')}</p:sldIdLst>
    <p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
  files['ppt/_rels/presentation.xml.rels'] = strToU8(`<Relationships xmlns="${packageRelationships}">
    <Relationship Id="master" Type="${relationships}/slideMaster" Target="slideMasters/slideMaster1.xml"/>
    ${slides.map((_, index) => `<Relationship Id="s${index}" Type="${relationships}/slide" Target="slides/slide${index + 1}.xml"/>`).join('')}
    </Relationships>`);
  files['ppt/theme/theme1.xml'] = strToU8(`<a:theme xmlns:a="${drawing}" name="Synthetic"><a:themeElements>
    <a:clrScheme name="Synthetic"><a:dk1><a:srgbClr val="1B2630"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="203040"/></a:dk2><a:lt2><a:srgbClr val="EEF2F5"/></a:lt2>
      <a:accent1><a:srgbClr val="2060A0"/></a:accent1><a:accent2><a:srgbClr val="E07020"/></a:accent2>
      <a:accent3><a:srgbClr val="40A060"/></a:accent3><a:accent4><a:srgbClr val="8050B0"/></a:accent4>
      <a:accent5><a:srgbClr val="C03050"/></a:accent5><a:accent6><a:srgbClr val="30A0B0"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>
    <a:fontScheme name="Synthetic"><a:majorFont><a:latin typeface="Segoe UI Semibold"/></a:majorFont>
      <a:minorFont><a:latin typeface="Segoe UI"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`);
  files['ppt/slideMasters/slideMaster1.xml'] = strToU8(`<p:sldMaster xmlns:p="${deck}" xmlns:a="${drawing}" xmlns:r="${relationships}">
    <p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></p:bgPr></p:bg><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr>${offset(838200, 365125, 10515600, 1325563)}</p:spPr><p:txBody><a:bodyPr anchor="ctr"/><a:p/></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr>${offset(838200, 1825625, 10515600, 4351338)}</p:spPr><p:txBody><a:bodyPr/><a:p/></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="4" name="Footer bar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>${offset(0, 6558000, 12192000, 300000)}<a:prstGeom prst="rect"/><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr></p:sp>
    </p:spTree></p:cSld>
    <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4"
      accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
    <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="layout"/></p:sldLayoutIdLst>
    <p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="4000" b="1"><a:solidFill><a:schemeClr val="tx2"/></a:solidFill>
      <a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle>
      <p:bodyStyle><a:lvl1pPr marL="228600" indent="-228600"><a:buChar char="•"/><a:defRPr sz="2400"><a:solidFill>
        <a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:bodyStyle>
      <p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`);
  files['ppt/slideMasters/_rels/slideMaster1.xml.rels'] = strToU8(`<Relationships xmlns="${packageRelationships}">
    <Relationship Id="layout" Type="${relationships}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
    <Relationship Id="theme" Type="${relationships}/theme" Target="../theme/theme1.xml"/></Relationships>`);
  files['ppt/slideLayouts/slideLayout1.xml'] = strToU8(`<p:sldLayout xmlns:p="${deck}" xmlns:a="${drawing}" xmlns:r="${relationships}">
    <p:cSld name="Title and Content"><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr>${offset(838200, 300000, 10515600, 1200000)}</p:spPr><p:txBody><a:bodyPr/><a:p/></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr>${offset(838200, 1700000, 6000000, 4400000)}</p:spPr><p:txBody><a:bodyPr/><a:p/></p:txBody></p:sp>
    </p:spTree></p:cSld></p:sldLayout>`);
  files['ppt/slideLayouts/_rels/slideLayout1.xml.rels'] = strToU8(`<Relationships xmlns="${packageRelationships}">
    <Relationship Id="master" Type="${relationships}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`);
  if (slides.some(slide => slide.picture)) files['ppt/media/image1.png'] = syntheticPng();
  slides.forEach((slide, index) => {
    const bullets = slide.bullets?.length ? `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr>
      </p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${slide.bullets.map(paragraph).join('')}</p:txBody></p:sp>` : '';
    const picture = slide.picture ? `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Picture" descr="Synthetic chart"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="picture"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
      <p:spPr>${offset(7200000, 1700000, 4000000, 3000000)}<a:prstGeom prst="rect"/></p:spPr></p:pic>` : '';
    const table = slide.table ? `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/>
      </p:nvGraphicFramePr>${offset(838200, 4700000, 6000000, 800000).replaceAll('a:xfrm', 'p:xfrm')}<a:graphic>
      <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid>
      ${slide.table[0].map(() => `<a:gridCol w="${Math.floor(6000000 / slide.table![0].length)}"/>`).join('')}</a:tblGrid>
      ${slide.table.map(row => `<a:tr h="400000">${row.map(cell => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paragraph(cell)}</a:txBody>
        <a:tcPr/></a:tc>`).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>` : '';
    files[`ppt/slides/slide${index + 1}.xml`] = strToU8(`<p:sld xmlns:p="${deck}" xmlns:a="${drawing}" xmlns:r="${relationships}"
      ${slide.hidden ? 'show="0"' : ''}><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/>${paragraph(slide.title)}</p:txBody></p:sp>${bullets}${picture}${table}
    </p:spTree></p:cSld></p:sld>`);
    files[`ppt/slides/_rels/slide${index + 1}.xml.rels`] = strToU8(`<Relationships xmlns="${packageRelationships}">
      <Relationship Id="layout" Type="${relationships}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
      ${slide.picture ? `<Relationship Id="picture" Type="${relationships}/image" Target="../media/image1.png"/>` : ''}</Relationships>`);
  });
  return zipSync(files);
}

/** A minimal, valid PDF with one page per label, standing in for PowerPoint's own PDF export in tests. */
export function syntheticPdf(labels: string[]) {
  const objects: string[] = [];
  const pageIds = labels.map((_, index) => 4 + index * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${labels.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  labels.forEach((label, index) => {
    const stream = `BT /F1 36 Tf 72 300 Td (${label.replace(/[()\\]/g, '')}) Tj ET`;
    objects[pageIds[index]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 405] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[index] + 1} 0 R >>`;
    objects[pageIds[index] + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = body.length;
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) body += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

export type SyntheticCell = string | number | boolean | null | { value: number | string; formula?: string; style?: number };
export type SyntheticSheet = { name: string; rows: SyntheticCell[][]; merges?: string[]; frozenRows?: number; hidden?: boolean;
  firstRow?: number };

/**
 * Cell styles of syntheticWorkbook: 0 General, 1 bold, 2 "#,##0.00", 3 short date (14), 4 "0.0%", 5 custom "yyyy-mm-dd",
 * 6 bold with a solid fill.
 */
export function syntheticWorkbook(sheets: SyntheticSheet[]) {
  const sheetMain = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const strings: string[] = [];
  const shared = (value: string) => {
    const index = strings.indexOf(value);
    return index >= 0 ? index : strings.push(value) - 1;
  };
  const letters = (column: number) => {
    let name = '';
    for (let value = column; value > 0; value = Math.floor((value - 1) / 26)) name = String.fromCharCode(65 + (value - 1) % 26) + name;
    return name;
  };
  const files: Record<string, Uint8Array> = {};
  sheets.forEach((sheet, index) => {
    const first = sheet.firstRow ?? 1;
    const rows = sheet.rows.map((row, rowIndex) => {
      const number = first + rowIndex;
      const cells = row.map((cell, columnIndex) => {
        if (cell === null) return '';
        const ref = letters(columnIndex + 1) + number;
        if (typeof cell === 'string') return `<c r="${ref}" t="s"><v>${shared(cell)}</v></c>`;
        if (typeof cell === 'boolean') return `<c r="${ref}" t="b"><v>${cell ? 1 : 0}</v></c>`;
        if (typeof cell === 'number') return `<c r="${ref}"><v>${cell}</v></c>`;
        const style = cell.style ? ` s="${cell.style}"` : '';
        const formula = cell.formula ? `<f>${escape(cell.formula)}</f>` : '';
        return typeof cell.value === 'string' ? `<c r="${ref}"${style} t="${formula ? 'str' : 's'}">${formula}<v>${formula ? escape(cell.value) : shared(cell.value)}</v></c>`
          : `<c r="${ref}"${style}>${formula}<v>${cell.value}</v></c>`;
      }).join('');
      return `<row r="${number}">${cells}</row>`;
    }).join('');
    const width = Math.max(1, ...sheet.rows.map(row => row.length));
    const pane = sheet.frozenRows ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${sheet.frozenRows}" topLeftCell="A${sheet.frozenRows + 1}"
      activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : '';
    const merges = sheet.merges?.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map(ref => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>` : '';
    files[`xl/worksheets/sheet${index + 1}.xml`] = strToU8(`<worksheet xmlns="${sheetMain}">
      <dimension ref="A1:${letters(width)}${(sheet.firstRow ?? 1) + Math.max(0, sheet.rows.length - 1)}"/>${pane}
      <cols><col min="1" max="1" width="20" customWidth="1"/><col min="2" max="16384" width="12"/></cols>
      <sheetData>${rows}</sheetData>${merges}</worksheet>`);
  });
  files['[Content_Types].xml'] = strToU8(`<Types xmlns="${types}">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="${contentType('spreadsheetml.sheet.main')}"/>
    <Override PartName="/xl/styles.xml" ContentType="${contentType('spreadsheetml.styles')}"/>
    <Override PartName="/xl/sharedStrings.xml" ContentType="${contentType('spreadsheetml.sharedStrings')}"/>
    ${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${contentType('spreadsheetml.worksheet')}"/>`).join('')}
    </Types>`);
  files['_rels/.rels'] = strToU8(`<Relationships xmlns="${packageRelationships}"><Relationship Id="book"
    Type="${relationships}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  files['xl/workbook.xml'] = strToU8(`<workbook xmlns="${sheetMain}" xmlns:r="${relationships}"><workbookPr/><sheets>
    ${sheets.map((sheet, index) => `<sheet name="${escape(sheet.name)}" sheetId="${index + 1}" r:id="w${index}"${sheet.hidden ? ' state="hidden"' : ''}/>`).join('')}
    </sheets></workbook>`);
  files['xl/_rels/workbook.xml.rels'] = strToU8(`<Relationships xmlns="${packageRelationships}">
    ${sheets.map((_, index) => `<Relationship Id="w${index}" Type="${relationships}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')}
    <Relationship Id="styles" Type="${relationships}/styles" Target="styles.xml"/>
    <Relationship Id="strings" Type="${relationships}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`);
  files['xl/styles.xml'] = strToU8(`<styleSheet xmlns="${sheetMain}">
    <numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\-mm\-dd"/><numFmt numFmtId="165" formatCode="0.0%"/></numFmts>
    <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
    <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/></patternFill></fill></fills>
    <borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>
    <cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0"/><xf numFmtId="0" fontId="1" fillId="0"/>
      <xf numFmtId="4" fontId="0" fillId="0" applyNumberFormat="1"/><xf numFmtId="14" fontId="0" fillId="0" applyNumberFormat="1"/>
      <xf numFmtId="165" fontId="0" fillId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" applyNumberFormat="1"/>
      <xf numFmtId="0" fontId="1" fillId="2"><alignment horizontal="center"/></xf></cellXfs></styleSheet>`);
  files['xl/sharedStrings.xml'] = strToU8(`<sst xmlns="${sheetMain}" count="${strings.length}" uniqueCount="${strings.length}">
    ${strings.map(value => `<si><t xml:space="preserve">${escape(value)}</t></si>`).join('')}</sst>`);
  return zipSync(files);
}

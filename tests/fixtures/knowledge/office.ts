import { strToU8, zipSync } from 'fflate';

// Synthetic Word and PowerPoint packages for conversion tests. All text is invented.
const types = 'http://schemas.openxmlformats.org/package/2006/content-types';
const packageRelationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const presentation = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function syntheticDocx(paragraphs: string[]) {
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const body = paragraphs.map(text => `<w:p><w:r><w:t xml:space="preserve">${escape(text)}</w:t></w:r></w:p>`).join('');
  return zipSync({
    '[Content_Types].xml': strToU8(`<Types xmlns="${types}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
    '_rels/.rels': strToU8(`<Relationships xmlns="${packageRelationships}"><Relationship Id="doc" Type="${relationships}/officeDocument"
      Target="word/document.xml"/></Relationships>`),
    'word/document.xml': strToU8(`<w:document xmlns:w="${word}"><w:body>${body}</w:body></w:document>`),
  });
}

export type SyntheticSlide = { lines: string[]; notes?: string[]; image?: string };

/** Slides are listed in show order; their part names run backwards so the projection must follow the show order. */
export function syntheticPptx(slides: SyntheticSlide[], options: { embedding?: boolean; externalImage?: boolean; media?: boolean } = {}) {
  const count = slides.length;
  const part = (index: number) => `slide${count - index}.xml`;
  const files: Record<string, Uint8Array> = {};
  const overrides = slides.map((_, index) => `<Override PartName="/ppt/slides/${part(index)}"
    ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('');
  files['[Content_Types].xml'] = strToU8(`<Types xmlns="${types}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    ${options.media ? '<Default Extension="png" ContentType="image/png"/><Default Extension="mp4" ContentType="video/mp4"/>' : ''}
    <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
    ${overrides}</Types>`);
  files['_rels/.rels'] = strToU8(`<Relationships xmlns="${packageRelationships}"><Relationship Id="deck" Type="${relationships}/officeDocument"
    Target="ppt/presentation.xml"/></Relationships>`);
  files['ppt/presentation.xml'] = strToU8(`<p:presentation xmlns:p="${presentation}" xmlns:r="${relationships}"><p:sldIdLst>
    ${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="s${index}"/>`).join('')}</p:sldIdLst></p:presentation>`);
  files['ppt/_rels/presentation.xml.rels'] = strToU8(`<Relationships xmlns="${packageRelationships}">
    ${slides.map((_, index) => `<Relationship Id="s${index}" Type="${relationships}/slide" Target="slides/${part(index)}"/>`).join('')}
    </Relationships>`);
  slides.forEach((slide, index) => {
    const paragraphs = slide.lines.map(text => `<a:p><a:r><a:t>${escape(text)}</a:t></a:r></a:p>`).join('');
    const picture = slide.image ? `<p:pic><p:nvPicPr><p:cNvPr id="9" name="Picture" descr="${escape(slide.image)}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr></p:pic>` : '';
    files['ppt/slides/' + part(index)] = strToU8(`<p:sld xmlns:p="${presentation}" xmlns:a="${drawing}"><p:cSld><p:spTree>
      <p:sp><p:txBody>${paragraphs}</p:txBody></p:sp>${picture}</p:spTree></p:cSld></p:sld>`);
    const rels: string[] = [];
    if (slide.notes) {
      rels.push(`<Relationship Id="n" Type="${relationships}/notesSlide" Target="../notesSlides/notes${index}.xml"/>`);
      files[`ppt/notesSlides/notes${index}.xml`] = strToU8(`<p:notes xmlns:p="${presentation}" xmlns:a="${drawing}"><p:cSld><p:spTree>
        <p:sp><p:txBody>${slide.notes.map(text => `<a:p><a:r><a:t>${escape(text)}</a:t></a:r></a:p>`).join('')}
        <a:p><a:r><a:t>${index + 1}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`);
    }
    if (options.externalImage && index === 0) {
      rels.push(`<Relationship Id="x" Type="${relationships}/image" Target="https://synthetic.invalid/a.png" TargetMode="External"/>`);
    }
    if (options.media && index === 0) {
      rels.push(`<Relationship Id="image" Type="${relationships}/image" Target="../media/image1.png"/>`,
        `<Relationship Id="video" Type="${relationships}/video" Target="../media/video1.mp4"/>`);
    }
    if (rels.length) files[`ppt/slides/_rels/${part(index)}.rels`] = strToU8(`<Relationships xmlns="${packageRelationships}">${rels.join('')}</Relationships>`);
  });
  // Decks with charts carry their data workbook under ppt/embeddings; it is never opened.
  if (options.embedding) files['ppt/embeddings/Chart_Data.xlsx'] = strToU8('synthetic embedded workbook bytes');
  return zipSync(files);
}

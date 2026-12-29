/**
 * NIH LiverTox의 약별 간독성 본문을 앱에 싣는 자료로 만든다. LiverTox는 저작권 제한이 없는 공개 자료다.
 * 웹페이지는 자동 접속을 막으므로 공식 FTP의 묶음 파일을 내려받아 푼 폴더에서 만든다.
 *   https://ftp.ncbi.nlm.nih.gov/pub/litarch/29/31/ → livertox_NBK547852.tar.gz (장마다 .nxml 한 개)
 *   node scripts/build-livertox.mjs <푼 폴더>
 */
import fs from 'node:fs';
import path from 'node:path';

const OUTPUT = 'src/data/livertox.json';
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decode = (text) => text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex, decimal, name) => {
  if (name) return ENTITIES[name] ?? whole;
  return String.fromCodePoint(parseInt(hex ?? decimal, hex ? 16 : 10));
});
const plain = (xml) => decode(xml.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

/** 한 장에서 약 이름과 `Hepatotoxicity` 항목의 문단을 꺼낸다. 약이 아닌 장에는 이 항목이 없다. */
export function readChapter(xml) {
  const id = /<book-part\b[^>]*\bid="([^"]+)"/.exec(xml)?.[1];
  const name = plain(/<book-part-meta>[\s\S]*?<title>([\s\S]*?)<\/title>/.exec(xml)?.[1] ?? '');
  const section = /<sec\b[^>]*>\s*<title>\s*Hepatotoxicity\s*<\/title>([\s\S]*?)<\/sec>/.exec(xml)?.[1];
  if (!id || !name || !section) return null;
  const text = Array.from(section.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g), ([, paragraph]) => plain(paragraph)).filter(Boolean).join('\n');
  return text ? { id, name, text } : null;
}

const folder = process.argv[2];
if (folder) {
  const chapters = fs.readdirSync(folder).filter((file) => file.endsWith('.nxml')).sort()
    .map((file) => readChapter(fs.readFileSync(path.join(folder, file), 'utf8'))).filter(Boolean);
  if (chapters.length < 1000) throw new Error(`LiverTox 장이 ${chapters.length}개뿐입니다. 푼 폴더가 맞는지 확인하세요.`);
  fs.writeFileSync(OUTPUT, `[\n${chapters.map((chapter) => JSON.stringify(chapter)).join(',\n')}\n]\n`);
  console.log(`${OUTPUT}: ${chapters.length}개 약`);
}

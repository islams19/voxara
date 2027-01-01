import { expect, test } from '@playwright/test';
import { buildReadingPlan, type RawFragment, type RawPageInput } from '../src/reader/paper';

/**
 * Pure unit tests for the reading-order engine. They build synthetic pages with
 * exact coordinates, so they run in milliseconds and pin down the layout rules
 * independently of PDF.js and the browser UI.
 */

const W = 612;
const H = 792;

interface LineSpec {
  x: number;
  y: number;
  text: string;
  size?: number;
  font?: number;
}

function fragment(spec: LineSpec): RawFragment {
  const size = spec.size ?? 10;
  const width = spec.text.length * 0.44 * (spec.font ?? size);
  return {
    text: spec.text,
    x: spec.x,
    xEnd: spec.x + width,
    baselineY: spec.y,
    fontSize: size,
  };
}

function makePage(pageIndex: number, lines: LineSpec[], width = W, height = H): RawPageInput {
  return { pageIndex, width, height, fragments: lines.map(fragment) };
}

function unitTexts(pages: RawPageInput[]): string[] {
  return buildReadingPlan(pages).units.map((u) => u.text);
}

function joined(pages: RawPageInput[]): string {
  return unitTexts(pages).join(' ');
}

test.describe('reading-order engine — single column', () => {
  const page1Lines: LineSpec[] = [
    { x: 156, y: 80, text: 'A Single Column Paper Title', size: 18 },
    { x: 176, y: 110, text: 'Ada Lovelace and Grace Hopper', size: 11 },
    { x: 52, y: 150, text: 'Abstract—This paper is a short example of a single column layout with text.' },
    { x: 52, y: 164, text: 'It continues for one more full width line of abstract content.' },
    { x: 52, y: 190, text: 'I. INTRODUCTION', size: 10 },
    { x: 86, y: 208, text: 'First paragraph starts with an indent and keeps going' },
    { x: 72, y: 222, text: 'on the next line with a hyphen-', },
    { x: 72, y: 236, text: 'ated word and then ends here.' },
    { x: 86, y: 258, text: 'Second paragraph begins after a gap and mentions Eq.' },
    { x: 72, y: 272, text: '(1) without breaking the sentence at the abbreviation.' },
    { x: 240, y: 300, text: 'E = m c + x = 7   (1)', size: 10 },
    { x: 86, y: 328, text: 'The equation above is followed by an ordinary sentence' },
    { x: 72, y: 342, text: 'that finishes the section cleanly.', },
    { x: 72, y: 748, text: '* Footnote text in a smaller font at the bottom of the page.', size: 8.5 },
    { x: 304, y: 770, text: '1', size: 9 },
  ];
  const page2Lines: LineSpec[] = [
    { x: 72, y: 76, text: 'page two starts with an unfinished thought carried over' },
    { x: 72, y: 90, text: 'from the previous page and completes it here.' },
    { x: 72, y: 118, text: 'II. RESULTS', size: 10 },
    { x: 86, y: 136, text: 'Results are strong and the conclusion follows directly.' },
    { x: 304, y: 770, text: '2', size: 9 },
  ];

  test('orders lines top-to-bottom, drops page numbers, and keeps paragraphs whole', () => {
    const plan = buildReadingPlan([makePage(0, page1Lines), makePage(1, page2Lines)]);
    const text = joined([makePage(0, page1Lines), makePage(1, page2Lines)]);

    expect(plan.layout).toBe('single');
    expect(plan.pageCount).toBe(2);
    expect(plan.totalWords).toBeGreaterThan(40);

    // Reading order: title → authors → abstract → intro → paragraphs → equation → footnote → page 2.
    const order = [
      'A Single Column Paper Title',
      'Ada Lovelace and Grace Hopper',
      'Abstract',
      'This paper is a short example',
      'I. INTRODUCTION',
      'First paragraph starts',
      'Second paragraph begins',
      'E = m c + x = 7',
      'The equation above',
      // The page-1 sentence finishes at the top of page 2 before the page-1
      // footnote is spoken; notes never interrupt a sentence.
      'page two starts with an unfinished thought',
      'Footnote text in a smaller font',
      'II. RESULTS',
      'Results are strong',
    ];
    let last = -1;
    for (const needle of order) {
      const at = text.indexOf(needle);
      expect(at, `"${needle}" should be present in: ${text}`).toBeGreaterThanOrEqual(0);
      expect(at, `"${needle}" should come after the previous unit`).toBeGreaterThan(last);
      last = at;
    }

    // Page numbers never become reading units.
    expect(unitTexts([makePage(0, page1Lines), makePage(1, page2Lines)])).not.toContain('1');
    expect(unitTexts([makePage(0, page1Lines), makePage(1, page2Lines)])).not.toContain('2');
  });

  test('classifies title, authors, headings, equations, tables and footnotes', () => {
    const plan = buildReadingPlan([makePage(0, page1Lines), makePage(1, page2Lines)]);
    const byKind = (kind: string): string[] =>
      plan.units.filter((u) => u.kind === kind).map((u) => u.text);

    expect(byKind('title')).toEqual(['A Single Column Paper Title']);
    expect(byKind('authors').join(' ')).toBe('Ada Lovelace and Grace Hopper');
    expect(byKind('heading')).toEqual(
      expect.arrayContaining(['Abstract', 'I. INTRODUCTION', 'II. RESULTS']),
    );
    expect(byKind('equation')).toEqual(['E = m c + x = 7 (1)']);
    expect(byKind('footnote').join(' ')).toContain('Footnote text in a smaller font');
  });

  test('joins hyphenated line breaks and honours abbreviations', () => {
    const pages = [makePage(0, page1Lines), makePage(1, page2Lines)];
    const text = joined(pages);
    expect(text).toContain('hyphenated word');
    expect(text).not.toContain('hyphen-');
    expect(text).toContain('mentions Eq. (1) without breaking');
    expect(unitTexts(pages)).toContain('Second paragraph begins after a gap and mentions Eq. (1) without breaking the sentence at the abbreviation.');
  });

  test('splits inline Abstract and Index Terms headings from their text', () => {
    const lines: LineSpec[] = [
      { x: 52, y: 150, text: 'Abstract—A compact abstract sentence that explains the paper.' },
      { x: 52, y: 176, text: 'Index Terms—Reading order, accessibility, layout.' },
    ];
    const plan = buildReadingPlan([makePage(0, lines)]);
    expect(plan.units.map((u) => `${u.kind}:${u.text}`)).toEqual([
      'heading:Abstract',
      'paragraph:A compact abstract sentence that explains the paper.',
      'heading:Index Terms',
      'paragraph:Reading order, accessibility, layout.',
    ]);
  });

  test('recognises table captions, table rows and resumes prose afterwards', () => {
    const lines: LineSpec[] = [
      { x: 72, y: 100, text: 'I. INTRODUCTION', size: 10 },
      { x: 72, y: 126, text: 'Table 2 shows that this prose line is not a caption at all.' },
      { x: 72, y: 140, text: 'TABLE II. ACCURACY ACROSS LAYOUTS' },
      { x: 150, y: 158, text: 'Method' },
      { x: 320, y: 158, text: 'Accuracy' },
      { x: 450, y: 158, text: 'Latency' },
      { x: 150, y: 172, text: 'Two columns' },
      { x: 334, y: 172, text: '96.0%' },
      { x: 452, y: 172, text: '0.5 s' },
      { x: 72, y: 200, text: 'A prose sentence after the table is read normally.' },
    ];
    const plan = buildReadingPlan([makePage(0, lines)]);
    const kinds = plan.units.map((u) => `${u.kind}:${u.text}`);
    expect(kinds[0]).toBe('heading:I. INTRODUCTION');
    expect(kinds[1]).toBe('paragraph:Table 2 shows that this prose line is not a caption at all.');
    expect(kinds[2]).toBe('table:TABLE II. ACCURACY ACROSS LAYOUTS');
    expect(kinds).toContain('table:Method Accuracy Latency');
    expect(kinds).toContain('table:Two columns 96.0% 0.5 s');
    expect(kinds[kinds.length - 1]).toBe('paragraph:A prose sentence after the table is read normally.');
  });

  test('drops duplicate fake-bold text layers', () => {
    const base = makePage(0, [
      { x: 72, y: 100, text: 'A sentence that appears twice at the same position.' },
      { x: 72, y: 130, text: 'Another sentence appears only once on this page.' },
    ]);
    const duplicate: RawFragment = { ...base.fragments[0], x: 72.2, xEnd: base.fragments[0].xEnd + 0.2, baselineY: 100.1 };
    const withDupe: RawPageInput = { ...base, fragments: [...base.fragments, duplicate] };
    const plan = buildReadingPlan([withDupe]);
    expect(plan.units.filter((u) => u.text.startsWith('A sentence that appears')).length).toBe(1);
  });

  test('sentence provenance rectangles map back to page and line positions', () => {
    const plan = buildReadingPlan([makePage(0, page1Lines)]);
    const first = plan.units.find((u) => u.text.startsWith('First paragraph starts'));
    expect(first).toBeTruthy();
    // Sentence spans three visual lines → three rectangles on page 0.
    expect(first!.rects.length).toBe(3);
    for (const rect of first!.rects) {
      expect(rect.page).toBe(0);
      expect(rect.width).toBeGreaterThan(0);
      expect(rect.height).toBeGreaterThan(0);
      expect(rect.x).toBeGreaterThanOrEqual(70);
      expect(rect.x).toBeLessThan(W);
      expect(rect.y).toBeGreaterThan(0);
      expect(rect.y).toBeLessThan(H);
    }
    // The first rect starts at the indented first line; the rest start at the margin.
    expect(first!.rects[0].x).toBeGreaterThan(first!.rects[1].x);
  });
});

test.describe('reading-order engine — two columns', () => {
  // Left column x 52 → 52 + 46 chars × 5 = 282; right column x 320 → 550.
  const L = 52;
  const R = 320;
  const line = (x: number, y: number, text: string, size = 10): LineSpec => ({ x, y, text, size });

  const p1: LineSpec[] = [
    line(150, 70, 'Two Column Paper With A Spanning Header', 16),
    line(172, 100, 'Ada Lovelace and Grace Hopper', 11),
    line(52, 140, 'Abstract—This abstract spans both columns and is read first before any column.'),
    line(52, 154, 'Every abstract line is wider than the central gutter on the page.'),
    // Left column
    line(L, 200, 'I. INTRODUCTION', 10),
    line(66, 218, 'Left one starts here and runs down the column'),
    line(L, 232, 'with a second line that is still in the left'),
    line(L, 246, 'column before the right column is read.'),
    line(66, 268, 'Left two begins a new paragraph and does not'),
    line(L, 282, 'finish on this side of the page because its'),
    line(L, 296, 'sentence continues in the right column at top'),
    line(52, 700, '* A left column footnote sits below the text.', 8.5),
    // Right column
    line(R, 200, 'and ends right here at the top of the right.'),
    line(334, 222, 'Right one is a new paragraph after the merged'),
    line(R, 236, 'sentence has finished on this side cleanly.'),
    line(334, 258, 'Right two keeps going and mentions the next page.'),
    line(R, 272, 'Its final sentence is left open so it can flow'),
    // Spanning footnote + page number
    line(170, 738, '† Spanning footnote: read only after both columns are finished.', 8.5),
    line(304, 768, '1', 9),
  ];

  const p2: LineSpec[] = [
    // Continues p1's unfinished right-column paragraph across the page break.
    line(L, 76, 'onto the top of page two with a lower-case start'),
    line(L, 90, 'and a clean ending on this second line of text.'),
    line(L, 116, 'II. DISCUSSION', 10),
    line(66, 134, 'Discussion text in the left column comes before'),
    line(L, 148, 'anything printed in the right column of page two.'),
    line(R, 76, 'Right column of page two starts at the top and'),
    line(R, 90, 'is read after the whole left column is finished.'),
    line(304, 768, '2', 9),
  ];

  const pages = [makePage(0, p1), makePage(1, p2)];

  test('detects the two-column layout and the central gutter', () => {
    const plan = buildReadingPlan(pages);
    expect(plan.layout).toBe('two-column');
    expect(plan.pages[0].layout).toBe('two-column');
    expect(plan.pages[0].gutter).toBeGreaterThan(290);
    expect(plan.pages[0].gutter).toBeLessThan(320);
    expect(plan.pages[1].layout).toBe('two-column');
  });

  test('reads spanning header → left column → right column → spanning footer', () => {
    const text = joined(pages);
    const order = [
      'Two Column Paper With A Spanning Header',
      'Ada Lovelace and Grace Hopper',
      'Abstract',
      'Every abstract line is wider',
      'I. INTRODUCTION',
      'Left one starts here',
      'Left two begins a new paragraph',
      'and ends right here at the top of the right.',
      'Right one is a new paragraph',
      'Right two keeps going',
      // The unfinished page-1 paragraph is completed at the top of page 2
      // before the page-1 notes are spoken.
      'Its final sentence is left open',
      'A left column footnote sits below the text',
      'Spanning footnote: read only after both columns',
      'II. DISCUSSION',
      'Discussion text in the left column',
      'Right column of page two starts at the top',
    ];
    let last = -1;
    for (const needle of order) {
      const at = text.indexOf(needle);
      expect(at, `"${needle}" should be present in: ${text}`).toBeGreaterThanOrEqual(0);
      expect(at, `"${needle}" is out of reading order`).toBeGreaterThan(last);
      last = at;
    }
    // Column footnotes are deferred until both columns of the band are finished,
    // so they never interrupt a sentence that wraps into the right column.
    expect(text.indexOf('A left column footnote')).toBeGreaterThan(text.indexOf('and ends right here'));
    expect(text.indexOf('A left column footnote')).toBeLessThan(text.indexOf('spanning') >= 0 ? text.indexOf('Spanning footnote') : Infinity);
  });

  test('stitches sentences across column and page boundaries without duplicates', () => {
    const text = joined(pages);
    expect(text).toContain(
      'Left two begins a new paragraph and does not finish on this side of the page because its sentence continues in the right column at top and ends right here at the top of the right.',
    );
    expect(text).toContain(
      'Right two keeps going and mentions the next page. Its final sentence is left open so it can flow onto the top of page two with a lower-case start and a clean ending on this second line of text.',
    );
    // Each sentence appears exactly once.
    for (const phrase of [
      'Left one starts here',
      'Right one is a new paragraph',
      'onto the top of page two',
      'A left column footnote sits below the text',
    ]) {
      expect(text.split(phrase).length - 1, `${phrase} should appear once`).toBe(1);
    }
  });

  test('cross-boundary sentence keeps rectangles on both columns and both pages', () => {
    const plan = buildReadingPlan(pages);
    const acrossColumn = plan.units.find((u) => u.text.startsWith('Left two begins'));
    expect(acrossColumn).toBeTruthy();
    expect(acrossColumn!.pageStart).toBe(0);
    expect(acrossColumn!.pageEnd).toBe(0);
    const xs = acrossColumn!.rects.map((r) => r.x);
    expect(Math.min(...xs)).toBe(52);
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(320);

    const acrossPage = plan.units.find((u) => u.text.startsWith('Its final sentence is left open'));
    expect(acrossPage).toBeTruthy();
    expect(acrossPage!.pageStart).toBe(0);
    expect(acrossPage!.pageEnd).toBe(1);
    expect(acrossPage!.rects.some((r) => r.page === 0)).toBe(true);
    expect(acrossPage!.rects.some((r) => r.page === 1)).toBe(true);
  });

  test('scrambled fragment order produces the same reading plan', () => {
    const shuffled = [makePage(0, [...p1].reverse()), makePage(1, [...p2].reverse())];
    expect(joined(shuffled)).toBe(joined(pages));
  });

  test('sections list headings in reading order with unit ranges', () => {
    const plan = buildReadingPlan(pages);
    const titles = plan.sections.map((s) => s.title);
    expect(titles).toEqual(
      expect.arrayContaining(['Abstract', 'I. INTRODUCTION', 'II. DISCUSSION']),
    );
    expect(plan.sections.every((s) => s.unitCount >= 1)).toBe(true);
    for (const section of plan.sections) {
      expect(plan.units[section.firstUnit].index).toBe(section.firstUnit);
      expect(plan.units[section.firstUnit].sectionIndex).toBe(section.index);
    }
  });
});

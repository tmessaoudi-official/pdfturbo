import { describe, it, expect, beforeEach } from 'vitest';
import { TextElement } from '../../src/elements/textElement';
import { ElementFactory } from '../../src/utils/elementFactory';

describe('TextElement', () => {
  beforeEach(() => {
    // Reset DOM for each test
    document.body.innerHTML = '';
  });

  it('round-trips backgroundColor, lineHeight, opacity through toJSON/fromJSON', () => {
    const te = new TextElement(10, 20, 'page-1', {
      backgroundColor: '#ffff00', lineHeight: 1.8, opacity: 0.5,
    });
    te.text = 'hi';
    const json = te.toJSON();
    expect(json['backgroundColor']).toBe('#ffff00');
    expect(json['lineHeight']).toBe(1.8);
    expect(json['opacity']).toBe(0.5);

    const back = ElementFactory.fromJSON(json) as TextElement;
    expect(back.backgroundColor).toBe('#ffff00');
    expect(back.lineHeight).toBe(1.8);
    expect(back.opacity).toBe(0.5);
  });

  it('defaults the three new fields to undefined when unset (legacy blob)', () => {
    const te = new TextElement(0, 0, 'p');
    expect(te.backgroundColor).toBeUndefined();
    expect(te.lineHeight).toBeUndefined();
    expect(te.opacity).toBeUndefined();
  });

  it('applies backgroundColor and opacity to the rendered element div', () => {
    const te = new TextElement(0, 0, 'p', { backgroundColor: '#ff0000', opacity: 0.4 });
    const div = te.render(document.createElement('div'), { left: 0, top: 0 }, 1);
    expect(div.style.background).toContain('255'); // rgba(255,0,0,...)
    expect(div.style.opacity).toBe('0.4');
  });
});

describe('TextElement Slice-2 DOM preview', () => {
  it('applies stroke, char-spacing, horizontal-scale, justify, baseline shift to the input', () => {
    const el = new TextElement(0, 0, 'p1', {
      color: '#ff0000', strokeWidth: 1, charSpacing: 2,
      horizontalScale: 80, align: 'justify', baselineShift: 'super', fontSize: 20,
    });
    const input = document.createElement('textarea');
    el._applyInputFormatting(input, 1);
    // outline uses the element's own fill color (no separate stroke color)
    const stroke = input.style.getPropertyValue('-webkit-text-stroke');
    expect(stroke).toContain('1px');
    expect(stroke).toContain('rgb(255, 0, 0)'); // a colour reads back serialised as rgb() — Chrome, and jsdom since 31
    expect(input.style.letterSpacing).toBe('2px');
    expect(input.style.transform).toContain('scaleX(0.8)');
    expect(input.style.textAlign).toBe('justify');
    // super → smaller font + raised
    expect(parseFloat(input.style.fontSize)).toBeCloseTo(20 * 0.65, 1);
  });
});

describe('TextElement Slice-2 fields', () => {
  it('omits new fields from toJSON when unset (no schema churn)', () => {
    const el = new TextElement(0, 0, 'p1', { });
    const json = el.toJSON();
    expect('strokeWidth' in json).toBe(false);
    expect('charSpacing' in json).toBe(false);
    expect('horizontalScale' in json).toBe(false);
    expect('baselineShift' in json).toBe(false);
  });

  it('round-trips set fields through toJSON + factory', () => {
    const el = new TextElement(0, 0, 'p1', {
      strokeWidth: 1.5, charSpacing: 2,
      horizontalScale: 80, baselineShift: 'super', align: 'justify',
    });
    const round = ElementFactory.fromJSON(el.toJSON()) as TextElement;
    expect(round.strokeWidth).toBe(1.5);
    expect(round.charSpacing).toBe(2);
    expect(round.horizontalScale).toBe(80);
    expect(round.baselineShift).toBe('super');
    expect(round.align).toBe('justify');
  });

  it('legacy blob (no new fields) restores with defaults', () => {
    const legacy = new TextElement(0, 0, 'p1').toJSON();
    const round = ElementFactory.fromJSON(legacy) as TextElement;
    expect(round.strokeWidth).toBeUndefined();
    expect(round.horizontalScale).toBeUndefined();
    expect(round.align).toBe('left');
  });
});

describe('TextElement direction (Slice 2 RTL)', () => {
  const inputOf = (el: HTMLDivElement) => el.querySelector('textarea, input') as HTMLElement;
  it('defaults direction to auto and omits it from toJSON', () => {
    const el = new TextElement(0, 0, 'p1', {});
    expect(el.direction).toBe('auto');
    expect('direction' in el.toJSON()).toBe(false);
  });
  it('sets input dir=rtl for auto direction with Arabic content', () => {
    const te = new TextElement(0, 0, 'p1', {});
    te.text = 'مرحبا';
    expect(inputOf(te.render(document.createElement('div'), { left: 0, top: 0 }, 1)).dir).toBe('rtl');
  });
  it('explicit ltr direction overrides Arabic content', () => {
    const te = new TextElement(0, 0, 'p1', { direction: 'ltr' });
    te.text = 'مرحبا';
    expect(inputOf(te.render(document.createElement('div'), { left: 0, top: 0 }, 1)).dir).toBe('ltr');
  });
  it('round-trips direction and defaults legacy to auto', () => {
    const te = new TextElement(0, 0, 'p1', { direction: 'rtl' });
    te.text = 'x';
    expect((ElementFactory.fromJSON(te.toJSON()) as TextElement).direction).toBe('rtl');
    const legacy = te.toJSON();
    delete (legacy as Record<string, unknown>)['direction'];
    expect((ElementFactory.fromJSON(legacy) as TextElement).direction).toBe('auto');
  });

  describe('list (Feature 2)', () => {
    it('omits list from toJSON when unset', () => {
      const te = new TextElement(0, 0, 'p1', {});
      expect('list' in te.toJSON()).toBe(false);
    });
    it('includes list in toJSON when set and round-trips through the factory', () => {
      const te = new TextElement(0, 0, 'p1', { list: 'ordered' });
      te.text = 'a\nb';
      expect(te.toJSON()['list']).toBe('ordered');
      expect((ElementFactory.fromJSON(te.toJSON()) as TextElement).list).toBe('ordered');
    });
    it('ignores a bogus persisted list value', () => {
      const te = new TextElement(0, 0, 'p1', {});
      te.text = 'x';
      const json = te.toJSON() as Record<string, unknown>;
      json['list'] = 'garbage';
      expect((ElementFactory.fromJSON(json) as TextElement).list).toBeUndefined();
    });
    it('renders a marker gutter with bullets when list=bullet', () => {
      const te = new TextElement(0, 0, 'p1', { list: 'bullet' });
      te.text = 'a\nb';
      const div = te.render(document.createElement('div'), { left: 0, top: 0 }, 1);
      const gutter = div.querySelector('.text-list-gutter') as HTMLElement;
      expect(gutter).toBeTruthy();
      expect(gutter.textContent).toContain('•');
    });
    it('numbers the gutter for ordered lists', () => {
      const te = new TextElement(0, 0, 'p1', { list: 'ordered' });
      te.text = 'a\nb';
      const div = te.render(document.createElement('div'), { left: 0, top: 0 }, 1);
      const gutter = div.querySelector('.text-list-gutter') as HTMLElement;
      expect(gutter.textContent).toContain('1.');
      expect(gutter.textContent).toContain('2.');
    });
    it('renumbers the gutter as lines are typed', () => {
      const te = new TextElement(0, 0, 'p1', { list: 'ordered' });
      te.text = 'a';
      const div = te.render(document.createElement('div'), { left: 0, top: 0 }, 1);
      const input = div.querySelector('textarea') as HTMLTextAreaElement;
      input.value = 'a\nb\nc';
      input.dispatchEvent(new Event('input'));
      expect([...div.querySelectorAll('.text-list-gutter span')].map(m => m.textContent)).toEqual(['1.', '2.', '3.']);
    });
    it('puts the gutter at the RIGHT, padded on the right, for RTL text (row 25 — where the export draws the marker)', () => {
      const te = new TextElement(0, 0, 'p1', { list: 'bullet' });
      te.text = 'مرحبا\nنعم';
      const div = te.render(document.createElement('div'), { left: 0, top: 0 }, 1);
      const gutter = div.querySelector('.text-list-gutter') as HTMLElement;
      const input = div.querySelector('textarea, input') as HTMLTextAreaElement;
      expect(gutter.dir).toBe('rtl');
      expect((gutter.firstElementChild as HTMLElement).style.paddingRight).toBe('1.4em');
      expect(input.style.paddingRight).toBe('1.4em');
      expect(input.style.paddingLeft).toBe('');
    });
    it('keeps the gutter at the left for LTR text, and for Arabic text the user forced LTR', () => {
      for (const [text, direction] of [['a\nb', 'auto'], ['مرحبا', 'ltr']] as const) {
        const te = new TextElement(0, 0, 'p1', { list: 'ordered', direction });
        te.text = text;
        const div = te.render(document.createElement('div'), { left: 0, top: 0 }, 1);
        const gutter = div.querySelector('.text-list-gutter') as HTMLElement;
        const input = div.querySelector('textarea, input') as HTMLTextAreaElement;
        expect(gutter.dir).toBe('ltr');
        expect((gutter.firstElementChild as HTMLElement).style.paddingLeft).toBe('2em');
        expect(input.style.paddingLeft).toBe('2em');
        expect(input.style.paddingRight).toBe('');
      }
    });
    it('renders no gutter when list is unset', () => {
      const te = new TextElement(0, 0, 'p1', {});
      te.text = 'a\nb';
      const div = te.render(document.createElement('div'), { left: 0, top: 0 }, 1);
      expect(div.querySelector('.text-list-gutter')).toBeNull();
    });
  });

  describe('linkUrl (Feature 3)', () => {
    it('omits linkUrl from toJSON when unset', () => {
      const te = new TextElement(0, 0, 'p1', {});
      expect('linkUrl' in te.toJSON()).toBe(false);
    });
    it('includes linkUrl in toJSON when set and round-trips through the factory', () => {
      const te = new TextElement(0, 0, 'p1', { linkUrl: 'https://example.com' });
      te.text = 'go';
      expect(te.toJSON()['linkUrl']).toBe('https://example.com');
      expect((ElementFactory.fromJSON(te.toJSON()) as TextElement).linkUrl).toBe('https://example.com');
    });
    it('ignores a non-string persisted linkUrl', () => {
      const te = new TextElement(0, 0, 'p1', {});
      te.text = 'x';
      const json = te.toJSON() as Record<string, unknown>;
      json['linkUrl'] = 42;
      expect((ElementFactory.fromJSON(json) as TextElement).linkUrl).toBeUndefined();
    });
    it('renders a link badge and a title when linkUrl is set', () => {
      const te = new TextElement(0, 0, 'p1', { linkUrl: 'https://example.com' });
      te.text = 'go';
      const div = te.render(document.createElement('div'), { left: 0, top: 0 }, 1);
      expect(div.classList.contains('text-element--linked')).toBe(true);
      expect(div.title).toBe('https://example.com');
      expect(div.querySelector('.text-link-badge')).toBeTruthy();
    });
    it('renders no link badge when linkUrl is unset', () => {
      const te = new TextElement(0, 0, 'p1', {});
      te.text = 'x';
      const div = te.render(document.createElement('div'), { left: 0, top: 0 }, 1);
      expect(div.querySelector('.text-link-badge')).toBeNull();
      expect(div.classList.contains('text-element--linked')).toBe(false);
    });
  });
});
